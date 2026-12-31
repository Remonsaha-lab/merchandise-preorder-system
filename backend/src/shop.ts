import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db, identity, digest, check } from "./core.js";

type Tx = Prisma.TransactionClient;
export const shop = Router();
const uuid = z.string().uuid();
const version = z.number().int().positive();
const line = z.object({
  variantId: uuid,
  quantity: z.number().int().min(1).max(999),
});
const nowOpen = () => ({
  status: "OPEN" as const,
  opensAt: { lte: new Date() },
  closesAt: { gt: new Date() },
});
async function current(tx: Tx, userId: string) {
  const campaign = await tx.campaign.findFirst({
    where: nowOpen(),
    orderBy: { closesAt: "asc" },
  });
  check(campaign, "Pre-orders are closed.");
  const pair = { userId, campaignId: campaign.id };
  await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
  return tx.cart.upsert({
    where: { userId_campaignId: pair },
    create: pair,
    update: { updatedAt: new Date() },
  });
}
async function summary(tx: Tx, id: string) {
  const cart = await tx.cart.findUniqueOrThrow({
    where: { id },
    include: {
      items: {
        orderBy: { variantId: "asc" },
        include: { variant: { include: { product: true } } },
      },
    },
  });
  const items = cart.items.map(({ variantId, quantity, variant: v }) => ({
    variantId,
    quantity,
    unitPrice: v.priceOverride ?? v.product.basePrice,
    productName: v.product.name,
    size: v.size,
    color: v.color,
    available:
      v.isActive &&
      v.product.isActive &&
      v.product.campaignId === cart.campaignId,
  }));
  const totalAmount = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  return {
    cartId: id,
    campaignId: cart.campaignId,
    cartVersion: cart.version,
    items,
    totalAmount,
    quote: digest(JSON.stringify(items)),
    canCheckout:
      items.length > 0 &&
      items.every((i) => i.available) &&
      totalAmount <= 2147483647,
  };
}
shop.get(["/cart", "/checkout/preview"], async (req, res) => {
  const data = await db.$transaction(async (tx) =>
    summary(tx, (await current(tx, res.locals.uid)).id),
  );
  if (req.path === "/checkout/preview")
    check(data.canCheckout, "Review your bag before checkout.");
  res.json(data);
});
shop.route("/cart/items").post(mutate);
shop.route("/cart/items/:id").patch(mutate).delete(mutate);
shop.delete("/cart", mutate);
shop.post("/cart/merge", mutate);
async function mutate(
  req: import("express").Request,
  res: import("express").Response,
) {
  const merge = req.path === "/cart/merge";
  const result = await db.$transaction(async (tx) => {
    const cart = await current(tx, res.locals.uid);
    const cartId = cart.id;
    const key = merge ? uuid.parse(req.body.mergeKey) : null;
    if (key && cart.mergeKeys.includes(key)) return summary(tx, cartId);
    check(
      cart.version === version.parse(req.body.cartVersion) &&
        cart.id === uuid.parse(req.body.cartId),
      "Your bag changed. Refresh and try again.",
    );
    const old = req.params.id ? uuid.parse(req.params.id) : null;
    let skipped = 0;
    if (req.method === "DELETE") {
      await tx.cartItem.deleteMany({
        where: { cartId, variantId: old ?? undefined },
      });
    } else {
      const input = merge
        ? z.array(line).min(1).max(100).parse(req.body.items)
        : [line.parse(req.body)];
      if (old) {
        const removed = await tx.cartItem.deleteMany({
          where: { cartId, variantId: old },
        });
        check(removed.count, "This item is no longer in your bag.");
      }
      for (const { variantId, quantity } of input) {
        const variant = await tx.variant.findFirst({
          where: {
            id: variantId,
            isActive: true,
            product: { campaignId: cart.campaignId, isActive: true },
          },
        });
        if (!variant && merge) {
          skipped++;
          continue;
        }
        check(variant, "Selection is unavailable.");
        const saved = await tx.cartItem.upsert({
          where: { cartId_variantId: { cartId, variantId } },
          create: { cartId, variantId, quantity },
          update: { quantity: { increment: quantity } },
        });
        check(saved.quantity <= 999, "Maximum quantity is 999 per size.", 400);
      }
    }
    await tx.cart.update({
      where: { id: cartId },
      data: {
        version: { increment: 1 },
        mergeKeys: key ? { push: key } : undefined,
      },
    });
    return { ...(await summary(tx, cartId)), skipped };
  });
  res.json(result);
}
const checkout = z
  .object({
    cartId: uuid,
    cartVersion: version,
    checkoutKey: uuid,
    expectedTotal: version,
    quote: z.string().length(64),
    customer: identity
      .extend({
        collegeName: z.string().trim().max(150).optional(),
        registrationId: z.string().trim().max(80).optional(),
      })
      .strict(),
    termsAccepted: z.literal(true),
  })
  .strict();
