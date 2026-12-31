import { Router } from "express";
import { z } from "zod";
import { db, check, digest } from "./core.js";
import { accepted, details, issue } from "./fulfilment.js";
import { lockOrder, receive } from "./payments/ledger.js";
import { mode, signature, simulated, providers } from "./payments/providers.js";
import {
  contact,
  includePayment,
  transition,
} from "./payments/refundLedger.js";

const id = z.string().uuid();
const message = z
  .string()
  .trim()
  .min(5, "Enter at least five characters.")
  .max(400);
const visible = {
  id: true,
  createdAt: true,
  decidedAt: true,
  processedAt: true,
  amount: true,
  reason: true,
  status: true,
  providerRefundId: true,
  decisionNote: true,
  providerStatus: true,
} as const;
export const refunds = Router();
refunds.get("/orders/:id/refunds", async (req, res) => {
  const o = await db.order.findFirst({
    where: { id: id.parse(req.params.id), userId: res.locals.uid },
    include: details,
  });
  check(o && accepted(o), "Verified purchase not found.", 404);
  const rows = await db.refund.findMany({
    where: { paymentId: o.successfulPaymentId! },
    select: visible,
    orderBy: { createdAt: "desc" },
  });
  res.json({
    rows,
    canRequest:
      o.paymentStatus === "PAID" &&
      o.orderStatus === "CONFIRMED" &&
      !o.paymentReviewRequired &&
      (!o.collection || o.collection.status === "READY"),
  });
});
refunds.post("/orders/:id/refunds", async (req, res) => {
  const orderId = id.parse(req.params.id),
    userId = res.locals.uid;
  const { reason, idempotencyKey } = z
    .object({ reason: message, idempotencyKey: id })
    .strict()
    .parse(req.body);
  const result = await db.$transaction(async (tx) => {
    check(
      await tx.order.count({ where: { id: orderId, userId } }),
      "Order not found.",
      404,
    );
    await lockOrder(tx, orderId);
    const o = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: details,
    });
    check(accepted(o) && o.successfulPaymentId, "Payment is not eligible.");
    const paymentId = o.successfulPaymentId;
    const previous = await tx.refund.findUnique({
      where: { idempotencyKey },
      select: { ...visible, paymentId: true },
    });
    if (previous) {
      check(
        previous.paymentId === paymentId && previous.reason === reason,
        "Request key already used.",
      );
      const { paymentId: _, ...publicRow } = previous;
      return publicRow;
    }
    check(
      o.paymentStatus === "PAID" &&
        o.orderStatus === "CONFIRMED" &&
        !o.paymentReviewRequired &&
        !o.collection?.collectedAt,
      "Only paid, uncollected orders without payment disputes qualify.",
    );
    if (!o.collection)
      await issue(tx, o.id, paymentId, o.totalAmount, o.orderNumber);
    await transition(tx, orderId, "REQUESTED");
    const row = await tx.refund.create({
      data: { paymentId, amount: o.totalAmount, reason, idempotencyKey },
      select: visible,
    });
    await tx.auditLog.create({
      data: {
        userId,
        entityId: o.id,
        entityType: "Order",
        action: "REFUND_REQUESTED",
        metadata: { refundId: row.id },
      },
    });
    return row;
  });
  res.json(result);
});

