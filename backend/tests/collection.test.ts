import "dotenv/config";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import request from "supertest";

test("owner receipt, staff permissions and concurrent single-use collection", async (t) => {
  Object.assign(process.env, {
    PAYMENT_MODE: "simulate",
    APP_ORIGIN: "http://127.0.0.1:5173",
    SMTP_URL: "",
    RAZORPAY_KEY_ID: "",
    CASHFREE_ENVIRONMENT: "sandbox",
  });
  const { app } = await import("../src/app.js");
  const { db, digest } = await import("../src/core.js");
  const { details, pickupToken } = await import("../src/fulfilment.js");
  const api = request(app);
  async function account(role: "CUSTOMER" | "VOLUNTEER" | "ADMIN") {
    const raw = randomUUID();
    const u = await db.user.create({
      data: {
        email: randomUUID() + "@example.invalid",
        role,
        fullName: "Practice",
        emailVerifiedAt: new Date(),
        sessions: {
          create: {
            tokenHash: digest(raw),
            expiresAt: new Date(Date.now() + 120000),
          },
        },
      },
    });
    return {
      id: u.id,
      headers: {
        Cookie: "campus=" + raw,
        Origin: process.env.APP_ORIGIN!,
        "X-Campus": "1",
      },
    };
  }
  const customer = await account("CUSTOMER"),
    a = await account("VOLUNTEER"),
    b = await account("ADMIN");
  const variant = await db.variant.findFirstOrThrow({
    where: { product: { campaignId: "00000000-0000-4000-8000-000000000001" } },
    include: { product: true },
  });
  const order = await db.order.create({
    data: {
      orderNumber: randomUUID(),
      checkoutKey: randomUUID(),
      userId: customer.id,
      campaignId: variant.product.campaignId,
      totalAmount: 140000,
      customerName: "Practice",
      paymentExpiresAt: new Date(Date.now() + 60000),
      items: {
        create: {
          variantId: variant.id,
          productName: variant.product.name,
          size: variant.size,
          color: variant.color,
          unitPrice: 70000,
          quantity: 2,
        },
      },
    },
  });
  const orderId = order.id;
  t.after(async () => {
    await db.$transaction([
      db.auditLog.deleteMany({ where: { entityId: orderId } }),
      db.webhookEvent.deleteMany({
        where: { payment: { gatewayOrder: { orderId } } },
      }),
      db.receipt.deleteMany({ where: { orderId } }),
      db.collection.deleteMany({ where: { orderId } }),
      db.order.update({
        where: { id: orderId },
        data: { successfulPaymentId: null },
      }),
      db.payment.deleteMany({ where: { gatewayOrder: { orderId } } }),
      db.gatewayOrder.deleteMany({ where: { orderId } }),
      db.orderItem.deleteMany({ where: { orderId } }),
      db.order.delete({ where: { id: orderId } }),
      db.user.deleteMany({ where: { id: { in: [a.id, b.id, customer.id] } } }),
    ]);
    await db.$disconnect();
  });
  const path = "/api/orders/" + orderId + "/receipt";
  const post = (action: string, body: object, actor = customer) =>
    api
      .post("/api/" + action)
      .set(actor.headers)
      .send(body);
  await api.get(path).set(customer.headers).expect(404);
  await post("payments/initiate", {
    provider: "CASHFREE",
    orderId,
    idempotencyKey: randomUUID(),
  }).expect(200);
  await post("payments/simulate", {
    orderId,
    outcome: "SUCCESS",
    method: "UPI",
  }).expect(200);
  await api.get(path).set(a.headers).expect(404);
  const first = await api.get(path).set(customer.headers).expect(200);
  assert.match(first.body.qr, /^data:image\/png/);
  await api
    .get(path + ".pdf")
    .set(customer.headers)
    .expect("Content-Type", /pdf/)
    .expect(200);
  const o = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: details,
  });
  const token = pickupToken(o)!;
  assert.equal(digest(token), o.collection?.tokenHash);
  const probe = (actor = a) => post("collection/verify", { token }, actor);
  await probe(customer).expect(403);
  await post("collection/verify", { token: "CS1-" + "x".repeat(43) }, a).expect(
    404,
  );
  await probe().expect(200);
  await probe(b).expect(200);
  await post(
    "collection/confirm",
    { orderId: randomUUID(), token, counter: "03" },
    a,
  ).expect(404);
  await db.collection.update({
    where: { orderId },
    data: { status: "REVOKED", revokedAt: new Date() },
  });
  await probe().expect(409);
  await db.collection.update({
    where: { orderId },
    data: { status: "READY", revokedAt: null },
  });
  const confirm = (counter: string, actor = a) =>
    post("collection/confirm", { orderId, token, counter }, actor);
  await db.order.update({
    where: { id: orderId },
    data: { paymentReviewRequired: true },
  });
  await confirm("01").expect(409);
  await db.order.update({
    where: { id: orderId },
    data: { paymentReviewRequired: false, paymentStatus: "REFUND_PENDING" },
  });
  await confirm("01").expect(409);
  await db.order.update({
    where: { id: orderId },
    data: { paymentStatus: "PAID" },
  });
  const results = await Promise.all([confirm("01"), confirm("02", b)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const winner = results[0].status === 200 ? a : b;
  const done = await db.collection.findUniqueOrThrow({ where: { orderId } });
  assert.equal(done.collectedById, winner.id);
  assert.equal(done.counterNumber, winner === a ? "01" : "02");
  assert.equal(
    await db.auditLog.count({
      where: { action: "ORDER_COLLECTED", entityId: orderId },
    }),
    1,
  );
  await probe().expect(409);
  const after = await api.get(path).set(customer.headers).expect(200);
  assert.equal(after.body.qr, null);
  assert.equal(after.body.receiptNumber, first.body.receiptNumber);
  await api
    .get(path + ".pdf")
    .set(customer.headers)
    .expect(200);
});
