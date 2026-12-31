import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { Prisma } from "@prisma/client";
import { check, digest, production, secret } from "./core.js";
import { mode } from "./payments/providers.js";

function loadKey() {
  if (process.env.PICKUP_SECRET) {
    if (process.env.PICKUP_SECRET.length < 32)
      throw Error("PICKUP_SECRET must contain at least 32 characters");
    return process.env.PICKUP_SECRET;
  }
  if (production) throw Error("Set PICKUP_SECRET before deploying");
  // A stable local secret allows a customer to reopen a pass after a restart.
  const file = ".pickup-key";
  try {
    writeFileSync(file, secret(), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const key = readFileSync(file, "utf8").trim();
  if (key.length < 32) throw Error("Invalid local pickup key");
  return key;
}
const key = loadKey();
function token(orderId: string, paymentId: string) {
  return (
    "CS1-" +
    createHmac("sha256", key)
      .update([mode, orderId, paymentId].join(":"))
      .digest("base64url")
  );
}

// Called under the same order lock as payment acceptance. No mail or PDF work here.
export async function issue(
  tx: Prisma.TransactionClient,
  orderId: string,
  paymentId: string,
  amount: number,
  number: string,
) {
  await tx.receipt.upsert({
    where: { orderId },
    update: {},
    create: { orderId, paymentId, amount, receiptNumber: "RCP-" + number },
  });
  await tx.collection.upsert({
    where: { orderId },
    update: {},
    create: { orderId, tokenHash: digest(token(orderId, paymentId)) },
  });
}
export const details = {
  items: {
    select: {
      productName: true,
      size: true,
      color: true,
      quantity: true,
      unitPrice: true,
    },
    orderBy: { id: "asc" },
  },
  campaign: {
    select: { name: true, collectionStart: true, collectionEnd: true },
  },
  receipt: true,
  collection: true,
  successfulPayment: {
    include: {
      gatewayOrder: { select: { environment: true, orderId: true } },
      refunds: { select: { status: true } },
    },
  },
} satisfies Prisma.OrderInclude;
export type Details = Prisma.OrderGetPayload<{ include: typeof details }>;

export function accepted(o: Details) {
  const p = o.successfulPayment;
  return (
    !!p &&
    p.gatewayOrder.environment === mode &&
    p.gatewayOrder.orderId === o.id &&
    p.status === "SUCCESS" &&
    !!p.verifiedAt &&
    !p.isDuplicate &&
    p.amount === o.totalAmount &&
    p.currency === "INR" &&
    o.currency === "INR"
  );
}
export function blocked(o: Details) {
  const c = o.collection,
    p = o.successfulPayment;
  if (!accepted(o) || !p) return "Payment is not verified in this environment.";
  if (c?.status === "COLLECTED" || c?.collectedAt) return "Already collected";
  if (o.paymentStatus === "REFUNDED") return "Refunded · pass revoked";
  if (o.paymentStatus === "REFUND_PENDING")
    return "Refund pending · pickup paused";
  if (o.paymentReviewRequired) return "Payment under review";
  if (
    o.paymentStatus !== "PAID" ||
    o.orderStatus !== "CONFIRMED" ||
    p.refunds.some((r) => r.status !== "FAILED" && r.status !== "REJECTED")
  )
    return "Order is not eligible for pickup.";
  if (
    !c ||
    c.status !== "READY" ||
    c.revokedAt ||
    o.receipt?.paymentId !== p.id ||
    o.receipt.amount !== p.amount
  )
    return "Pass unavailable";
  if (
    !o.items.length ||
    o.items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0) !==
      o.totalAmount
  )
    return "Item totals need review.";
  if (
    o.campaign.collectionEnd &&
    o.campaign.collectionEnd.getTime() <= Date.now()
  )
    return "Pickup window closed";
  return null;
}
export function pickupToken(o: Details) {
  if (blocked(o)) return null;
  const code = token(o.id, o.successfulPaymentId!);
  check(
    digest(code) === o.collection?.tokenHash,
    "Pass key changed. Contact the organiser.",
  );
  return code;
}
export const environment = mode === "simulate" ? "Local simulation" : "Sandbox";
export const formatTime = (d: Date) =>
  d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }) + " IST";
