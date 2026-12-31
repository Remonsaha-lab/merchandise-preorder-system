import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomUUID, createHmac } from "node:crypto";
import type { Provider } from "@prisma/client";

test("test gateway contracts with mocked provider HTTP and actual PostgreSQL transactions", async (t) => {
  const credentials = {
    RAZORPAY_KEY_ID: "rzp_test_fixture",
    RAZORPAY_KEY_SECRET: randomUUID(),
    RAZORPAY_WEBHOOK_SECRET: randomUUID(),
    CASHFREE_CLIENT_ID: "mock",
    CASHFREE_CLIENT_SECRET: randomUUID(),
  };
  Object.assign(process.env, credentials, {
    PAYMENT_MODE: "test",
    APP_ORIGIN: "http://127.0.0.1:5173",
    CASHFREE_ENVIRONMENT: "sandbox",
  });
  const { app } = await import("../src/app.js");
  const { db, digest } = await import("../src/core.js");
  const api = request(app);
  const user = await db.user.create({
    data: {
      email: randomUUID() + "@example.invalid",
      fullName: "Checkout Test",
      emailVerifiedAt: new Date(),
    },
  });
  const userId = user.id,
    raw = randomUUID();
  await db.session.create({
    data: {
      userId,
      tokenHash: digest(raw),
      expiresAt: new Date(Date.now() + 60000),
    },
  });
  const headers = {
    Origin: process.env.APP_ORIGIN!,
    "X-Campus": "1",
    Cookie: "campus=" + raw,
  };
  const post = (path: string, body: object) =>
    api
      .post("/api/payments/" + path)
      .set(headers)
      .send(body);
  const makeOrder = () =>
    db.order.create({
      data: {
        campaignId: "00000000-0000-4000-8000-000000000001",
        userId,
        orderNumber: randomUUID(),
        checkoutKey: randomUUID(),
        totalAmount: 150099,
        paymentExpiresAt: new Date(Date.now() + 900000),
        customerPhone: "9876543210",
      },
    });
  const original = global.fetch;
  let created = 0,
    loseResponse = false;
  let results: unknown[] = [];
  const payloads = new Map<string, object>();
  global.fetch = async (url, init) => {
    const path = String(url);
    const razor = path.startsWith("https://api.razorpay.com/v1/orders");
    assert(razor || path.startsWith("https://sandbox.cashfree.com/pg/orders"));
    if (init?.method === "POST") {
      created++;
      const body = JSON.parse(String(init.body));
      assert.equal(
        razor ? body.amount : body.order_amount,
        razor ? 150099 : 1500.99,
      );
      const data = razor
        ? { ...body, id: "order_" + randomUUID() }
        : { ...body, payment_session_id: randomUUID() };
      payloads.set(razor ? body.receipt : body.order_id, data);
      if (loseResponse) throw Error("connection lost");
      return Response.json(data);
    }
    if (path.includes("?receipt="))
      return Response.json({ items: [payloads.get(path.split("=")[1])] });
    if (path.endsWith("/payments"))
      return Response.json(razor ? { items: results } : results);
    return Response.json({
      ...payloads.get(path.split("/").pop()!),
      order_status: "PAID",
    });
  };
  const eventKeys: string[] = [];
  t.after(async () => {
    global.fetch = original;
    await db.$transaction([
      db.webhookEvent.deleteMany({ where: { eventKey: { in: eventKeys } } }),
      db.auditLog.deleteMany({
        where: {
          entityId: {
            in: (await db.order.findMany({ where: { userId } })).map(
              (o) => o.id,
            ),
          },
        },
      }),
      db.receipt.deleteMany({ where: { order: { userId } } }),
      db.collection.deleteMany({ where: { order: { userId } } }),
      db.order.updateMany({
        where: { userId },
        data: { successfulPaymentId: null },
      }),
      db.paymentDiscrepancy.deleteMany({ where: { order: { userId } } }),
      db.payment.deleteMany({ where: { gatewayOrder: { order: { userId } } } }),
      db.gatewayOrder.deleteMany({ where: { order: { userId } } }),
      db.order.deleteMany({ where: { userId } }),
      db.user.delete({ where: { id: userId } }),
    ]);
    await db.$disconnect();
  });
  const start = (orderId: string, provider: Provider) =>
    post("initiate", { orderId, provider, idempotencyKey: randomUUID() });
  await api.get("/api/admin/payments").set(headers).expect(403);
  await post("simulate", {}).expect(404);
  const other = await db.order.findUniqueOrThrow({
    where: { orderNumber: "DEMO-0" },
  });
  await start(other.id, "RAZORPAY").expect(404);
  for (const provider of ["RAZORPAY", "CASHFREE"] as const) {
    const rz = provider === "RAZORPAY";
    const row = await makeOrder();
    const orderId = row.id;
    const get = () => db.order.findUniqueOrThrow({ where: { id: orderId } });
    const before = created;
    results = [];
    const calls = await Promise.all([
      start(orderId, provider),
      start(orderId, provider),
    ]);
    const success = calls.find((c) => c.status === 200);
    assert(success);
    assert.equal(created, before + 1);
    const remote = success.body.remote;
    const pid = "pay_" + randomUUID();
    const payment = (id: string, status: string, amount = 150099) =>
      rz
        ? {
            order_id: remote,
            id,
            amount,
            currency: "INR",
            method: "upi",
            status: status === "SUCCESS" ? "captured" : status.toLowerCase(),
          }
        : {
            order_id: remote,
            cf_payment_id: id,
            payment_amount: amount / 100,
            payment_currency: "INR",
            payment_status: status,
            payment_group: "upi",
          };
    function hook(
      id: string,
      status: string,
      eventId: string = randomUUID(),
      amount = 150099,
      bad = false,
    ) {
      const p = payment(id, status, amount);
      const body = JSON.stringify(
        rz
          ? {
              event: "payment." + p.status,
              payload: { payment: { entity: p } },
            }
          : {
              type: "PAYMENT_" + status + "_WEBHOOK",
              data: { order: { order_id: remote }, payment: p },
            },
        null,
        2,
      );
      const ts = String(Date.now());
      const sig = rz
        ? createHmac("sha256", credentials.RAZORPAY_WEBHOOK_SECRET)
            .update(body)
            .digest("hex")
        : createHmac("sha256", credentials.CASHFREE_CLIENT_SECRET)
            .update(ts + body)
            .digest("base64");
      eventKeys.push("test:" + digest(eventId));
      return api
        .post("/api/webhooks/" + provider.toLowerCase())
        .set("Content-Type", "application/json")
        .set("x-webhook-timestamp", ts)
        .set(rz ? "x-razorpay-event-id" : "x-idempotency-key", eventId)
        .set(
          rz ? "x-razorpay-signature" : "x-webhook-signature",
          bad ? "bad" : sig,
        )
        .send(body);
    }
    await hook(pid, "SUCCESS", randomUUID(), 150099, true).expect(401);
    assert.equal((await get()).paymentStatus, "PENDING");
    await start(orderId, rz ? "CASHFREE" : "RAZORPAY").expect(409);
    const failed = randomUUID();
    await hook(failed, "FAILED").expect(200);
    assert.equal((await get()).paymentStatus, "FAILED");
    await start(orderId, provider).expect(200);
    assert.equal(created, before + 1);
    const key = randomUUID();
    const callback = {
      orderId,
      razorpay_order_id: remote,
      razorpay_payment_id: pid,
      razorpay_signature: createHmac("sha256", credentials.RAZORPAY_KEY_SECRET)
        .update(remote + "|" + pid)
        .digest("hex"),
    };
    if (rz)
      await post("razorpay/verify", {
        ...callback,
        razorpay_signature: "bad",
      }).expect(401);
    results = [payment(pid, "SUCCESS")];
    await db.gatewayOrder.updateMany({
      where: { orderId },
      data: { lastCheckedAt: null },
    });
    await Promise.all([
      hook(pid, "SUCCESS", key).expect(200),
      post(rz ? "razorpay/verify" : "cashfree/verify", callback).expect(200),
    ]);
    await hook(pid, "SUCCESS", key).expect(200);
    await hook(failed, "FAILED").expect(200);
    const paid = await get();
    assert.equal(paid.paymentStatus, "PAID");
    assert.equal(await db.receipt.count({ where: { orderId } }), 1);
    assert.equal(await db.collection.count({ where: { orderId } }), 1);
    assert.equal(
      await db.auditLog.count({
        where: { entityId: orderId, action: "PAYMENT_ACCEPTED" },
      }),
      1,
    );
    await start(orderId, provider).expect(409);
    await hook(randomUUID(), "SUCCESS").expect(200);
    assert.equal((await get()).successfulPaymentId, paid.successfulPaymentId);
    assert.equal(
      await db.paymentDiscrepancy.count({
        where: { orderId, type: "EXTRA_CHARGE" },
      }),
      1,
    );
    await hook(randomUUID(), "SUCCESS", randomUUID(), 1).expect(200);
    assert.equal(
      await db.paymentDiscrepancy.count({
        where: { orderId, type: "AMOUNT_OR_CURRENCY" },
      }),
      1,
    );
  }
  const last = await makeOrder();
  results = [];
  loseResponse = true;
  await start(last.id, "RAZORPAY").expect(502);
  await start(last.id, "RAZORPAY").expect(409);
  const { sync, record } = await import("../src/payments/ledger.js");
  const g = await db.gatewayOrder.findFirstOrThrow({
    where: { orderId: last.id },
  });
  await sync(g, true);
  const recovered = await db.gatewayOrder.findUniqueOrThrow({
    where: { id: g.id },
  });
  assert.equal(recovered.creationStatus, "READY");
  await db.order.update({
    where: { id: last.id },
    data: { paymentExpiresAt: new Date(0) },
  });
  await record("RAZORPAY", {
    pid: randomUUID(),
    remote: recovered.gatewayOrderId!,
    amount: 150099,
    currency: "INR",
    status: "SUCCESS",
    code: null,
    method: "UPI",
  });
  assert.equal(
    await db.paymentDiscrepancy.count({
      where: { orderId: last.id, type: "LATE_PAYMENT" },
    }),
    1,
  );
});
