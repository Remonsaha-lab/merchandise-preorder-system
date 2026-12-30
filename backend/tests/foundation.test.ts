import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
const db = new PrismaClient();
after(() => db.$disconnect());
test("demo catalogue and transaction scenarios exist", async () => {
  const campaign = await db.campaign.findUniqueOrThrow({
    where: { id: "00000000-0000-4000-8000-000000000001" },
    include: { products: true, orders: true },
  });
  assert.equal(campaign.products.length, 6);
  assert.equal(
    campaign.orders.filter((o) => o.orderNumber.startsWith("DEMO-")).length,
    13,
  );
});
test("duplicate checkout rolls back the whole transaction", async () => {
  const { userId, campaignId, checkoutKey } = await db.order.findUniqueOrThrow({
    where: { orderNumber: "DEMO-1" },
  });
  const orderNumber = randomUUID();
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.order.create({
        data: {
          userId,
          campaignId,
          orderNumber,
          checkoutKey: randomUUID(),
          totalAmount: 1,
        },
      });
      await tx.order.create({
        data: {
          userId,
          campaignId,
          orderNumber: randomUUID(),
          checkoutKey,
          totalAmount: 1,
        },
      });
    }),
    { code: "P2002" },
  );
  assert.equal(await db.order.count({ where: { orderNumber } }), 0);
});
test("reject zero quantity and duplicate pickup entitlement", async () => {
  const order = await db.order.findUniqueOrThrow({
    where: { orderNumber: "DEMO-0" },
    include: { items: true },
  });
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.orderItem.update({
        where: { id: order.items[0].id },
        data: { quantity: 0 },
      });
      throw Error("missing check");
    }),
    /23514|check constraint/i,
  );
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.collection.create({
        data: { orderId: order.id, tokenHash: randomUUID() },
      });
      throw Error("missing unique constraint");
    }),
    { code: "P2002" },
  );
});
