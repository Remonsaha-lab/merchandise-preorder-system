import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { hash, verify } from "@node-rs/argon2";
import { z } from "zod";
import { mkdir, writeFile } from "node:fs/promises";
import { createTransport } from "nodemailer";
import type { Purpose } from "@prisma/client";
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
async function send(id: string, to: string, purpose: Purpose) {
  const raw = secret(),
    reset = purpose === "RESET";
  const subject = reset
    ? "Reset your Campus Supply password"
    : "Verify your Campus Supply email";
  const link =
    origin + (reset ? "/reset-password" : "/verify-email") + "#" + raw;
  await db.authToken.create({
    data: {
      userId: id,
      tokenHash: digest(raw),
      purpose,
      expiresAt: new Date(Date.now() + (reset ? 900000 : 86400000)),
    },
  });
  const text =
    subject +
    "\n\n" +
    link +
    "\n\nExpires in " +
    (reset ? "15 minutes" : "24 hours") +
    ". Ignore this if you did not request it.";
  if (mail)
    await mail.sendMail({ from: process.env.MAIL_FROM, to, subject, text });
  else {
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
auth.post("/register", mailLimit, async (req, res) => {
  const data = identity.extend({ email, password }).strict().parse(req.body);
  const passwordHash = await encode(data.password);
  const user = await db.user.upsert({
    where: { email: data.email },
    update: {},
    create: {
      fullName: data.fullName,
      phone: data.phone,
      email: data.email,
      passwordHash,
    },
  });
  if (!user.emailVerifiedAt && user.isActive && user.passwordHash) {
    // A previously started registration must not grant access to whoever chose the original password.
    const matches =
      user.passwordHash === passwordHash ||
      (await verify(user.passwordHash, data.password));
    await send(user.id, user.email, matches ? "VERIFY" : "RESET");
  }
  res.json({ localMail });
});
auth.post("/forgot-password", mailLimit, async (req, res) => {
  const user = await db.user.findUnique({
    where: { email: email.parse(req.body.email) },
  });
  if (user?.isActive && user.passwordHash)
    await send(user.id, user.email, "RESET");
  res.json({ localMail });
});
auth.post(["/reset-password", "/verify-email"], limit, async (req, res) => {
  const reset = req.path === "/reset-password";
  const tokenHash = digest(token.parse(req.body.token));
  const passwordHash = reset
    ? await encode(password.parse(req.body.password))
    : undefined;
  if (!reset) {
    const pending = await db.authToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    check(
      pending?.user.passwordHash &&
        (await verify(
          pending.user.passwordHash,
          z.string().max(128).parse(req.body.password),
        )),
      "Check your verification link and password.",
      400,
    );
  }
  await db.$transaction(async (tx) => {
    const row = await tx.authToken.findUnique({ where: { tokenHash } });
    const invalid = "This link has expired or already been used.";
    check(row && row.purpose === (reset ? "RESET" : "VERIFY"), invalid, 400);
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
        purpose: reset ? undefined : "VERIFY",
        usedAt: null,
      },
      data: { usedAt: now },
    });
    await tx.user.update({
      where: { id: row.userId },
      data: { emailVerifiedAt: now, passwordHash },
    });
    if (reset)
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
    "Verify your email first. Register again to request a fresh link.",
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
