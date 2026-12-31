import { z } from "zod";
import type { Provider, Prisma, WebhookEvent } from "@prisma/client";
import { check, db, digest } from "../core.js";
import { mode, paise, request, simulated } from "./providers.js";
import { lockOrder } from "./orderLock.js";

const ref = z.string().min(1).max(150);
const external = z.union([ref, z.number().int().safe()]).transform(String);
const result = z.object({
  kind: z.literal("refund"),
  pid: ref,
  rid: ref,
  merchant: ref.nullable(),
  order: ref.nullable(),
  amount: z.number().int().positive(),
  currency: z.string().length(3),
  state: z.enum(["SUCCESS", "PROCESSING", "FAILED"]),
  raw: ref,
});
type Result = z.infer<typeof result>;
function normalize(p: Provider, value: unknown): Result {
  const obj = z.record(z.string(), z.unknown()).parse(value);
  const rz = p === "RAZORPAY";
  const raw = ref.parse(rz ? obj.status : obj.refund_status).toUpperCase();
  const state =
    raw === (rz ? "PROCESSED" : "SUCCESS")
      ? "SUCCESS"
      : (rz ? ["FAILED"] : ["FAILED", "CANCELLED", "REJECTED"]).includes(raw)
        ? "FAILED"
        : "PROCESSING";
  return result.parse({
    kind: "refund",
    raw,
    state,
    pid: external.parse(rz ? obj.payment_id : obj.cf_payment_id),
    rid: external.parse(rz ? obj.id : obj.cf_refund_id),
    merchant: (rz ? obj.receipt : obj.refund_id) ?? null,
    order: rz ? null : ref.parse(obj.order_id),
    amount: rz
      ? obj.amount
      : paise(z.union([z.number(), z.string()]).parse(obj.refund_amount)),
    currency: rz ? obj.currency : obj.refund_currency,
  });
}
export function refundWebhook(p: Provider, bytes: Buffer) {
  const data = JSON.parse(bytes.toString("utf8"));
  const rz = p === "RAZORPAY",
    type = rz ? data?.event : data?.type;
  if (
    !(
      rz
        ? [
            "refund.created",
            "refund.processed",
            "refund.failed",
            "refund.speed_changed",
          ]
        : ["REFUND_STATUS_WEBHOOK", "AUTO_REFUND_STATUS_WEBHOOK"]
    ).includes(type)
  )
    return null;
  const item = normalize(
    p,
    rz
      ? data.payload?.refund?.entity
      : (data.data?.refund ?? data.data?.auto_refund),
  );
  if (type === "refund.failed" || type === "refund.processed")
    check(
      item.state === (type === "refund.failed" ? "FAILED" : "SUCCESS"),
      "Inconsistent refund event.",
      400,
    );
  return { item, type };
}
export async function transition(
  tx: Prisma.TransactionClient,
  orderId: string,
  state: "REQUESTED" | "REJECTED" | "FAILED" | "SUCCESS",
) {
  const revoke = state === "SUCCESS",
    hold = state === "REQUESTED";
  const c = await tx.collection.updateMany({
    where: {
      orderId,
      revokedAt: null,
      collectedAt: null,
      status: hold ? "READY" : "BLOCKED",
    },
    data: {
      status: hold ? "BLOCKED" : revoke ? "REVOKED" : "READY",
      revokedAt: revoke ? new Date() : null,
    },
  });
  check(
    c.count === 1,
    "Pickup state changed. Check the order before continuing.",
  );
  await tx.order.update({
    where: { id: orderId },
    data: {
      paymentStatus: hold ? "REFUND_PENDING" : revoke ? "REFUNDED" : "PAID",
      orderStatus: revoke ? "CANCELLED" : "CONFIRMED",
    },
  });
}
export async function applyRefund(
  p: Provider,
  payload: unknown,
  hook?: WebhookEvent,
  expectedId?: string,
) {
  const e = result.parse(payload);
  await db.$transaction(async (tx) => {
    const payment = await tx.payment.findUnique({
      where: {
        provider_providerPaymentId: { provider: p, providerPaymentId: e.pid },
      },
      include: { gatewayOrder: true },
    });
    check(
      payment?.gatewayOrder.environment === mode,
      "Unmatched refund payment.",
      503,
    );
    const g = payment.gatewayOrder;
    const o = await lockOrder(tx, g.orderId);
    const r = await tx.refund.findFirst({
      where: {
        paymentId: payment.id,
        OR: [
          { providerRefundId: e.rid },
          ...(e.merchant && z.string().uuid().safeParse(e.merchant).success
            ? [{ id: e.merchant }]
            : []),
        ],
      },
    });
    // A Razorpay webhook can beat the POST response and omit the merchant receipt.
    if (!r && hook && p === "RAZORPAY" && !e.merchant && hook.retryCount < 3) {
      const awaiting = await tx.refund.count({
        where: {
          paymentId: payment.id,
          status: "PROCESSING",
          providerRefundId: null,
        },
      });
      check(!awaiting, "Awaiting provider refund ID.", 503);
    }
    const matched =
      r &&
      (!expectedId || expectedId === r.id) &&
      (!e.merchant || e.merchant === r.id) &&
      (!r.providerRefundId || r.providerRefundId === e.rid) &&
      (p === "RAZORPAY" || e.order === g.gatewayOrderId) &&
      r.amount === e.amount &&
      payment.amount === e.amount &&
      o.totalAmount === e.amount &&
      e.currency === "INR" &&
      payment.id === o.successfulPaymentId &&
      !!r.approvedById;
    const now = new Date();
    if (
      !matched ||
      !r ||
      r.status === "REJECTED" ||
      r.status === "REQUESTED" ||
      (r.status === "FAILED" && e.state === "SUCCESS")
    ) {
      // Never release a pass for an unrecognised, partial, or contradictory refund.
      const fingerprint = digest("refund:" + payment.id + ":" + e.rid);
      await tx.paymentDiscrepancy.upsert({
        where: { fingerprint },
        update: {},
        create: {
          fingerprint,
          orderId: o.id,
          paymentId: payment.id,
          type: "REFUND_MISMATCH",
          description: [p, e.rid, e.amount, e.currency, e.raw].join(" "),
        },
      });
      await tx.order.update({
        where: { id: o.id },
        data: { paymentReviewRequired: true },
      });
    } else if (r.status === "PROCESSING") {
      const terminal = e.state !== "PROCESSING";
      await tx.refund.update({
        where: { id: r.id },
        data: {
          status: e.state,
          providerStatus: e.raw,
          providerRefundId: e.rid,
          checkedAt: now,
          processedAt: terminal ? now : null,
        },
      });
      if (e.state !== "PROCESSING") {
        await transition(tx, o.id, e.state);
        await tx.auditLog.create({
          data: {
            entityId: o.id,
            entityType: "Order",
            action: "REFUND_" + e.state,
            metadata: {
              refundId: r.id,
              providerRefundId: e.rid,
              environment: mode,
            },
          },
        });
      }
    }
    if (hook)
      await tx.webhookEvent.update({
        where: { id: hook.id },
        data: {
          processingStatus: "PROCESSED",
          nextRetryAt: null,
          processedAt: now,
          errorMessage: null,
          paymentId: payment.id,
        },
      });
  });
}