refunds.use("/admin/refunds", async (_req, res, next) => {
  const user = await db.user.findUnique({ where: { id: res.locals.uid } });
  check(
    user?.role === "ADMIN" &&
      user.isActive &&
      user.emailVerifiedAt &&
      (simulated || !user.email.endsWith("@example.invalid")),
    "Administrator access required.",
    403,
  );
  next();
});
refunds.get("/admin/refunds", async (_req, res) => {
  const rows = await db.refund.findMany({
    where: { payment: { gatewayOrder: { environment: mode } } },
    orderBy: { createdAt: "desc" },
    select: {
      ...visible,
      approvedBy: { select: { fullName: true } },
      payment: {
        select: {
          provider: true,
          providerPaymentId: true,
          gatewayOrder: {
            select: {
              order: {
                select: {
                  orderNumber: true,
                  customerName: true,
                  paymentReviewRequired: true,
                  items: {
                    select: { productName: true, size: true, quantity: true },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  res.json({
    mode,
    rows: rows.map(({ payment, ...r }) => ({
      ...r,
      provider: payment.provider,
      paymentId: payment.providerPaymentId,
      ...payment.gatewayOrder.order,
    })),
  });
});
refunds.post("/admin/refunds/:id/decision", async (req, res) => {
  const refundId = id.parse(req.params.id),
    userId = res.locals.uid;
  const input = z
    .discriminatedUnion("decision", [
      z.object({
        decision: z.literal("approve"),
        note: z.string().trim().max(400).optional(),
      }),
      z.object({ decision: z.literal("reject"), note: message }),
    ])
    .parse(req.body);
  const approve = input.decision === "approve";
  const row = await db.$transaction(async (tx) => {
    const initial = await tx.refund.findUnique({
      where: { id: refundId },
      include: includePayment,
    });
    check(
      initial?.payment.gatewayOrder.environment === mode,
      "Request not found.",
      404,
    );
    const orderId = initial.payment.gatewayOrder.orderId;
    await lockOrder(tx, orderId);
    const o = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: details,
    });
    check(
      o.userId !== userId,
      "A different administrator must review your own request.",
      403,
    );
    check(
      accepted(o) &&
        o.successfulPaymentId === initial.paymentId &&
        o.paymentStatus === "REFUND_PENDING" &&
        o.orderStatus === "CONFIRMED" &&
        o.collection?.status === "BLOCKED" &&
        !o.collection.collectedAt &&
        !o.collection.revokedAt &&
        o.totalAmount === initial.amount &&
        !o.paymentReviewRequired,
      "Order is already decided or under review.",
    );
    if (approve)
      check(
        providers.includes(initial.payment.provider),
        "Configure the original sandbox provider first.",
      );
    const now = new Date();
    const changed = await tx.refund.updateMany({
      where: { id: refundId, status: "REQUESTED" },
      data: {
        status: approve ? "PROCESSING" : "REJECTED",
        approvedById: approve ? userId : null,
        decidedAt: now,
        decisionNote: input.note || null,
        processedAt: approve ? null : now,
        checkedAt: now,
        providerStatus: approve ? "AWAITING_CONFIRMATION" : null,
      },
    });
    check(changed.count === 1, "Request already decided.");
    if (!approve) await transition(tx, o.id, "REJECTED");
    await tx.auditLog.create({
      data: {
        userId,
        entityType: "Order",
        entityId: o.id,
        action: approve ? "REFUND_APPROVED" : "REFUND_REJECTED",
        metadata: { refundId },
      },
    });
    return tx.refund.findUniqueOrThrow({
      where: { id: refundId },
      include: includePayment,
    });
  });
  // The decision is durable before the network call. Never release the QR on a timeout.
  if (approve && !simulated) {
    try {
      await contact(row, true);
    } catch {
      res
        .status(202)
        .json({
          notice:
            "Submission unconfirmed. Pickup is paused. Check the original provider before any further action.",
        });
      return;
    }
  }
  res.json({ ok: true });
});
refunds.post("/admin/refunds/:id/check", async (req, res) => {
  const r = await db.refund.findUnique({
    where: { id: id.parse(req.params.id) },
    include: includePayment,
  });
  check(
    r &&
      r.payment.gatewayOrder.environment === mode &&
      r.status === "PROCESSING",
    "No processing refund found.",
  );
  if (!simulated) {
    try {
      await contact(r, false);
    } catch {
      res
        .status(202)
        .json({
          notice:
            "No confirmed result. Check the gateway dashboard. Pickup remains paused.",
        });
      return;
    }
  } else {
    const status = z.enum(["SUCCESS", "FAILED"]).parse(req.body.outcome);
    const { provider: p, providerPaymentId: pid, gatewayOrder: g } = r.payment;
    const rid = "sim_refund_" + r.id;
    const bytes = Buffer.from(
      JSON.stringify(
        p === "RAZORPAY"
          ? {
              event:
                status === "SUCCESS" ? "refund.processed" : "refund.failed",
              payload: {
                refund: {
                  entity: {
                    id: rid,
                    payment_id: pid,
                    receipt: r.id,
                    amount: r.amount,
                    currency: "INR",
                    status: status === "SUCCESS" ? "processed" : "failed",
                  },
                },
              },
            }
          : {
              type: "REFUND_STATUS_WEBHOOK",
              data: {
                refund: {
                  cf_payment_id: pid,
                  order_id: g.gatewayOrderId,
                  refund_id: r.id,
                  cf_refund_id: rid,
                  refund_amount: r.amount / 100,
                  refund_currency: "INR",
                  refund_status: status === "SUCCESS" ? "SUCCESS" : "CANCELLED",
                },
              },
            },
      ),
    );
    const stamp = String(Date.now());
    await receive(
      p,
      bytes,
      stamp,
      signature(p, bytes, stamp),
      digest("refund:" + r.id + ":" + status),
    );
  }
  res.json({ ok: true });
});
