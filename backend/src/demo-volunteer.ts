import { hash } from "@node-rs/argon2";
import { mkdir, writeFile } from "node:fs/promises";
import { db, production, secret } from "./core.js";
import { simulated } from "./payments/providers.js";

async function create() {
  if (
    production ||
    !simulated ||
    !["localhost", "127.0.0.1"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    )
  )
    throw Error(
      "Practice volunteer requires local PostgreSQL and PAYMENT_MODE=simulate.",
    );
  const admin = process.argv[2] === "admin";
  const email =
    (admin ? "refunds-" : "desk-") + secret().slice(0, 10) + "@example.invalid";
  const password = secret().slice(0, 32);
  const passwordHash = await hash(password);
  await mkdir(".mail", { recursive: true, mode: 0o700 });
  const path =
    (admin ? ".mail/admin-" : ".mail/volunteer-") +
    email.split("@")[0] +
    ".txt";
  await writeFile(path, email + "\n" + password + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  await db.user.create({
    data: {
      email,
      fullName: admin ? "Practice admin" : "Practice volunteer",
      passwordHash,
      emailVerifiedAt: new Date(),
      role: admin ? "ADMIN" : "VOLUNTEER",
    },
  });
  console.log(
    "Practice sign-in saved to backend/" +
      path +
      " (email, then password). Keep private.",
  );
}
create().finally(() => db.$disconnect());