export const includePayment = {
  payment: { include: { gatewayOrder: true } },
} as const;
export type Refund = Prisma.RefundGetPayload<{
  include: typeof includePayment;
}>;
export async function contact(r: Refund, submit: boolean) {
  const p = r.payment.provider,
    g = r.payment.gatewayOrder;
  check(
    g.environment === mode &&
      !simulated &&
      r.status === "PROCESSING" &&
      r.approvedById &&
      g.gatewayOrderId,
    "This refund cannot be submitted.",
  );
  const pid = encodeURIComponent(r.payment.providerPaymentId),
    oid = encodeURIComponent(g.gatewayOrderId);
  let data;
  if (p === "RAZORPAY") {
    if (submit)
      data = await request(
        p,
        "payments/" + pid + "/refund",
        { amount: r.amount, speed: "normal", receipt: r.id },
        r.idempotencyKey,
      );
    else if (r.providerRefundId)
      data = await request(
        p,
        "refunds/" + encodeURIComponent(r.providerRefundId),
      );
    else
      data = (await request(p, "payments/" + pid + "/refunds")).items.find(
        (v: { receipt: string }) => v.receipt === r.id,
      );
  } else {
    const base = "orders/" + oid + "/refunds";
    data = submit
      ? await request(
          p,
          base,
          {
            refund_amount: r.amount / 100,
            refund_id: r.id,
            refund_note: "Merchandise refund",
          },
          r.idempotencyKey,
        )
      : await request(p, base + "/" + r.id);
  }
  const event = normalize(p, data);
  check(
    event.pid === r.payment.providerPaymentId,
    "Provider payment does not match.",
  );
  if (!event.merchant && p === "RAZORPAY" && submit) event.merchant = r.id;
  await applyRefund(p, event, undefined, r.id);
}
export async function pollRefunds() {
  if (simulated) return;
  const due = await db.refund.findMany({
    where: {
      status: "PROCESSING",
      payment: { gatewayOrder: { environment: mode } },
      OR: [
        { checkedAt: null },
        { checkedAt: { lt: new Date(Date.now() - 90000) } },
      ],
    },
    orderBy: { checkedAt: "asc" },
    take: 20,
    include: includePayment,
  });
  for (const r of due) {
    const claimed = await db.refund.updateMany({
      where: { id: r.id, status: "PROCESSING", checkedAt: r.checkedAt },
      data: { checkedAt: new Date() },
    });
    if (claimed.count)
      await contact(r, false).catch(() =>
        console.warn("Refund lookup deferred", r.id),
      );
  }
}
