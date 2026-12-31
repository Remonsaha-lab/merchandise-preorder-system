import { googleConfig, googleMail } from "./google-mail.js";
import { randomInt } from "node:crypto";
import { Router, type Response, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { hash, verify } from "@node-rs/argon2";
import { z } from "zod";
import { mkdir, writeFile } from "node:fs/promises";
import { createTransport } from "nodemailer";
import type { Purpose, Prisma } from "@prisma/client";
import {
  db,
  secret,
  digest,
  check,
  identity,
  fields,
  production,
  origin,
  localMail,
} from "./core.js";

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(15, "Use at least 15 characters.").max(128);
const token = z.string().regex(/^[0-9a-f]{64}$/);
const encode = (p: string) =>
  hash(p, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
const cookie = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: production,
  path: "/",
};
const sessionName = production ? "__Host-campus" : "campus";
const fallback = encode(secret());
const mail = process.env.SMTP_URL
  ? createTransport(process.env.SMTP_URL)
  : null;
async function deliver(to: string, purpose: Purpose, value: string) {
  const reset = purpose === "RESET";
  const subject = reset
    ? "Reset your Campus Supply password"
    : "Your Campus Supply verification code";
  const instructions = reset
    ? "Open the link to reset your password within 15 minutes."
    : "Enter this code on the registration page within 10 minutes. Never share this code.";
  const text = [
    subject,
    "",
    value,
    "",
    instructions,
    "Ignore this message if you did not request it.",
  ].join("\n");
  if (mail) {
    const content = reset
      ? '<a href="' +
        new URL(value).href.replaceAll("&", "&amp;").replaceAll('"', "&quot;") +
        '">Reset password</a>'
      : '<p style="font-size:32px;font-weight:bold;letter-spacing:6px;color:#174b91">' +
        value +
        "</p>";
    const html =
      '<div style="font-family:Arial,sans-serif;color:#14315a"><h2>' +
      subject +
      "</h2>" +
      content +
      "<p>" +
      instructions +
      "</p><p>Ignore this message if you did not request it.</p></div>";
    check(
      process.env.MAIL_FROM,
      "Email delivery is missing a sender address. Contact the organiser.",
      503,
    );
    try {
      await mail.sendMail({
        from: process.env.MAIL_FROM,
        to,
        subject,
        text,
        html,
      });
    } catch {
      check(
        false,
        "The email service could not send your message. Please try again in a minute or contact the organiser.",
        503,
      );
    }
  } else {
    await mkdir(".mail", { recursive: true, mode: 0o700 });
    await writeFile(
      ".mail/" +
        Date.now() +
        "-" +
        purpose +
        "-" +
        secret().slice(0, 8) +
        ".txt",
      to + "\n" + text,
      { mode: 0o600 },
    );
  }
}
export const authenticated: RequestHandler = async (req, res, next) => {
  const session = await db.session.findUnique({
    where: { tokenHash: digest(req.cookies[sessionName] || "") },
    include: { user: true },
  });
  check(
    session &&
      session.user.isActive &&
      !session.revokedAt &&
      session.expiresAt > new Date(),
    "Please sign in again.",
    401,
  );
  if (Date.now() - session.lastUsedAt.getTime() > 300000)
    await db.session.update({
      where: { id: session.id },
      data: { lastUsedAt: new Date() },
    });
  res.locals.uid = session.userId;
  res.locals.sid = session.id;
  next();
};
export const auth = Router();
const limit = rateLimit({
  windowMs: 900000,
  limit: 30,
  skipSuccessfulRequests: true,
  message: { error: "Too many attempts. Please try later." },
});
const mailLimit = rateLimit({
  windowMs: 900000,
  limit: 12,
  message: { error: "Please wait before requesting more emails." },
});

const newCode = () => randomInt(1000000).toString().padStart(6, "0");
const cooldown = 60000;
function enforceCooldown(res: Response, until?: Date | null) {
  const seconds = until ? Math.ceil((until.getTime() - Date.now()) / 1000) : 0;
  if (seconds > 0) {
    res.set("Retry-After", String(seconds));
    check(
      false,
      "Please wait " + seconds + " seconds before requesting a new code.",
      429,
    );
  }
}
const codeData = (challenge: string, code: string) => ({
  codeHash: digest(challenge + ":" + code),
  attempts: 0,
  resendAt: new Date(Date.now() + cooldown),
  expiresAt: new Date(Date.now() + 600000),
});
async function lockUser(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id=${id}::uuid FOR UPDATE`;
  return tx.user.findUniqueOrThrow({ where: { id } });
}
auth.post("/register", mailLimit, async (req, res) => {
  const data = identity.extend({ email, password }).strict().parse(req.body);
  const credentials = {
    fullName: data.fullName,
    phone: data.phone,
    passwordHash: await encode(data.password),
  };
  const challenge = secret(),
    code = newCode();
  const issued = await db.$transaction(async (tx) => {
    const initial = await tx.user.upsert({
      where: { email: data.email },
      update: {},
      create: { email: data.email, ...credentials },
    });
    const user = await lockUser(tx, initial.id);
    if (
      user.emailVerifiedAt ||
      !user.isActive ||
      user.role !== "CUSTOMER" ||
      !user.passwordHash
    )
      return false;
    const previous = await tx.authToken.findFirst({
      where: { userId: user.id, purpose: "VERIFY", usedAt: null },
      orderBy: { createdAt: "desc" },
    });
    enforceCooldown(res, previous?.resendAt);
    // Only the latest registration can verify its submitted credentials.
    await tx.user.update({ where: { id: user.id }, data: credentials });
    await tx.authToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.authToken.create({
      data: {
        userId: user.id,
        purpose: "VERIFY",
        tokenHash: digest(challenge),
        ...codeData(challenge, code),
      },
    });
    return true;
  });
  const savedLocally = await sendVerification(data.email, code, issued);
  res.json({ localMail: savedLocally, challenge, retryAfter: cooldown / 1000 });
});
async function sendVerification(to: string, code: string, issued = true) {
  try {
    const google = googleConfig();
    if (!issued) return !google && localMail;
    if (!google) {
      await deliver(to, "VERIFY", code);
      return localMail;
    }
    await googleMail(google, { type: "verify", to, code });
    return false;
  } catch {
    check(
      false,
      "Could not send the verification email. Please try again in a minute or contact the organiser.",
      503,
    );
  }
}
const invalidCode =
  "This code is invalid, expired or already used. Request a new code if needed.";
async function pendingCode(tx: Prisma.TransactionClient, challenge: string) {
  const tokenHash = digest(challenge);
  const initial = await tx.authToken.findUnique({ where: { tokenHash } });
  check(initial?.purpose === "VERIFY" && initial.codeHash, invalidCode, 400);
  const user = await lockUser(tx, initial.userId);
  const row = await tx.authToken.findUniqueOrThrow({ where: { tokenHash } });
  check(
    !row.usedAt && user.isActive && !user.emailVerifiedAt,
    invalidCode,
    400,
  );
  return { row, user };
}
auth.post("/resend-verification", mailLimit, async (req, res) => {
  const challenge = token.parse(req.body.challenge),
    code = newCode();
  const to = await db.$transaction(async (tx) => {
    const { row, user } = await pendingCode(tx, challenge);
    check(
      row.createdAt.getTime() > Date.now() - 86400000,
      "Please start registration again.",
      400,
    );
    enforceCooldown(res, row.resendAt);
    await tx.authToken.update({
      where: { id: row.id },
      data: codeData(challenge, code),
    });
    return user.email;
  });
  const savedLocally = await sendVerification(to, code);
  res.json({ ok: true, localMail: savedLocally, retryAfter: cooldown / 1000 });
});
auth.post("/verify-email", limit, async (req, res) => {
  const { challenge, code } = z
    .object({
      challenge: token,
      code: z.string().regex(/^\d{6}$/, "Enter all six digits."),
    })
    .strict()
    .parse(req.body);
  const ok = await db.$transaction(async (tx) => {
    const { row, user } = await pendingCode(tx, challenge);
    const now = new Date();
    check(
      row.expiresAt > now && row.attempts < 5,
      "Code expired or attempt limit reached. Request a new code.",
      400,
    );
    if (row.codeHash !== digest(challenge + ":" + code)) {
      await tx.authToken.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 } },
      });
      return false;
    }
    await tx.authToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: now },
    });
    await tx.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: now },
    });
    return true;
  });
  check(ok, invalidCode, 400);
  res.json({ ok: true });
});
auth.post("/forgot-password", mailLimit, async (req, res) => {
  const user = await db.user.findUnique({
    where: { email: email.parse(req.body.email) },
  });
  if (user?.isActive && user.passwordHash) {
    const raw = secret();
    await db.authToken.create({
      data: {
        userId: user.id,
        tokenHash: digest(raw),
        purpose: "RESET",
        expiresAt: new Date(Date.now() + 900000),
      },
    });
    await deliver(user.email, "RESET", origin + "/reset-password#" + raw);
  }
  res.json({ localMail });
});
auth.post("/reset-password", limit, async (req, res) => {
  const tokenHash = digest(token.parse(req.body.token));
  const passwordHash = await encode(password.parse(req.body.password));
  await db.$transaction(async (tx) => {
    const row = await tx.authToken.findUnique({ where: { tokenHash } });
    const invalid = "This link has expired or already been used.";
    check(row && row.purpose === "RESET", invalid, 400);
    await tx.$queryRaw`SELECT id FROM users WHERE id=${row.userId}::uuid FOR UPDATE`;
    const now = new Date();
    check(
      (
        await tx.authToken.updateMany({
          where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        })
      ).count,
      invalid,
      400,
    );
    await tx.authToken.updateMany({
      where: {
        userId: row.userId,

        usedAt: null,
      },
      data: { usedAt: now },
    });
    await tx.user.update({
      where: { id: row.userId },
      data: { emailVerifiedAt: now, passwordHash },
    });
    await tx.session.updateMany({
      where: { userId: row.userId, revokedAt: null },
      data: { revokedAt: now },
    });
  });
  res.json({ ok: true });
});
auth.post("/login", limit, async (req, res) => {
  const user = await db.user.findUnique({
    where: { email: email.parse(req.body.email) },
  });
  const valid = await verify(
    user?.passwordHash ?? (await fallback),
    z.string().max(128).parse(req.body.password),
  );
  check(
    valid && user?.passwordHash && user.isActive,
    "Email or password is incorrect.",
    401,
  );
  check(
    user.emailVerifiedAt,
    "Verify your email before signing in. Return to Create account to get a new code.",
    403,
  );
  const raw = secret(),
    maxAge = (req.body.remember === true ? 30 : 7) * 86400000;
  const profile = await db.$transaction(async (tx) => {
    const profile = await tx.user.update({
      where: { id: user.id, passwordHash: user.passwordHash, isActive: true },
      data: { lastLoginAt: new Date() },
      select: fields,
    });
    await tx.session.create({
      data: {
        userId: user.id,
        tokenHash: digest(raw),
        expiresAt: new Date(Date.now() + maxAge),
        userAgent: req.get("user-agent")?.slice(0, 250),
      },
    });
    return profile;
  });
  res.cookie(sessionName, raw, { ...cookie, maxAge }).json(profile);
});
auth.post("/logout", async (req, res) => {
  await db.session.updateMany({
    where: { tokenHash: digest(req.cookies[sessionName] || "") },
    data: { revokedAt: new Date() },
  });
  res.clearCookie(sessionName, cookie).json({ ok: true });
});
auth.use(authenticated);
auth.get("/me", async (_req, res) => {
  res.json(
    await db.user.findUnique({ where: { id: res.locals.uid }, select: fields }),
  );
});
auth.patch("/profile", async (req, res) => {
  res.json(
    await db.user.update({
      where: { id: res.locals.uid },
      data: identity.strict().parse(req.body),
      select: fields,
    }),
  );
});
auth.post("/change-password", limit, async (req, res) => {
  const user = await db.user.findUniqueOrThrow({
    where: { id: res.locals.uid },
  });
  check(
    user.passwordHash &&
      (await verify(
        user.passwordHash,
        z.string().max(128).parse(req.body.current),
      )),
    "Current password is incorrect.",
    400,
  );
  const now = new Date();
  await db.$transaction([
    db.user.update({
      where: { id: user.id, passwordHash: user.passwordHash },
      data: { passwordHash: await encode(password.parse(req.body.password)) },
    }),
    db.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now },
    }),
    db.authToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: now },
    }),
  ]);
  res.clearCookie(sessionName, cookie).json({ ok: true });
});
