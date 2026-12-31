import "dotenv/config";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import request from "supertest";

for (const provider of ["RAZORPAY", "CASHFREE"] as const)
  test(provider + " admin reconciliation and net sales", async (t) => {
    Object.assign(process.env, {
      PAYMENT_MODE: "test",
      RAZORPAY_KEY_SECRET: randomUUID(),
      RAZORPAY_WEBHOOK_SECRET: randomUUID(),
      CASHFREE_CLIENT_ID: randomUUID(),
      CASHFREE_CLIENT_SECRET: randomUUID(),
      APP_ORIGIN: "http://127.0.0.1:5173",
      SMTP_URL: "",
      RAZORPAY_KEY_ID: "rzp_test_fixture",
      CASHFREE_ENVIRONMENT: "sandbox",
    });
    const { app } = await import("../src/app.js");
    const { db, digest } = await import("../src/core.js");
    const api = request(app);
    async function account(role: "CUSTOMER" | "VOLUNTEER" | "ADMIN") {
      const raw = randomUUID();
      const u = await db.user.create({
        data: {
          email: randomUUID() + "@example.org",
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
      where: {
        product: { campaignId: "00000000-0000-4000-8000-000000000001" },
      },
      include: { product: true },
    });
    const campaign = await db.campaign.create({
      data: {
        name: "Reports " + randomUUID(),
        opensAt: new Date(),
        closesAt: new Date(Date.now() + 86400000),
      },
    });
    const order = await db.order.create({
      data: {
        orderNumber: randomUUID(),
        checkoutKey: randomUUID(),
        userId: customer.id,
        campaignId: campaign.id,
        createdAt: new Date("2026-01-01T18:30:00Z"),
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
        db.paymentDiscrepancy.deleteMany({ where: { orderId } }),
        db.refund.deleteMany({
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
        db.campaign.delete({ where: { id: campaign.id } }),
        db.user.deleteMany({
          where: { id: { in: [a.id, b.id, customer.id] } },
        }),
      ]);
      await db.$disconnect();
    });
    const post = (action: string, body: object, actor = customer) =>
      api
        .post("/api/" + action)
        .set(actor.headers)
        .send(body);

    const rz = provider === "RAZORPAY",
      pid = randomUUID(),
      remote = randomUUID();
    const { record } = await import("../src/payments/ledger.js");
    const gateway = await db.gatewayOrder.create({
      data: {
        orderId,
        amount: 140000,
        provider,
        environment: "test",
        gatewayOrderId: remote,
        idempotencyKey: randomUUID(),
      },
    });
    const event = {
      pid,
      remote,
      amount: 140000,
      currency: "INR",
      status: "SUCCESS" as const,
      method: "UPI" as const,
      code: null,
    };

    const base = "admin/reports/" + gateway.id;
    const reconcile = () => post(base + "/reconcile", {}, b);
    const report = (suffix = "", actor = b) =>
      api
        .get("/api/admin/reports?campaign=" + campaign.id + suffix)
        .set(actor.headers);
    await report("", customer).expect(403);
    await report("", a).expect(403);
    await post(base + "/reconcile", {}, a).expect(403);
    await report("&from=2026-02-01&to=2026-01-01").expect(400);
    assert.equal((await report("&to=2026-01-01")).body.rows.length, 0);
    assert.equal(
      (await report("&provider=" + (rz ? "CASHFREE" : "RAZORPAY"))).body.rows
        .length,
      0,
    );
    const capture = rz
      ? {
          id: pid,
          order_id: remote,
          amount: 140000,
          currency: "INR",
          status: "captured",
          method: "upi",
        }
      : {
          cf_payment_id: pid,
          order_id: remote,
          payment_amount: 1400,
          payment_currency: "INR",
          payment_status: "SUCCESS",
          payment_group: "upi",
        };
    let visible = true;
    t.mock.method(
      globalThis,
      "fetch",
      async (url: string, opts: RequestInit) => {
        assert.equal(opts.method, "GET");
        const rows = visible ? [capture] : [];
        return Response.json(
          rz
            ? { items: rows }
            : url.endsWith("/payments")
              ? rows
              : {
                  order_id: remote,
                  order_status: "PAID",
                  order_currency: "INR",
                  order_amount: 1400,
                },
        );
      },
    );
    assert.equal((await reconcile().expect(200)).body.result, "Matched");
    await reconcile().expect(200);
    const paid = (await report("&from=2026-01-02&to=2026-01-02").expect(200))
      .body;
    assert.equal(paid.totals.gross, 140000);
    assert.equal(paid.methods.UPI.paid, 1);
    assert.equal(paid.daily["2026-01-02"].units, 2);
    assert.equal(paid.products[0].net, 140000);
    assert.equal(paid.rows[0].history.length, 2);
    assert.ok(!JSON.stringify(paid).includes("checkoutSession"));
    visible = false;
    assert.equal((await reconcile()).body.result, "Review required");
    assert.equal((await report()).body.totals.held, 2);
    visible = true;
    assert.equal((await reconcile()).body.result, "Matched");
    assert.equal((await report()).body.totals.held, 0);
    await post(
      base + "/note",
      { note: "Checked provider dashboard" },
      b,
    ).expect(200);
    assert.equal(
      (await report()).body.rows[0].history[0].metadata.note,
      "Checked provider dashboard",
    );
    const pay = await db.payment.findFirstOrThrow({
      where: { gatewayOrderId: gateway.id },
    });
    const refund = await db.refund.create({
      data: {
        amount: 140000,
        paymentId: pay.id,
        status: "PROCESSING",
        reason: "Test refund",
        idempotencyKey: randomUUID(),
        approvedById: b.id,
      },
    });
    assert.equal((await report()).body.totals.net, 140000);
    await db.refund.update({
      where: { id: refund.id },
      data: { status: "SUCCESS", processedAt: new Date() },
    });
    if (rz) {
      capture.status = "refunded";
      assert.equal((await reconcile()).body.result, "Matched");
      assert.equal(await db.collection.count({ where: { orderId } }), 1);
      assert.equal((await report()).body.totals.net, 0);
    }
    await record(provider, { ...event, pid: randomUUID(), status: "FAILED" });
    await record(provider, { ...event, pid: randomUUID() });
    const final = (await report()).body;
    assert.equal(final.totals.failed, 1);
    assert.equal(final.totals.extra, 140000);
    assert.equal(final.totals.net, 0);
    assert.equal(final.totals.refunds, 140000);
    assert.equal(final.products[0].units, 0);
    assert.equal(final.totals.review, 1);
    await reconcile();
    assert.equal((await report()).body.totals.review, 1);
  });
