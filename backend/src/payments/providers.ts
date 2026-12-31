import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { GatewayOrder, Order, Provider } from "@prisma/client";
import { check, production, origin, Problem, secret } from "../core.js";

const env = process.env;
export const mode = env.PAYMENT_MODE || "test";
export const simulated = mode === "simulate";
if (
  !["test", "simulate"].includes(mode) ||
  (production && simulated) ||
  (env.RAZORPAY_KEY_ID && !env.RAZORPAY_KEY_ID.startsWith("rzp_test_")) ||
  (env.CASHFREE_ENVIRONMENT && env.CASHFREE_ENVIRONMENT !== "sandbox")
)
  throw Error("Only test credentials and sandbox endpoints are supported.");
export const providers = (["RAZORPAY", "CASHFREE"] as const).filter(
  (p) =>
    simulated ||
    (p === "RAZORPAY"
      ? env.RAZORPAY_KEY_ID &&
        env.RAZORPAY_KEY_SECRET &&
        env.RAZORPAY_WEBHOOK_SECRET
      : env.CASHFREE_CLIENT_ID && env.CASHFREE_CLIENT_SECRET),
);
const demoSecret = secret();
const same = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const mac = (key: string) => createHmac("sha256", key);
export function verifyCheckout(g: GatewayOrder, pid: string, sig: string) {
  check(
    !simulated &&
      g.provider === "RAZORPAY" &&
      g.gatewayOrderId &&
      providers.includes("RAZORPAY"),
    "Invalid checkout.",
    400,
  );
  check(
    same(
      mac(env.RAZORPAY_KEY_SECRET!)
        .update(g.gatewayOrderId + "|" + pid)
        .digest("hex"),
      sig,
    ),
    "Invalid checkout signature.",
    401,
  );
}
export function signature(p: Provider, bytes: Buffer, stamp: string) {
  const key = simulated
    ? demoSecret
    : p === "RAZORPAY"
      ? env.RAZORPAY_WEBHOOK_SECRET
      : env.CASHFREE_CLIENT_SECRET;
  check(key, "Gateway disabled.", 404);
  return p === "RAZORPAY"
    ? mac(key).update(bytes).digest("hex")
    : mac(key).update(stamp).update(bytes).digest("base64");
}
export function verify(p: Provider, bytes: Buffer, stamp: string, sig: string) {
  check(
    providers.includes(p) &&
      Buffer.isBuffer(bytes) &&
      sig &&
      (p === "RAZORPAY" || /^\d{10,16}$/.test(stamp)) &&
      same(signature(p, bytes, stamp), sig),
    "Invalid webhook signature.",
    401,
  );
}
const ref = z.string().min(1).max(150);
const rz = z.object({
  id: ref,
  order_id: ref,
  amount: z.number().int().positive(),
  currency: z.string(),
  status: z.string(),
  method: z.string().nullish(),
  error_code: z.string().nullish(),
});
const cf = z.object({
  cf_payment_id: z.union([ref, z.number().int().safe()]),
  payment_amount: z.union([z.string(), z.number()]),
  payment_currency: z.string(),
  payment_status: z.string(),
  payment_group: z.string().nullish(),
});
export function paise(amount: string | number) {
  const parts = String(amount).split(".");
  check(/^\d+(\.\d{1,2})?$/.test(String(amount)), "Invalid amount.", 400);
  return Number(parts[0]) * 100 + Number((parts[1] || "").padEnd(2, "0"));
}
const methods = ["UPI", "NETBANKING", "CARD", "WALLET", "OTHER"] as const;
export const eventSchema = z.object({
  remote: ref,
  pid: ref,
  amount: z.number().int().positive(),
  currency: z.string().max(8),
  status: z.enum(["AUTHORIZED", "PENDING", "SUCCESS", "FAILED", "CANCELLED"]),
  method: z.enum(methods),
  code: z.string().max(150).nullable(),
});
export type Event = z.infer<typeof eventSchema>;
function method(value?: string | null) {
  const m = value?.toUpperCase().replaceAll("_", "");
  return m?.endsWith("UPI")
    ? "UPI"
    : m?.includes("CARD")
      ? "CARD"
      : (methods.find((x) => x === m) ?? "OTHER");
}
function razor(x: unknown): Event {
  const v = rz.parse(x);
  return eventSchema.parse({
    remote: v.order_id,
    pid: v.id,
    amount: v.amount,
    currency: v.currency,
    method: method(v.method),
    code: v.error_code ?? null,
    status:
      v.status === "captured"
        ? "SUCCESS"
        : v.status === "authorized"
          ? "AUTHORIZED"
          : v.status === "failed"
            ? "FAILED"
            : "PENDING",
  });
}
function cash(x: unknown, remote: string): Event {
  const v = cf.parse(x);
  return eventSchema.parse({
    remote,
    pid: String(v.cf_payment_id),
    amount: paise(v.payment_amount),
    currency: v.payment_currency,
    method: method(v.payment_group),
    code: v.payment_status === "FAILED" ? "FAILED" : null,
    status:
      v.payment_status === "SUCCESS"
        ? "SUCCESS"
        : v.payment_status === "FAILED"
          ? "FAILED"
          : ["CANCELLED", "USER_DROPPED", "VOID"].includes(v.payment_status)
            ? "CANCELLED"
            : "PENDING",
  });
}
export function parseWebhook(p: Provider, bytes: Buffer) {
  const x = JSON.parse(bytes.toString("utf8"));
  const type = ref.parse(p === "RAZORPAY" ? x?.event : x?.type);
  const expected: Record<string, string> =
    p === "RAZORPAY"
      ? {
          "payment.captured": "SUCCESS",
          "order.paid": "SUCCESS",
          "payment.failed": "FAILED",
          "payment.authorized": "AUTHORIZED",
        }
      : {
          PAYMENT_SUCCESS_WEBHOOK: "SUCCESS",
          PAYMENT_FAILED_WEBHOOK: "FAILED",
          PAYMENT_USER_DROPPED_WEBHOOK: "CANCELLED",
        };
  if (!Object.hasOwn(expected, type)) return null;
  const item =
    p === "RAZORPAY"
      ? razor(x.payload?.payment?.entity)
      : cash(x.data?.payment, x.data?.order?.order_id);
  check(item.status === expected[type], "Inconsistent payment event.", 400);
  return { type, item };
}

