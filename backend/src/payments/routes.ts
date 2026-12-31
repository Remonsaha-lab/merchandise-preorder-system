import { reports, reconcileGateway } from "./reports.js";
import { Router, raw } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { db, check } from "../core.js";
import {
  mode,
  providers,
  signature,
  simulated,
  verifyCheckout,
} from "./providers.js";
import { lockOrder, provision, receive, sync, record } from "./ledger.js";

const uuid = z.string().uuid();
const provider = z.enum(["RAZORPAY", "CASHFREE"]);
export const hooks = Router();
hooks.post(
  "/:provider",
  raw({ type: "application/json", limit: "256kb", inflate: false }),
  async (req, res) => {
    check(!simulated, "External webhooks disabled in simulation.", 404);
    const p = provider.parse(req.params.provider.toUpperCase()),
      rz = p === "RAZORPAY";
    await receive(
      p,
      req.body,
      req.get("x-webhook-timestamp") || "",
      req.get(rz ? "x-razorpay-signature" : "x-webhook-signature") || "",
      req.get(rz ? "x-razorpay-event-id" : "x-idempotency-key"),
    );
    res.sendStatus(200);
  },
);

export const payments = Router();
const limit = rateLimit({
  windowMs: 60000,
  limit: 30,
  keyGenerator: (_req, res) => res.locals.uid,
  message: { error: "Please wait before checking again." },
});
async function owned(id: unknown, userId: string) {
  const order = await db.order.findFirst({
    where: { id: uuid.parse(id), userId },
    include: {
      gatewayOrders: {
        include: {
          payments: {
            orderBy: { createdAt: "desc" },
            select: {
              providerPaymentId: true,
              amount: true,
              status: true,
              paymentMethod: true,
              createdAt: true,
              isDuplicate: true,
              failureReason: true,
            },
          },
        },
      },
    },
  });
  check(order, "Order not found.", 404);
  return order;
}
async function gateway(id: unknown, userId: string) {
  const g = (await owned(id, userId)).gatewayOrders[0];
  check(g && g.environment === mode, "No matching payment session.", 404);
  return g;
}
payments.get("/gateways", (_req, res) => {
  res.json({ mode, providers });
});
payments.get(["/:id/status", "/:id/history"], async (req, res) => {
  const o = await owned(req.params.id, res.locals.uid);
  const g = o.gatewayOrders[0];
  if (req.path.endsWith("/history")) {
    res.json(g?.payments ?? []);
    return;
  }
  res.json({
    mode,
    providers,
    provider: g?.provider,
    environment: g?.environment,
    creation: g?.creationStatus,
    status: o.paymentStatus,
    orderStatus: o.orderStatus,
    review: o.paymentReviewRequired,
    attempts: g?.payments ?? [],
  });
});
const start = z
  .object({ orderId: uuid, provider, idempotencyKey: uuid })
  .strict();
payments.post(["/initiate", "/:id/retry"], limit, async (req, res) => {
  const input = start.parse(req.body);
  if (req.params.id)
    check(req.params.id === input.orderId, "Invalid order.", 400);
  check(providers.includes(input.provider), "Gateway unavailable.", 400);
  const { orderId, idempotencyKey } = input;
  const existing = (await owned(orderId, res.locals.uid)).gatewayOrders[0];
  if (existing?.creationStatus === "READY" && !simulated) {
    check(
      existing.environment === mode && existing.status !== "SUCCESS",
      "Checkout already completed or unavailable.",
    );
    check(
      existing.provider === input.provider,
      "Continue with the original gateway.",
    );
    await sync(existing, true);
  }
  const reservation = await db.$transaction(async (tx) => {
    const o = await lockOrder(tx, orderId);
    check(
      o.userId === res.locals.uid &&
        o.orderStatus === "OPEN" &&
        !o.paymentReviewRequired &&
        !o.successfulPaymentId &&
        ["FAILED", "PENDING"].includes(o.paymentStatus) &&
        o.paymentExpiresAt &&
        o.paymentExpiresAt > new Date(),
      "Order is closed, paid, expired or under review.",
    );
    const prior = await tx.gatewayOrder.findFirst({ where: { orderId } });
    if (prior) {
      check(
        prior.environment === mode && prior.provider === input.provider,
        "Continue with the original gateway.",
      );
      check(
        prior.creationStatus === "READY" || prior.creationStatus === "FAILED",
        "Checking the existing checkout. Please wait.",
      );
      check(
        !(await tx.payment.count({
          where: {
            gatewayOrderId: prior.id,
            status: { in: ["INITIATED", "AUTHORIZED", "PENDING", "SUCCESS"] },
          },
        })),
        "Payment is still being verified.",
      );
      if (prior.creationStatus === "READY") return { g: prior, create: false };
      return {
        g: await tx.gatewayOrder.update({
          where: { id: prior.id },
          data: { creationStatus: "CREATING" },
        }),
        create: true,
      };
    }
    const g = await tx.gatewayOrder.create({
      data: {
        orderId,
        amount: o.totalAmount,
        currency: o.currency,
        provider: input.provider,
        idempotencyKey,
        expiresAt: o.paymentExpiresAt,
        environment: mode,
        creationStatus: "CREATING",
      },
    });
    return { g, create: true };
  });
  const g = reservation.create ? await provision(reservation.g) : reservation.g;
  res.json({
    mode,
    provider: g.provider,
    amount: g.amount,
    remote: g.gatewayOrderId,
    session: g.checkoutSession,
    key:
      g.provider === "RAZORPAY" && !simulated
        ? process.env.RAZORPAY_KEY_ID
        : undefined,
  });
});
payments.post("/razorpay/verify", limit, async (req, res) => {
  const g = await gateway(req.body.orderId, res.locals.uid);
  check(g.gatewayOrderId === req.body.razorpay_order_id, "Order mismatch.");
  const pid = z.string().min(1).max(150).parse(req.body.razorpay_payment_id);
  verifyCheckout(g, pid, z.string().parse(req.body.razorpay_signature));
  // A signed checkout identifies a real attempt, but capture must be confirmed separately.
  await record("RAZORPAY", {
    remote: g.gatewayOrderId!,
    pid,
    amount: g.amount,
    currency: g.currency,
    status: "PENDING",
    method: "OTHER",
    code: null,
  });
  await sync(g, true);
  res.json({ ok: true });
});
payments.post(["/cashfree/verify", "/refresh"], limit, async (req, res) => {
  const g = await gateway(req.body.orderId, res.locals.uid);
  if (req.path.includes("cashfree"))
    check(g.provider === "CASHFREE", "Order mismatch.");
  await sync(g);
  res.json({ ok: true });
});

