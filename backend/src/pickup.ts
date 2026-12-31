import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import QRCode from "qrcode";
import { z } from "zod";
import { createTransport } from "nodemailer";
import { mkdir, writeFile } from "node:fs/promises";
import { db, digest, check, localMail } from "./core.js";
import { lockOrder } from "./payments/ledger.js";
import {
  accepted,
  blocked,
  details,
  environment,
  formatTime,
  issue,
  pickupToken,
} from "./fulfilment.js";
import { qrOptions, renderReceipt } from "./receipt.js";

export const pickup = Router();
const uuid = z.string().uuid();
async function customerOrder(id: unknown, userId: string) {
  const orderId = uuid.parse(id);
  return db.$transaction(async (tx) => {
    const owned = await tx.order.findFirst({
      where: { id: orderId, userId },
      select: { id: true },
    });
    check(owned, "Order not found.", 404);
    await lockOrder(tx, orderId);
    let o = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: details,
    });
    check(accepted(o), "No verified receipt in this environment.", 404);
    // Upgrade eligible Part 3 purchases on first read, but never replace a used pass.
    if (
      (!o.receipt || !o.collection) &&
      o.paymentStatus === "PAID" &&
      o.orderStatus === "CONFIRMED" &&
      !o.paymentReviewRequired
    ) {
      await issue(
        tx,
        o.id,
        o.successfulPaymentId!,
        o.totalAmount,
        o.orderNumber,
      );
      o = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: details,
      });
    }
    check(
      o.receipt &&
        o.receipt.paymentId === o.successfulPaymentId &&
        o.receipt.amount === o.totalAmount,
      "Receipt unavailable.",
      404,
    );
    return o;
  });
}
pickup.get("/orders/:id/receipt", async (req, res) => {
  const o = await customerOrder(req.params.id, res.locals.uid);
  const token = pickupToken(o);
  res.json({
    receiptNumber: o.receipt!.receiptNumber,
    generatedAt: o.receipt!.generatedAt,
    environment,
    paymentId: o.successfulPayment!.providerPaymentId,
    method: o.successfulPayment!.paymentMethod,
    provider: o.successfulPayment!.provider,
    status: blocked(o) || "Ready for pickup",
    collectedAt: o.collection?.collectedAt,
    counter: o.collection?.counterNumber,
    starts: o.campaign.collectionStart,
    ends: o.campaign.collectionEnd,
    qr: token ? await QRCode.toDataURL(token, qrOptions) : null,
  });
});
pickup.get("/orders/:id/receipt.pdf", async (req, res) => {
  const o = await customerOrder(req.params.id, res.locals.uid);
  res
    .attachment(o.receipt!.receiptNumber + ".pdf")
    .send(await renderReceipt(o));
});
pickup.post(
  "/orders/:id/receipt/email",
  rateLimit({
    windowMs: 60000,
    limit: 3,
    keyGenerator: (_req, res) => res.locals.uid,
    message: { error: "Please wait before sending another receipt." },
  }),
  async (req, res) => {
    const o = await customerOrder(req.params.id, res.locals.uid);
    const user = await db.user.findUniqueOrThrow({
      where: { id: res.locals.uid },
    });
    check(
      user.emailVerifiedAt && o.customerEmail === user.email,
      "Verify the original email first.",
      403,
    );
    const pdf = await renderReceipt(o);
    const filename = o.receipt!.receiptNumber + ".pdf";
    if (localMail) {
      await mkdir(".mail", { recursive: true, mode: 0o700 });
      await writeFile(".mail/" + filename, pdf, { mode: 0o600 });
    } else {
      await createTransport(process.env.SMTP_URL!).sendMail({
        from: process.env.MAIL_FROM,
        to: user.email,
        subject: "Campus Supply · Test receipt " + o.orderNumber,
        text: "Your test receipt is attached. Keep your pickup pass private. No payment was taken or physical items reserved.",
        attachments: [{ filename, content: pdf }],
      });
      await db.receipt.update({
        where: { orderId: o.id },
        data: { emailSentAt: new Date() },
      });
    }
    res.json({ localMail });
  },
);

const scan = z.object({
  token: z
    .string()
    .trim()
    .regex(/^CS1-[A-Za-z0-9_-]{43}$/, "Invalid pickup code."),
});
const confirm = scan.extend({
  orderId: uuid,
  counter: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9 -]{1,24}$/, "Enter a counter name or number."),
});
pickup.post(["/collection/verify", "/collection/confirm"], async (req, res) => {
  const uid: string = res.locals.uid;
  const result = await db.$transaction(async (tx) => {
    const staff = await tx.user.findUnique({ where: { id: uid } });
    check(
      staff?.isActive &&
        staff.emailVerifiedAt &&
        ["ADMIN", "VOLUNTEER"].includes(staff.role),
      "Staff access required.",
      403,
    );
    check(
      !staff.email.endsWith("@example.invalid") ||
        environment === "Local simulation",
      "Practice accounts are restricted to simulation.",
      403,
    );
    const input = req.path.endsWith("/confirm")
      ? confirm.parse(req.body)
      : null;
    const pass = scan.parse(req.body).token;
    const tokenHash = digest(pass);
    const match = await tx.collection.findUnique({ where: { tokenHash } });
    check(
      match && (!input || match.orderId === input.orderId),
      "Unknown or mismatched pickup code.",
      404,
    );
    const orderId = match.orderId;
    await lockOrder(tx, orderId);
    const o = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: details,
    });
    const c = o.collection!;
    if (c.collectedAt)
      check(
        false,
        "Already collected at " +
          formatTime(c.collectedAt) +
          " · Counter " +
          c.counterNumber +
          ". Do not hand out again.",
      );
    const reason = blocked(o);
    check(!reason, reason || "Blocked.");
    check(pickupToken(o) === pass, "Invalid pickup code.", 403);
    const now = new Date();
    if (o.campaign.collectionStart && now < o.campaign.collectionStart)
      check(false, "Pickup opens " + formatTime(o.campaign.collectionStart));
    if (input) {
      const changed = await tx.collection.updateMany({
        where: {
          orderId,
          tokenHash,
          status: "READY",
          collectedAt: null,
          revokedAt: null,
        },
        data: {
          status: "COLLECTED",
          collectedAt: now,
          collectedById: uid,
          counterNumber: input.counter,
        },
      });
      check(changed.count === 1, "Already processed. Do not hand out again.");
      await tx.order.update({
        where: { id: orderId },
        data: { orderStatus: "COMPLETED" },
      });
      await tx.auditLog.create({
        data: {
          userId: uid,
          entityType: "Order",
          entityId: orderId,
          action: "ORDER_COLLECTED",
          metadata: { counter: input.counter, environment },
        },
      });
    }
    return {
      orderId,
      number: o.orderNumber,
      customer: o.customerName,
      campaign: o.campaign.name,
      items: o.items,
      environment,
      collectedAt: input ? now : null,
      counter: input?.counter,
    };
  });
  res.json(result);
});
