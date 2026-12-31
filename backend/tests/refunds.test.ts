import "dotenv/config";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import request from "supertest";

for (const provider of ["RAZORPAY", "CASHFREE"] as const)
  test(
    provider + " refund approval, signed events, recovery and QR exclusion",
    async (t) => {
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
      const { details, pickupToken } = await import("../src/fulfilment.js");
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
          db.user.deleteMany({
            where: { id: { in: [a.id, b.id, customer.id] } },
          }),
        ]);
        await db.$disconnect();
      });
      const path = "/api/orders/" + orderId + "/receipt";
      const post = (action: string, body: object, actor = customer) =>
        api
          .post("/api/" + action)
          .set(actor.headers)
          .send(body);

      const rz = provider === "RAZORPAY",
        pid = randomUUID(),
        remote = randomUUID();
      const { record } = await import("../src/payments/ledger.js");
      const { signature } = await import("../src/payments/providers.js");
      await db.gatewayOrder.create({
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
      await record(provider, event);
      const read = () =>
        db.order.findUniqueOrThrow({
          where: { id: orderId },
          include: details,
        });
      const token = pickupToken(await read())!;
      const scan = () => post("collection/verify", { token }, a);
      const collect = () =>
        post("collection/confirm", { token, orderId, counter: "01" }, a);
      const route = "orders/" + orderId + "/refunds";
      const form = () => ({
        reason: "Away for the holidays",
        idempotencyKey: randomUUID(),
      });
      const decide = (id: string, actor = b, decision = "approve") =>
        post(
          "admin/refunds/" + id + "/decision",
          { decision, note: "Checked order" },
          actor,
        );
      const check = (id: string) =>
        post("admin/refunds/" + id + "/check", {}, b);
      await scan().expect(200);
      await post(route, form(), a).expect(404);
      await api.get("/api/admin/refunds").set(a.headers).expect(403);
      const first = form();
      const r = (await post(route, first).expect(200)).body;
      assert.equal((await post(route, first)).body.id, r.id);
      await post(route, form()).expect(409);
      await decide(r.id, customer).expect(403);
      await scan().expect(409);
      await collect().expect(409);
      await decide(r.id, b, "reject").expect(200);
      await scan().expect(200);
      const next = form();
      const id = (await post(route, next).expect(200)).body.id;
      const rid = randomUUID();
      const response = (status: string) =>
        rz
          ? {
              payment_id: pid,
              receipt: id,
              id: rid,
              amount: 140000,
              currency: "INR",
              status,
            }
          : {
              order_id: remote,
              cf_payment_id: pid,
              refund_id: id,
              cf_refund_id: rid,
              refund_amount: 1400,
              refund_currency: "INR",
              refund_status: status,
            };
      const calls: { url: string; init: RequestInit }[] = [];
      t.mock.method(
        globalThis,
        "fetch",
        async (url: string, init: RequestInit) => {
          calls.push({ url, init });
          if (init.method === "POST" && !rz)
            throw Error("timeout after submission");
          return Response.json(response(rz ? "pending" : "PENDING"));
        },
      );
      const decisions = await Promise.all([decide(id), decide(id)]);
      assert.deepEqual(decisions.map((d) => d.status).sort(), [
        rz ? 200 : 202,
        409,
      ]);
      assert.equal(calls.length, 1);
      const { url, init } = calls[0];
      assert.equal(
        url,
        rz
          ? "https://api.razorpay.com/v1/payments/" + pid + "/refund"
          : "https://sandbox.cashfree.com/pg/orders/" + remote + "/refunds",
      );
      assert.equal(
        new Headers(init.headers).get(
          rz ? "X-Refund-Idempotency" : "x-idempotency-key",
        ),
        next.idempotencyKey,
      );
      const body = JSON.parse(String(init.body));
      assert.equal(rz ? body.amount : body.refund_amount, rz ? 140000 : 1400);
      assert.equal(rz ? body.receipt : body.refund_id, id);
      await scan().expect(409);
      await check(id).expect(200);
      assert.equal(calls[1].init.method, "GET");
      assert.ok(calls[1].url.endsWith("/refunds/" + (rz ? rid : id)));
      const hook = (
        status: string,
        valid = true,
        entity = response(status),
      ) => {
        const stamp = String(Date.now());
        const bytes = Buffer.from(
          JSON.stringify(
            rz
              ? { event: "refund." + status, payload: { refund: { entity } } }
              : { type: "REFUND_STATUS_WEBHOOK", data: { refund: entity } },
          ),
        );
        return api
          .post("/api/webhooks/" + provider.toLowerCase())
          .set("Content-Type", "application/json")
          .set("x-webhook-timestamp", stamp)
          .set(
            rz ? "x-razorpay-signature" : "x-webhook-signature",
            valid ? signature(provider, bytes, stamp) : "bad",
          )
          .send(bytes.toString());
      };
      const terminal = rz ? "processed" : "CANCELLED";
      await hook(terminal, false).expect(401);
      assert.equal((await read()).paymentStatus, "REFUND_PENDING");
      await hook(terminal).expect(200);
      await hook(terminal).expect(200);
      await record(provider, event);
      if (rz) {
        await hook("failed").expect(200);
        assert.equal((await read()).paymentReviewRequired, false);
        await hook("processed", true, {
          ...response("processed"),
          amount: 1,
        } as ReturnType<typeof response>).expect(200);
        assert.equal((await read()).paymentReviewRequired, true);
        assert.equal(
          await db.paymentDiscrepancy.count({
            where: { orderId, type: "REFUND_MISMATCH" },
          }),
          1,
        );
        assert.equal((await read()).collection?.status, "REVOKED");
        assert.equal((await read()).paymentStatus, "REFUNDED");
        await scan().expect(409);
        await post(route, form()).expect(409);
        assert.equal(
          (await api.get(path).set(customer.headers).expect(200)).body.token ??
            null,
          null,
        );
      } else {
        await scan().expect(200);
        const results = await Promise.all([collect(), post(route, form())]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
        await post(route, form()).expect(409);
        await collect().expect(409);
      }
    },
  );