// Only available in an explicitly isolated development environment.
if (simulated)
  payments.post("/simulate", limit, async (req, res) => {
    const { orderId, outcome, method } = z
      .object({
        orderId: uuid,
        outcome: z.enum(["SUCCESS", "FAILED", "PENDING", "CANCELLED"]),
        method: z.enum(["UPI", "CARD", "NETBANKING"]),
      })
      .parse(req.body);
    const o = await owned(orderId, res.locals.uid),
      g = o.gatewayOrders[0];
    check(
      g?.environment === "simulate" &&
        g.gatewayOrderId &&
        o.orderStatus === "OPEN" &&
        !o.paymentReviewRequired &&
        o.paymentExpiresAt &&
        o.paymentExpiresAt > new Date(),
      "Simulation closed.",
    );
    const pending = g.payments.find(
      (i) => i.status === "AUTHORIZED" || i.status === "PENDING",
    );
    const pid = pending?.providerPaymentId || "sim_" + randomUUID();
    const channel = pending?.paymentMethod || method;
    const stamp = String(Date.now());
    const status = {
      SUCCESS: "captured",
      FAILED: "failed",
      CANCELLED: "failed",
      PENDING: "authorized",
    }[outcome];
    if (outcome === "PENDING" && g.provider === "CASHFREE") {
      await record(g.provider, {
        pid,
        amount: g.amount,
        currency: "INR",
        status: "PENDING",
        remote: g.gatewayOrderId,
        method: channel,
        code: null,
      });
    } else {
      const data =
        g.provider === "RAZORPAY"
          ? {
              event: "payment." + status,
              payload: {
                payment: {
                  entity: {
                    id: pid,
                    order_id: g.gatewayOrderId,
                    amount: g.amount,
                    currency: "INR",
                    status,
                    method: channel,
                  },
                },
              },
            }
          : {
              type:
                "PAYMENT_" +
                (outcome === "CANCELLED" ? "USER_DROPPED" : outcome) +
                "_WEBHOOK",
              data: {
                order: { order_id: g.gatewayOrderId },
                payment: {
                  cf_payment_id: pid,
                  payment_amount: g.amount / 100,
                  payment_currency: "INR",
                  payment_status:
                    outcome === "CANCELLED" ? "USER_DROPPED" : outcome,
                  payment_group: channel,
                },
              },
            };
      const bytes = Buffer.from(JSON.stringify(data));
      await receive(
        g.provider,
        bytes,
        stamp,
        signature(g.provider, bytes, stamp),
      );
    }
    res.json({ ok: true });
  });
export const adminPayments = Router();
adminPayments.use(async (_req, res, next) => {
  const user = await db.user.findUnique({ where: { id: res.locals.uid } });
  check(
    user?.role === "ADMIN" &&
      user.isActive &&
      user.emailVerifiedAt &&
      (simulated || !user.email.endsWith("@example.invalid")),
    "Admin only.",
    403,
  );
  next();
});
adminPayments.use(reports);
adminPayments.post("/reports/:id/reconcile", limit, async (req, res) => {
  res.json(await reconcileGateway(uuid.parse(req.params.id), res.locals.uid));
});
adminPayments.get("/payments", async (_req, res) => {
  res.json(
    await db.payment.findMany({
      where: { gatewayOrder: { environment: mode } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  );
});
adminPayments.get("/payments/:id", async (req, res) => {
  const payment = await db.payment.findFirst({
    where: {
      id: uuid.parse(req.params.id),
      gatewayOrder: { environment: mode },
    },
    include: { discrepancies: true },
  });
  check(payment, "Payment not found.", 404);
  res.json(payment);
});
adminPayments.get("/discrepancies", async (_req, res) => {
  res.json(
    await db.paymentDiscrepancy.findMany({
      where: { order: { gatewayOrders: { some: { environment: mode } } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  );
});
adminPayments.get("/webhooks", async (_req, res) => {
  res.json(
    await db.webhookEvent.findMany({
      where: { eventKey: { startsWith: mode + ":" } },
      orderBy: { receivedAt: "desc" },
      take: 100,
    }),
  );
});
adminPayments.post("/payments/:id/reconcile", limit, async (req, res) => {
  const pay = await db.payment.findUniqueOrThrow({
    where: { id: uuid.parse(req.params.id) },
    include: { gatewayOrder: true },
  });
  res.json({
    ok: true,
    ...(await reconcileGateway(pay.gatewayOrder.id, res.locals.uid)),
  });
});
