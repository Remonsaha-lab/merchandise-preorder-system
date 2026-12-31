import { googleConfig, googleMail } from "./google-mail.js";
import "dotenv/config";
import { createTransport } from "nodemailer";
import { z } from "zod";

async function checkMail() {
  const config = googleConfig();
  if (config) {
    const remaining = await googleMail(config, { type: "check" });
    console.log(
      "Apps Script verified. Remaining email recipients today: " +
        remaining +
        ". No message sent.",
    );
    return;
  }
  const { SMTP_URL, MAIL_FROM } = process.env;
  if (!SMTP_URL || !MAIL_FROM) {
    console.error(
      "Inbox delivery is off. Run npm run mail:google or set SMTP_URL and MAIL_FROM in backend/.env, then restart the backend.",
    );
    process.exitCode = 1;
    return;
  }
  try {
    if (!["smtp:", "smtps:"].includes(new URL(SMTP_URL).protocol))
      throw Error();
    z.string()
      .email()
      .parse(MAIL_FROM.match(/<([^<>]+)>$/)?.[1] ?? MAIL_FROM);
  } catch {
    console.error("Check the SMTP URL and sender email format.");
    process.exitCode = 1;
    return;
  }
  const transport = createTransport(SMTP_URL);
  try {
    await transport.verify();
    console.log(
      "SMTP connection verified. No message sent. Verify sender authorization and inbox delivery with a new registration.",
    );
  } catch (e) {
    const code = (e as { code?: string }).code;
    console.error(
      code === "EAUTH"
        ? "SMTP authentication failed. Check the sender credentials."
        : "SMTP connection failed. Check the server, port, TLS and network.",
    );
    process.exitCode = 1;
  } finally {
    transport.close();
  }
}
void checkMail().catch(() => {
  console.error(
    "Google mail check failed. Check deployment access, secret and authorization.",
  );
  process.exitCode = 1;
});
