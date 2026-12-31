import "dotenv/config";
import test from "node:test";
import { randomUUID, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import request from "supertest";
import { googleMail, settings } from "../src/google-mail.js";

test("Apps Script registration and resend use signed, single-use deliveries and fail closed", async (t) => {
  const store = new Map<string, string>();
  const sent: { to: string; body: string; htmlBody: string }[] = [];
  let quota = 100;
  const scope = runInNewContext(
    readFileSync("../google-apps-script/Code.gs", "utf8") +
      "\n;({initialize,doPost})",
    {
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: store.get.bind(store),
          setProperty: store.set.bind(store),
        }),
      },
      Utilities: {
        Charset: { UTF_8: "UTF-8" },
        getUuid: randomUUID,
        computeHmacSha256Signature: (text: string, key: string) =>
          createHmac("sha256", key).update(text).digest(),
        base64Encode: (b: Buffer) => b.toString("base64"),
      },
      ContentService: {
        MimeType: { JSON: "json" },
        createTextOutput: (text: string) => ({
          setMimeType: () => JSON.parse(text),
        }),
      },
      LockService: {
        getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
      },
      MailApp: {
        getRemainingDailyQuota: () => quota,
        sendEmail: (message: (typeof sent)[number]) => sent.push(message),
      },
    },
  );
  scope.initialize();
  const cfg = settings.parse({
    CAMPUS_SCRIPT_URL: "https://script.google.com/macros/s/dummy/exec",
    CAMPUS_SECRET: store.get("CAMPUS_SECRET"),
  });
  Object.assign(process.env, cfg, {
    SMTP_URL: "",
    APP_ORIGIN: "http://127.0.0.1:5173",
  });
  const postScript = (contents: string) =>
    scope.doPost({ postData: { contents } });
  let previous = "",
    result: unknown;
  const redirect = "https://script.googleusercontent.com/macros/echo?test";
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string | URL, options: RequestInit) => {
      if (String(url) === redirect) {
        assert.equal(options.body, undefined);
        return Response.json(result);
      }
      assert.equal(url, cfg.CAMPUS_SCRIPT_URL);
      previous = String(options.body);
      result = postScript(previous);
      return Response.redirect(redirect, 302);
    },
  );
  assert.equal(await googleMail(cfg, { type: "check" }), 100);
  assert.equal(sent.length, 0);
  const { app } = await import("../src/app.js");
  const { db } = await import("../src/core.js");
  const email = randomUUID() + "@example.invalid";
  t.after(async () => {
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  });
  const post = (route: string, body: object) =>
    request(app)
      .post("/api/auth/" + route)
      .set({ Origin: process.env.APP_ORIGIN!, "X-Campus": "1" })
      .send(body);
  const signup = await post("register", {
    email,
    fullName: "Test Customer",
    phone: "9876543210",
    password: randomUUID(),
  }).expect(200);
  const { challenge } = signup.body;
  assert.equal(signup.body.localMail, false);
  assert.equal(sent[0].to, email);
  assert.equal(postScript(previous).ok, false);
  assert.equal(
    postScript(previous.replace(email, "changed@example.invalid")).ok,
    false,
  );
  assert.equal(sent.length, 1);
  await post("resend-verification", { challenge }).expect(429);
  const advance = () =>
    db.authToken.updateMany({
      where: { user: { email } },
      data: { resendAt: new Date(0) },
    });
  await advance();
  quota = 0;
  await post("resend-verification", { challenge }).expect(503);
  assert.equal(sent.length, 1);
  await advance();
  quota = 99;
  const second = await post("resend-verification", { challenge }).expect(200);
  assert.equal(second.body.localMail, false);
  assert.equal(sent.length, 2);
  const code = sent[1].body.match(/\b\d{6}\b/)![0];
  assert.ok(sent[1].htmlBody.includes(code));
  await post("verify-email", { challenge, code }).expect(200);
});
