import { Router } from "express";
import { z } from "zod";
import { db, check, digest } from "../core.js";
import { accepted, details } from "../fulfilment.js";
import { mode, simulated, fetchAttempts } from "./providers.js";
import { lockOrder, record } from "./ledger.js";

export const reports = Router();
const date = z.iso.date();
const start = (day: string) => new Date(day + "T00:00:00+05:30");
const istDay = (d: Date) =>
  new Date(d.getTime() + 19800000).toISOString().slice(0, 10);
const uuid = z.string().uuid();
const query = z
  .object({
    from: date.optional(),
    to: date.optional(),
    provider: z.enum(["RAZORPAY", "CASHFREE"]).optional(),
    campaign: uuid.optional(),
  })
  .strict();
const metrics = () => ({
  orders: 0,
  paid: 0,
  gross: 0,
  refunds: 0,
  net: 0,
  units: 0,
  collected: 0,
  held: 0,
  failed: 0,
  review: 0,
  extra: 0,
});
type Metrics = ReturnType<typeof metrics>;
function group(map: Map<string, Metrics>, key: string) {
  if (!map.has(key)) map.set(key, metrics());
  return map.get(key)!;
}
reports.get("/reports", async (req, res) => {
  const { from, to, provider, campaign } = query.parse(req.query);
  check(
    !from || !to || from <= to,
    "Start date must come before the end date.",
    400,
  );
  const where = { environment: mode, provider };
  const [orders, campaigns] = await db.$transaction(
    [
      db.order.findMany({
        where: {
          gatewayOrders: { some: where },
          campaignId: campaign,
          createdAt: {
            gte: from ? start(from) : undefined,
            lt: to ? new Date(start(to).getTime() + 86400000) : undefined,
          },
        },
        orderBy: { createdAt: "desc" },
        include: {
          ...details,
          discrepancies: {
            where: { status: "OPEN" },
            select: { type: true, description: true },
          },
          gatewayOrders: {
            where,
            select: {
              id: true,
              provider: true,
              gatewayOrderId: true,
              creationStatus: true,
              payments: {
                orderBy: { createdAt: "desc" },
                select: {
                  id: true,
                  providerPaymentId: true,
                  paymentMethod: true,
                  status: true,
                  amount: true,
                  isDuplicate: true,
                  refunds: {
                    select: {
                      status: true,
                      amount: true,
                      providerRefundId: true,
                    },
                  },
                },
              },
            },
          },
        },
      }),
      db.campaign.findMany({
        where: {
          orders: { some: { gatewayOrders: { some: { environment: mode } } } },
        },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  const history = await db.auditLog.findMany({
    where: {
      entityType: "Order",
      entityId: { in: orders.map((o) => o.id) },
      action: { in: ["ADMIN_RECONCILE", "ADMIN_REVIEW_NOTE"] },
    },
    orderBy: { createdAt: "desc" },
    select: {
      entityId: true,
      createdAt: true,
      action: true,
      metadata: true,
      user: { select: { fullName: true } },
    },
  });
  const logs = new Map<string, typeof history>();
  for (const h of history) {
    const list = logs.get(h.entityId) ?? [];
    if (list.length < 10) list.push(h);
    logs.set(h.entityId, list);
  }
  const totals = metrics(),
    daily = new Map<string, Metrics>(),
    gateways = new Map<string, Metrics>(),
    methods = new Map<string, Metrics>();
  const products = new Map<
    string,
    {
      name: string;
      color: string;
      size: string;
      ordered: number;
      returned: number;
      units: number;
      collected: number;
      held: number;
      net: number;
    }
  >();
  const rows = orders.map((o) => {
    const g =
      o.gatewayOrders.find((x) =>
        x.payments.some((p) => p.id === o.successfulPaymentId),
      ) ?? o.gatewayOrders[0];
    const attempts = g.payments;
    const payment = accepted(o)
      ? attempts.find((p) => p.id === o.successfulPaymentId)
      : undefined;
    const gross = payment?.amount ?? 0;
    const refunds =
      payment?.refunds
        .filter((r) => r.status === "SUCCESS")
        .reduce((n, r) => n + r.amount, 0) ?? 0;
    const extra = attempts
      .filter((p) => p.status === "SUCCESS" && p.id !== payment?.id)
      .reduce((n, p) => n + p.amount, 0);
    const failed = attempts.filter((p) => p.status === "FAILED").length;
    const day = istDay(o.createdAt);
    const collected = o.collection?.status === "COLLECTED";
    const review =
      o.paymentReviewRequired ||
      o.discrepancies.length > 0 ||
      !!extra ||
      (!!payment &&
        o.items.reduce((n, i) => n + i.quantity * i.unitPrice, 0) !== gross);
    const held =
      !collected &&
      (review ||
        o.paymentStatus === "REFUND_PENDING" ||
        o.collection?.status !== "READY");
    const units =
      payment && !refunds ? o.items.reduce((n, i) => n + i.quantity, 0) : 0;
    for (const m of [
      totals,
      group(daily, day),
      group(gateways, g.provider),
      ...(payment ? [group(methods, payment.paymentMethod ?? "OTHER")] : []),
    ]) {
      m.orders++;
      m.paid += Number(!!payment);
      m.gross += gross;
      m.refunds += refunds;
      m.net += gross - refunds;
      m.units += units;
      m.collected += collected ? units : 0;
      m.held += held ? units : 0;
      m.failed += failed;
      m.review += Number(review);
      m.extra += extra;
    }
    if (payment)
      for (const item of o.items) {
        const { productName: name, color, size, quantity: q, unitPrice } = item;
        const key = JSON.stringify([name, color, size]);
        const p = products.get(key) ?? {
          name,
          color,
          size,
          ordered: 0,
          returned: 0,
          units: 0,
          collected: 0,
          held: 0,
          net: 0,
        };
        p.ordered += q;
        if (refunds) p.returned += q;
        else {
          p.units += q;
          p.collected += collected ? q : 0;
          p.held += held ? q : 0;
          p.net += q * unitPrice;
        }
        products.set(key, p);
      }
    return {
      id: g.id,
      number: o.orderNumber,
      day,
      campaign: o.campaign.name,
      provider: g.provider,
      remote: g.gatewayOrderId,
      status: o.paymentStatus,
      creation: g.creationStatus,
      pickup: o.collection?.status,
      expected: o.totalAmount,
      gross,
      refunds,
      extra,
      review,
      issues: o.discrepancies,
      attempts: attempts.map(({ id, ...a }) => ({
        ...a,
        accepted: id === payment?.id,
      })),
      history: logs.get(o.id) ?? [],
    };
  });
  res.json({
    mode,
    campaigns,
    totals,
    daily: Object.fromEntries(daily),
    gateways: Object.fromEntries(gateways),
    methods: Object.fromEntries(methods),
    products: [...products.values()].sort((a, b) => b.units - a.units),
    rows,
  });
});

reports.post("/reports/:id/note", async (req, res) => {
  const note = z.string().trim().min(5).max(400).parse(req.body.note);
  const g = await db.gatewayOrder.findFirst({
    where: { id: uuid.parse(req.params.id), environment: mode },
  });
  check(g, "Gateway order not found.", 404);
  await db.auditLog.create({
    data: {
      entityId: g.orderId,
      entityType: "Order",
      userId: res.locals.uid,
      action: "ADMIN_REVIEW_NOTE",
      metadata: { note, mode },
    },
  });
  res.json({ ok: true });
});

export async function reconcileGateway(id: string, userId: string) {
  const g = await db.gatewayOrder.findFirst({
    where: { id, environment: mode },
  });
  check(g, "Gateway order not found.", 404);
  check(
    simulated || g.gatewayOrderId,
    "No gateway reference yet. Wait for recovery.",
  );
  const remote = simulated ? null : await fetchAttempts(g);
  // A refunded charge only corroborates an existing, fully refunded sale.
  // It must never create a new paid order or pickup pass.
  if (remote?.some((e) => e.refunded)) {
    const confirmed = await db.payment.findMany({
      where: {
        gatewayOrderId: g.id,
        status: "SUCCESS",
        refunds: { some: { status: "SUCCESS", amount: g.amount } },
      },
    });
    for (const e of remote)
      if (e.refunded && confirmed.some((p) => p.providerPaymentId === e.pid))
        e.status = "SUCCESS";
  }
  // Only gateway evidence may add an attempt. Preserve the existing acceptance rules.
  if (remote)
    for (const event of remote)
      if (!event.refunded) await record(g.provider, event);
  return db.$transaction(async (tx) => {
    const o = await lockOrder(tx, g.orderId);
    const payments = await tx.payment.findMany({
      where: { gatewayOrderId: g.id },
    });
    const problems: string[] = [];
    const fingerprint = digest("reconcile:" + g.id);
    const missing =
      remote &&
      (remote.some((e) => e.refunded && e.status !== "SUCCESS") ||
        payments.some(
          (p) =>
            p.status === "SUCCESS" &&
            !remote.some(
              (e) =>
                e.pid === p.providerPaymentId &&
                e.status === "SUCCESS" &&
                e.amount === p.amount &&
                e.currency === p.currency,
            ),
        ));
    if (missing) {
      const description =
        "The gateway and local capture or refund records disagree.";
      await tx.paymentDiscrepancy.upsert({
        where: { fingerprint },
        create: {
          orderId: o.id,
          fingerprint,
          type: "UNCONFIRMED_CAPTURE",
          description,
        },
        update: { status: "OPEN", resolvedAt: null, resolvedBy: null },
      });
      await tx.order.update({
        where: { id: o.id },
        data: { paymentReviewRequired: true },
      });
    } else if (
      remote?.some((e) => e.status === "SUCCESS") &&
      payments.some((p) => p.id === o.successfulPaymentId)
    ) {
      const closed = await tx.paymentDiscrepancy.updateMany({
        where: { fingerprint, status: "OPEN" },
        data: {
          status: "RESOLVED",
          resolvedAt: new Date(),
          resolvedBy: userId,
        },
      });
      if (
        closed.count &&
        !(await tx.paymentDiscrepancy.count({
          where: { orderId: o.id, status: "OPEN" },
        }))
      )
        await tx.order.update({
          where: { id: o.id },
          data: { paymentReviewRequired: false },
        });
    }
    const issues = await tx.paymentDiscrepancy.findMany({
      where: { orderId: o.id, status: "OPEN" },
    });
    problems.push(...issues.map((i) => i.type));
    if (
      payments.some(
        (p) =>
          p.status === "SUCCESS" &&
          (p.id !== o.successfulPaymentId ||
            p.amount !== o.totalAmount ||
            p.isDuplicate ||
            !p.verifiedAt),
      )
    )
      problems.push("UNALLOCATED_PAYMENT");
    const lines = await tx.orderItem.findMany({ where: { orderId: o.id } });
    if (
      lines.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0) !==
      o.totalAmount
    )
      problems.push("ITEM_TOTAL");
    if (g.amount !== o.totalAmount || g.currency !== o.currency)
      problems.push("ORDER_AMOUNT");
    const result = problems.length
      ? "Review required"
      : !payments.length
        ? "No attempts"
        : simulated
          ? "Local check"
          : remote?.length === payments.length &&
              remote.every((e) =>
                payments.some(
                  (p) =>
                    p.providerPaymentId === e.pid &&
                    p.amount === e.amount &&
                    p.status === e.status &&
                    p.currency === e.currency,
                ),
              )
            ? "Matched"
            : "Differences";
    await tx.auditLog.create({
      data: {
        entityId: o.id,
        entityType: "Order",
        userId,
        action: "ADMIN_RECONCILE",
        metadata: { result, mode, problems, attempts: payments.length },
      },
    });
    return { result, problems };
  });
}
