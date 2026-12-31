import { issue } from "../fulfilment.js";
import type { Provider, WebhookEvent, GatewayOrder } from "@prisma/client";
import { db, check, digest, Problem } from "../core.js";
import {
  type Event,
  eventSchema,
  mode,
  simulated,
  createGateway,
  fetchAttempts,
  verify,
  parseWebhook,
} from "./providers.js";

import { lockOrder } from "./orderLock.js";
export { lockOrder };
import { applyRefund, refundWebhook } from "./refundLedger.js";
const openAttempts = ["AUTHORIZED", "PENDING", "INITIATED"];
export async function record(p: Provider, e: Event, hook?: WebhookEvent) {
  return db.$transaction(async (tx) => {
    const g = await tx.gatewayOrder.findUnique({
      where: {
        provider_gatewayOrderId: { provider: p, gatewayOrderId: e.remote },
      },
    });
    check(g?.environment === mode, "Unmatched gateway order.", 503);
    const o = await lockOrder(tx, g.orderId);
    const now = new Date();
    const where = {
      provider_providerPaymentId: { provider: p, providerPaymentId: e.pid },
    };
    const prior = await tx.payment.findUnique({ where });
    const mismatch =
      e.currency !== "INR" ||
      g.amount !== o.totalAmount ||
      e.amount !== o.totalAmount ||
      g.currency !== o.currency;
    const duplicate =
      e.status === "SUCCESS" &&
      !!o.successfulPaymentId &&
      o.successfulPaymentId !== prior?.id;
    const late =
      e.status === "SUCCESS" &&
      !o.successfulPaymentId &&
      (o.orderStatus !== "OPEN" ||
        (!!o.paymentExpiresAt && o.paymentExpiresAt <= now));
    const reason =
      prior && prior.gatewayOrderId !== g.id
        ? "PAYMENT_ID_CONFLICT"
        : mismatch
          ? "AMOUNT_OR_CURRENCY"
          : duplicate
            ? "EXTRA_CHARGE"
            : late
              ? "LATE_PAYMENT"
              : null;
    let paymentId = prior?.gatewayOrderId === g.id ? prior.id : null;
    // Never downgrade a successful charge, including when older events arrive later.
    if (
      !mismatch &&
      reason !== "PAYMENT_ID_CONFLICT" &&
      prior?.status !== "SUCCESS" &&
      !(
        prior &&
        !openAttempts.includes(prior.status) &&
        e.status !== "SUCCESS"
      ) &&
      !(prior?.status === "AUTHORIZED" && e.status === "PENDING")
    ) {
      const data = {
        status: e.status,
        paymentMethod: e.method,
        verifiedAt: now,
        capturedAt: e.status === "SUCCESS" ? now : null,
        isDuplicate: duplicate,
        failureCode: e.code,
        failureReason:
          e.status === "FAILED"
            ? "Payment declined"
            : e.status === "CANCELLED"
              ? "Checkout cancelled"
              : null,
      };
      const payment = await tx.payment.upsert({
        where,
        update: data,
        create: {
          ...data,
          gatewayOrderId: g.id,
          provider: p,
          providerPaymentId: e.pid,
          amount: e.amount,
        },
      });
      paymentId = payment.id;
      if (
        !reason &&
        e.status === "SUCCESS" &&
        !o.successfulPaymentId &&
        !o.paymentReviewRequired
      ) {
        await tx.order.update({
          where: { id: o.id },
          data: {
            successfulPaymentId: paymentId,
            paymentStatus: "PAID",
            orderStatus: "CONFIRMED",
            paidAt: now,
          },
        });
        await issue(tx, o.id, paymentId, o.totalAmount, o.orderNumber);
        await tx.gatewayOrder.update({
          where: { id: g.id },
          data: { status: "SUCCESS" },
        });
        await tx.auditLog.create({
          data: {
            action: "PAYMENT_ACCEPTED",
            entityId: o.id,
            entityType: "Order",
            metadata: { paymentId, environment: mode },
          },
        });
      } else if (
        !reason &&
        !o.successfulPaymentId &&
        o.orderStatus === "OPEN" &&
        !o.paymentReviewRequired
      ) {
        const pending = await tx.payment.count({
          where: {
            gatewayOrderId: g.id,
            status: { in: ["PENDING", "AUTHORIZED", "INITIATED"] },
          },
        });
        await tx.gatewayOrder.update({
          where: { id: g.id },
          data: { status: pending ? "PENDING" : "FAILED" },
        });
        await tx.order.update({
          where: { id: o.id },
          data: { paymentStatus: pending ? "PENDING" : "FAILED" },
        });
      }
    }
    if (reason) {
      const fingerprint = digest([g.id, e.pid, reason].join(":"));
      await tx.paymentDiscrepancy.upsert({
        where: { fingerprint },
        update: {},
        create: {
          fingerprint,
          orderId: o.id,
          paymentId,
          type: reason,
          description: [p, e.pid, e.amount, e.currency, e.status].join(" "),
        },
      });
      await tx.order.update({
        where: { id: o.id },
        data: { paymentReviewRequired: true },
      });
    }
    if (hook)
      await tx.webhookEvent.update({
        where: { id: hook.id },
        data: {
          processingStatus: "PROCESSED",
          paymentId,
          processedAt: now,
          nextRetryAt: null,
          errorMessage: null,
        },
      });
  });
}
export async function processHook(row: WebhookEvent) {
  if (row.processingStatus === "PROCESSED") return;
  try {
    if ((row.payload as { kind?: string })?.kind === "refund")
      await applyRefund(row.provider, row.payload, row);
    else await record(row.provider, eventSchema.parse(row.payload), row);
  } catch (err) {
    await db.webhookEvent.updateMany({
      where: { id: row.id, processingStatus: { not: "PROCESSED" } },
      data: {
        processingStatus: "FAILED",
        retryCount: { increment: 1 },
        nextRetryAt: new Date(
          Date.now() + Math.min(3600, 15 * 2 ** row.retryCount) * 1000,
        ),
        errorMessage: "Awaiting gateway match or database retry",
      },
    });
    throw err;
  }
}
export async function receive(
  p: Provider,
  bytes: Buffer,
  stamp: string,
  sig: string,
  eventId?: string,
) {
  verify(p, bytes, stamp, sig);
  const parsed = parseWebhook(p, bytes) ?? refundWebhook(p, bytes);
  if (!parsed) return;
  const { type, item } = parsed;
  const payloadHash = digest(JSON.stringify(item));
  const eventKey = mode + ":" + digest(eventId || payloadHash);
  const row = await db.webhookEvent.upsert({
    where: { provider_eventKey: { provider: p, eventKey } },
    update: {},
    create: {
      provider: p,
      eventKey,
      eventType: type,
      payload: item,
      payloadHash,
      processingStatus: "RECEIVED",
      nextRetryAt: new Date(),
    },
  });
  check(row.payloadHash === payloadHash, "Conflicting webhook identifier.");
  await processHook(row);
}

