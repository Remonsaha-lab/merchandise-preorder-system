import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readdir, readFile, unlink } from "node:fs/promises";
import "dotenv/config";

test("verified shopper, cart merge, concurrency, ownership, reset and logout", async (t) => {
  process.env.SMTP_URL = "";
  process.env.CAMPUS_SCRIPT_URL = "";
  process.env.CAMPUS_SECRET = "";
  process.env.APP_ORIGIN = "http://127.0.0.1:5173";
  const { app } = await import("../src/app.js");
  const { db } = await import("../src/core.js");
  const agent = request.agent(app);
  const headers = { Origin: process.env.APP_ORIGIN, "X-Campus": "1" };
  const post = (url: string, body: object) =>
    agent
      .post("/api/" + url)
      .set(headers)
      .send(body);
  const get = (url: string) => agent.get("/api/" + url);
  const email = randomUUID() + "@example.invalid",
    password = randomUUID();
  const customer = { fullName: "Test shopper", phone: "9876543210" };
  const files: string[] = [];
  async function mail(purpose: string) {
    for (const f of await readdir(".mail")) {
      if (files.includes(".mail/" + f) || !f.includes(purpose)) continue;
      const message = await readFile(".mail/" + f, "utf8");
      if (message.startsWith(email)) {
        files.push(".mail/" + f);
        if (purpose === "VERIFY") return message.split("\n")[3].trim();
        return message.split("#")[1].split("\n")[0];
      }
    }
    throw Error("Missing mail fixture");
  }
  t.after(async () => {
    for (const f of files) await unlink(f);
    const user = await db.user.findUnique({ where: { email } });
    if (user) {
      const userId = user.id;
      await db.$transaction([
        db.auditLog.deleteMany({ where: { userId } }),
        db.orderItem.deleteMany({ where: { order: { userId } } }),
        db.order.deleteMany({ where: { userId } }),
        db.cart.deleteMany({ where: { userId } }),
        db.user.delete({ where: { id: userId } }),
      ]);
    }
    await db.$disconnect();
  });
  await get("orders").expect(401);
  await agent.post("/api/auth/register").send({}).expect(403);
  await post("auth/register", {
    email,
    password,
    ...customer,
    role: "ADMIN",
  }).expect(400);
  const signUp = () =>
    post("auth/register", { email, password, ...customer }).expect(200);
  const { challenge, retryAfter } = (await signUp()).body;
  assert.equal(retryAfter, 60);
  const waitOver = () =>
    db.authToken.updateMany({
      where: { user: { email }, purpose: "VERIFY" },
      data: { resendAt: new Date(0) },
    });
  const retry = () => post("auth/resend-verification", { challenge });
  const early = await retry().expect(429);
  assert.ok(Number(early.headers["retry-after"]) > 0);
  await post("auth/register", { email, password, ...customer }).expect(429);
  await post("auth/login", { email, password }).expect(403);
  const original = await mail("VERIFY");
  assert.match(original, /^\d{6}$/);
  const attempt = (code: string) =>
    post("auth/verify-email", { challenge, code });
  const resend = () =>
    post("auth/resend-verification", { challenge }).expect(200);
  const wrong = original === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i++) await attempt(wrong).expect(400);
  await attempt(original).expect(400);
  await waitOver();
  const competing = await Promise.all([retry(), retry()]);
  assert.deepEqual(competing.map((r) => r.status).sort(), [200, 429]);
  await retry().expect(429);
  const expired = await mail("VERIFY");
  await db.authToken.updateMany({
    where: { user: { email }, purpose: "VERIFY" },
    data: { expiresAt: new Date(0) },
  });
  await attempt(expired).expect(400);
  await waitOver();
  await resend();
  const fresh = await mail("VERIFY");
  if (fresh !== expired) await attempt(expired).expect(400);
  const outcomes = await Promise.all([attempt(fresh), attempt(fresh)]);
  assert.deepEqual(outcomes.map((r) => r.status).sort(), [200, 400]);
  await attempt(fresh).expect(400);
  await post("auth/resend-verification", { challenge }).expect(400);
  await post("auth/login", { email, password }).expect(200);
  const demo = await db.order.findUniqueOrThrow({
    where: { orderNumber: "DEMO-0" },
  });
  await get("orders/" + demo.id).expect(404);
  await post("orders/" + demo.id + "/cancel", {}).expect(409);
  const { cartId, cartVersion } = (await get("cart").expect(200)).body;
  const variantId = (await get("products")).body.products[0].variants[0].id;
  await post("cart/items", {
    cartId,
    cartVersion,
    variantId,
    quantity: -1,
  }).expect(400);
  const merge = {
    cartId,
    cartVersion,
    mergeKey: randomUUID(),
    items: [{ variantId, quantity: 2 }],
  };
  await post("cart/merge", merge).expect(200);
  const replay = await post("cart/merge", merge).expect(200);
  assert.equal(replay.body.items[0].quantity, 2);
  await post("cart/items", {
    cartId,
    cartVersion,
    variantId,
    quantity: 1,
  }).expect(409);
  const bag = (await get("checkout/preview")).body;
  const payload = {
    cartId,
    cartVersion: bag.cartVersion,
    expectedTotal: bag.totalAmount,
    quote: bag.quote,
    checkoutKey: randomUUID(),
    customer,
    termsAccepted: true,
  };
  await post("orders", { ...payload, quote: "x".repeat(64) }).expect(409);
  await post("orders", { ...payload, expectedTotal: 1 }).expect(409);
  const responses = await Promise.all([
    post("orders", payload),
    post("orders", payload),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201]);
  const id = responses[0].body.id;
  assert.equal(id, responses[1].body.id);
  await post("orders", { ...payload, checkoutKey: randomUUID() }).expect(409);
  assert.equal((await get("cart")).body.items.length, 0);
  await post("orders/" + id + "/cancel", {}).expect(200);
  await post("orders/" + id + "/cancel", {}).expect(409);
  await post("auth/forgot-password", { email }).expect(200);
  const reset = { token: await mail("RESET"), password: randomUUID() };
  await post("auth/reset-password", reset).expect(200);
  await post("auth/reset-password", reset).expect(400);
  await get("auth/me").expect(401);
  await post("auth/login", { email, password: reset.password }).expect(200);
  await post("auth/logout", {}).expect(200);
  await get("orders").expect(401);
});