export async function request(
  p: Provider,
  path: string,
  data?: object,
  key?: string,
) {
  check(!simulated && providers.includes(p), "Sandbox is not configured.", 503);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (p === "RAZORPAY")
    headers.Authorization =
      "Basic " +
      Buffer.from(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET).toString(
        "base64",
      );
  else
    Object.assign(headers, {
      "x-client-id": env.CASHFREE_CLIENT_ID,
      "x-client-secret": env.CASHFREE_CLIENT_SECRET,
      "x-api-version": "2025-01-01",
      ...(key ? { "x-idempotency-key": key } : {}),
    });
  if (p === "RAZORPAY" && key) headers["X-Refund-Idempotency"] = key;
  const url =
    (p === "RAZORPAY"
      ? "https://api.razorpay.com/v1/"
      : "https://sandbox.cashfree.com/pg/") + path;
  const response = await fetch(url, {
    headers,
    method: data ? "POST" : "GET",
    body: JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    throw new Problem(502, "Gateway returned HTTP " + response.status);
  return response.json();
}
export async function createGateway(
  g: GatewayOrder,
  o: Order,
  recover = false,
) {
  if (simulated)
    return { gatewayOrderId: "sim_" + g.id, checkoutSession: null };
  const receipt = g.id;
  if (g.provider === "RAZORPAY") {
    const x = recover
      ? (await request(g.provider, "orders?receipt=" + receipt)).items.find(
          (v: { receipt: string }) => v.receipt === receipt,
        )
      : await request(g.provider, "orders", {
          receipt,
          amount: g.amount,
          currency: "INR",
          partial_payment: false,
        });
    check(
      x?.receipt === receipt && x.amount === g.amount && x.currency === "INR",
      "Order not confirmed.",
    );
    return { gatewayOrderId: ref.parse(x.id), checkoutSession: null };
  }
  const x = recover
    ? await request(g.provider, "orders/" + receipt)
    : await request(
        g.provider,
        "orders",
        {
          order_id: receipt,
          order_amount: g.amount / 100,
          order_currency: "INR",
          customer_details: {
            customer_id: o.userId,
            customer_phone: o.customerPhone,
            customer_email: o.customerEmail,
            customer_name: o.customerName,
          },
          order_meta: { return_url: origin + "/payment/" + o.id },
          order_expiry_time: g.expiresAt
            ?.toISOString()
            .replace(/\.\d{3}Z$/, "+00:00"),
        },
        g.idempotencyKey,
      );
  check(
    x.order_id === receipt &&
      paise(x.order_amount) === g.amount &&
      x.order_currency === "INR",
    "Order not confirmed.",
  );
  return {
    gatewayOrderId: receipt,
    checkoutSession: z.string().min(1).parse(x.payment_session_id),
  };
}
export async function fetchAttempts(
  g: GatewayOrder,
): Promise<(Event & { refunded?: boolean })[]> {
  const remote = g.gatewayOrderId!;
  const path = "orders/" + encodeURIComponent(remote);
  if (g.provider === "RAZORPAY") {
    const result = await request(g.provider, path + "/payments");
    const rows = z
      .array(rz)
      .parse(result.items)
      .map((item) => ({
        ...razor(item),
        refunded: item.status === "refunded",
      }));
    check(
      rows.every((i) => i.remote === remote),
      "Unexpected gateway order.",
    );
    return rows;
  }
  const rows = z
    .array(z.object({ order_id: ref }).passthrough())
    .parse(await request(g.provider, path + "/payments"));
  check(
    rows.every((i) => i.order_id === remote),
    "Unexpected gateway order.",
  );
  const events = rows.map((i) => cash(i, remote));
  if (events.some((i) => i.status === "SUCCESS")) {
    const order = await request(g.provider, path);
    check(
      order.order_id === remote &&
        order.order_status === "PAID" &&
        order.order_currency === "INR" &&
        paise(order.order_amount) === g.amount,
      "Waiting for gateway confirmation.",
    );
  }
  return events;
}
