import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
export const db = new PrismaClient();
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export const secret = () => randomBytes(32).toString("hex");
export const production = process.env.NODE_ENV === "production";
export const origin = process.env.APP_ORIGIN || "http://127.0.0.1:5173";
export const localMail = !process.env.SMTP_URL;
if (
  production &&
  (localMail || !origin.startsWith("https://") || !process.env.MAIL_FROM)
)
  throw Error("Configure HTTPS APP_ORIGIN, SMTP_URL and MAIL_FROM");
export class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  message: string,
  status = 409,
): asserts value {
  if (!value) throw new Problem(status, message);
}
export const identity = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number."),
});
export const fields = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  role: true,
  emailVerifiedAt: true,
} as const;
