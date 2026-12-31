import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Writable } from "node:stream";
import { writeFile, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { settings, googleMail, file } from "./google-mail.js";
async function setup() {
  if (!stdin.isTTY || !stdout.isTTY)
    throw Error("Use an interactive terminal.");
  let hidden = false;
  const output = new Writable({
    write(chunk, _, done) {
      if (!hidden) stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({
    input: stdin,
    output,
    terminal: true,
    historySize: 0,
  });
  rl.on("SIGINT", () => rl.close());
  try {
    console.log("Campus Supply · Google Apps Script (see docs/google-mail.md)");
    const url = await rl.question("Deployed web app URL ending in /exec > ");
    stdout.write("CAMPUS_SECRET from Script Properties (hidden) > ");
    hidden = true;
    const key = await rl.question("");
    hidden = false;
    console.log();
    const config = settings.safeParse({
      CAMPUS_SCRIPT_URL: url,
      CAMPUS_SECRET: key,
    });
    if (!config.success) {
      console.error(
        "Check the /exec URL and 64-character secret. Nothing saved.",
      );
      process.exitCode = 1;
      return;
    }
    const remaining = await googleMail(config.data, { type: "check" });
    if (typeof remaining !== "number") throw Error();
    const tmp = file + "." + randomUUID();
    try {
      await writeFile(
        tmp,
        "CAMPUS_SCRIPT_URL=" +
          config.data.CAMPUS_SCRIPT_URL +
          "\nCAMPUS_SECRET=" +
          config.data.CAMPUS_SECRET +
          "\n",
        { flag: "wx", mode: 0o600 },
      );
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
    console.log(
      "Google connection verified. Remaining recipients today: " +
        remaining +
        ". Saved to backend/.env.google. No email sent by setup.",
    );
  } finally {
    rl.close();
  }
}
setup().catch(() => {
  console.error(
    "Setup failed. Check web app access (Anyone), deployment version, authorization, secret, connection and file permissions.",
  );
  process.exitCode = 1;
});