const orderFields = {
  id: true,
  orderNumber: true,
  paymentReviewRequired: true,
  gatewayOrders: { select: { provider: true, environment: true } },
  totalAmount: true,
  createdAt: true,
  paymentExpiresAt: true,
  paymentStatus: true,
  orderStatus: true,
  customerName: true,
  customerPhone: true,
  customerEmail: true,
  registrationId: true,
  collegeName: true,
  items: {
    select: {
      productName: true,
      quantity: true,
      unitPrice: true,
      size: true,
      color: true,
    },
  },
} as const;
shop.post("/orders", async (req, res) => {
  const data = checkout.parse(req.body),
    userId: string = res.locals.uid;
  const { checkoutKey, cartId, cartVersion, customer } = data;
  const requestHash = digest(JSON.stringify(data));
  const result = await db.$transaction(async (tx) => {
    // Serialize checkout with all updates to this customer's cart.
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM carts WHERE id=${cartId}::uuid AND "userId"=${userId}::uuid FOR UPDATE`;
    check(locked.length, "Bag not found.", 404);
    const prior = await tx.order.findUnique({ where: { checkoutKey } });
    if (prior) {
      check(
        prior.userId === userId && prior.requestHash === requestHash,
        "Checkout key already used.",
      );
      return { id: prior.id, replayed: true };
    }
    const profile = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    check(
      profile.emailVerifiedAt && profile.isActive,
      "Verify your account before checkout.",
      403,
    );
    const bag = await summary(tx, cartId);
    check(
      bag.cartVersion === cartVersion && bag.canCheckout,
      "Your bag changed. Review it again.",
    );
    check(
      data.expectedTotal === bag.totalAmount && bag.quote === data.quote,
      "Prices or selections changed. Review the updated total.",
    );
    const campaign = await tx.campaign.findFirst({
      where: { id: bag.campaignId, ...nowOpen() },
    });
    check(campaign, "Pre-orders are closed.");
    const now = new Date();
    const [{ num }] = await tx.$queryRaw<
      { num: bigint }[]
    >`SELECT nextval('merch_order_number') AS num`;
    const order = await tx.order.create({
      data: {
        userId,
        checkoutKey,
        requestHash,
        campaignId: campaign.id,
        sourceCartId: cartId,
        sourceCartVersion: cartVersion,
        orderNumber:
          "MERCH-" + now.getUTCFullYear() + "-" + String(num).padStart(6, "0"),
        totalAmount: bag.totalAmount,
        customerName: customer.fullName,
        customerEmail: profile.email,
        customerPhone: customer.phone,
        collegeName: customer.collegeName,
        registrationId: customer.registrationId,
        termsAcceptedAt: now,
        paymentExpiresAt: new Date(now.getTime() + 900000),
        items: { create: bag.items.map(({ available, ...item }) => item) },
      },
    });
    await tx.cartItem.deleteMany({ where: { cartId } });
    await tx.cart.update({
      where: { id: cartId },
      data: { version: { increment: 1 } },
    });
    await tx.auditLog.create({
      data: {
        userId,
        entityId: order.id,
        entityType: "Order",
        action: "ORDER_CREATED",
      },
    });
    return { id: order.id, replayed: false };
  });
  res.status(result.replayed ? 200 : 201).json(
    await db.order.findUniqueOrThrow({
      where: { id: result.id },
      select: orderFields,
    }),
  );
});
shop.use("/orders", async (_req, res, next) => {
  await db.order.updateMany({
    where: {
      userId: res.locals.uid,
      orderStatus: "OPEN",
      paymentStatus: "PENDING",
      paymentExpiresAt: { lte: new Date() },
      gatewayOrders: { none: {} },
    },
    data: { paymentStatus: "EXPIRED", orderStatus: "CANCELLED" },
  });
  next();
});
shop.get("/orders", async (_req, res) => {
  res.json(
    await db.order.findMany({
      where: { userId: res.locals.uid },
      select: orderFields,
      orderBy: { createdAt: "desc" },
    }),
  );
});
shop.get("/orders/:id", async (req, res) => {
  const order = await db.order.findFirst({
    where: { id: uuid.parse(req.params.id), userId: res.locals.uid },
    select: orderFields,
  });
  check(order, "Order not found.", 404);
  res.json(order);
});
shop.post("/orders/:id/cancel", async (req, res) => {
  const id = uuid.parse(req.params.id),
    userId = res.locals.uid;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id=${id}::uuid AND "userId"=${userId}::uuid FOR UPDATE`;
    const changed = await tx.order.updateMany({
      where: {
        id,
        userId,
        orderStatus: "OPEN",
        paymentStatus: { in: ["PENDING", "FAILED"] },
        gatewayOrders: { none: {} },
      },
      data: { orderStatus: "CANCELLED" },
    });
    check(changed.count, "Cannot cancel this order.");
    await tx.auditLog.create({
      data: {
        userId,
        entityId: id,
        entityType: "Order",
        action: "ORDER_CANCELLED",
      },
    });
  });
  res.json({ ok: true });
});
