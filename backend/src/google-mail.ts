import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { z } from "zod";

export const settings = z.object({
  CAMPUS_SCRIPT_URL: z
    .string()
    .trim()
    .regex(/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/),
  CAMPUS_SECRET: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/i),
});
type Config = z.infer<typeof settings>;
export const file = ".env.google";
export function googleConfig(): Config | null {
  if (process.env.CAMPUS_SCRIPT_URL || process.env.CAMPUS_SECRET)
    return settings.parse(process.env);
  if (process.env.NODE_ENV === "production" || process.env.NODE_TEST_CONTEXT)
    return null;
  try {
    return settings.parse(parse(readFileSync(file)));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw Error("Invalid Apps Script settings. Run npm run mail:google.");
  }
}

type Message = { type: "check" } | { type: "verify"; to: string; code: string };
export async function googleMail(config: Config, message: Message) {
  const id = randomBytes(16).toString("hex");
  const payload = JSON.stringify({ ...message, time: Date.now(), id });
  const signature = createHmac("sha256", config.CAMPUS_SECRET)
    .update(payload)
    .digest("base64");
  const signal = AbortSignal.timeout(20000);
  let response = await fetch(config.CAMPUS_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ payload, signature }),
    redirect: "manual",
    signal,
  });
  // Google ContentService responds with a one-time URL. Never forward the POST.
  if ([302, 303].includes(response.status)) {
    const next = new URL(response.headers.get("location") || "about:blank");
    if (next.origin !== "https://script.googleusercontent.com")
      throw Error("Deployment requires login. Check Anyone access.");
    response = await fetch(next, { redirect: "error", signal });
  }
  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("application/json")
  )
    throw Error("Check the deployed /exec URL and web app permissions.");
  const result = await response.json();
  if (result.error === "quota") throw Error("Google email quota exhausted.");
  if (result.ok !== true || result.id !== id)
    throw Error(
      "Check script version, secret, clock and MailApp authorization.",
    );
  return result.remaining as number | undefined;
}