export async function provision(g: GatewayOrder, recover = false) {
  const order = await db.order.findUniqueOrThrow({ where: { id: g.orderId } });
  try {
    const result = await createGateway(g, order, recover);
    return await db.gatewayOrder.update({
      where: { id: g.id },
      data: { ...result, creationStatus: "READY", failureReason: null },
    });
  } catch (err) {
    const rejected =
      !recover &&
      err instanceof Problem &&
      /HTTP (400|401|403|422)$/.test(err.message);
    await db.gatewayOrder.updateMany({
      where: { id: g.id, gatewayOrderId: null },
      data: {
        creationStatus: rejected ? "FAILED" : "UNCERTAIN",
        failureReason: rejected
          ? "Provider rejected order setup"
          : "Checking order creation",
      },
    });
    throw new Problem(
      502,
      rejected
        ? "Gateway setup failed. Check test credentials and order configuration."
        : "Checking order creation. Please wait before retrying.",
    );
  }
}
export async function sync(g: GatewayOrder, force = false) {
  check(g.environment === mode, "Different payment environment.");
  if (simulated) return;
  const claim = await db.gatewayOrder.updateMany({
    where: {
      id: g.id,
      ...(force
        ? {}
        : {
            OR: [
              { lastCheckedAt: null },
              { lastCheckedAt: { lt: new Date(Date.now() - 10000) } },
            ],
          }),
    },
    data: { lastCheckedAt: new Date() },
  });
  if (!claim.count) return;
  if (!g.gatewayOrderId) {
    if (
      g.creationStatus === "FAILED" ||
      (g.creationStatus === "CREATING" &&
        Date.now() - g.createdAt.getTime() < 30000)
    )
      return;
    g = await provision(g, true);
  }
  const events = await fetchAttempts(g);
  for (const e of events) await record(g.provider, e);
}
let running = false;
export async function reconcile() {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    const hooks = await db.webhookEvent.findMany({
      where: {
        eventKey: { startsWith: mode + ":" },
        nextRetryAt: { lte: now },
      },
      take: 50,
      orderBy: { nextRetryAt: "asc" },
    });
    for (const row of hooks) await processHook(row).catch(() => {});
    if (!simulated) {
      const due = await db.gatewayOrder.findMany({
        where: {
          environment: mode,
          creationStatus: { not: "FAILED" },
          createdAt: { gte: new Date(Date.now() - 86400000) },
          OR: [
            { lastCheckedAt: null },
            { lastCheckedAt: { lt: new Date(Date.now() - 300000) } },
          ],
        },
        orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
        take: 40,
      });
      for (const g of due)
        await sync(g).catch(() =>
          console.warn("Sandbox reconciliation deferred", g.id),
        );
    }
    await db.order.updateMany({
      where: {
        orderStatus: "OPEN",
        paymentStatus: { in: ["FAILED", "PENDING"] },
        paymentExpiresAt: { lte: now },
        paymentReviewRequired: false,
        OR: [
          { gatewayOrders: { none: {} } },
          { gatewayOrders: { some: { environment: mode } } },
        ],
      },
      data: { orderStatus: "CANCELLED", paymentStatus: "EXPIRED" },
    });
  } finally {
    running = false;
  }
}
