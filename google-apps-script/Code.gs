// Campus Supply · paste this entire file into a standalone Apps Script project.
// Run initialize once from the editor. Never paste a key into this file.
function initialize() {
  const settings = PropertiesService.getScriptProperties();
  if (!settings.getProperty("CAMPUS_SECRET")) {
    const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
    settings.setProperty("CAMPUS_SECRET", key);
  }
  console.log("Ready. Remaining email recipients today: " + MailApp.getRemainingDailyQuota());
}

function reply_(result) {
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function validSignature_(payload, signature, key) {
  if (!key || typeof signature !== "string" || signature.length !== 44) return false;
  const expected = Utilities.base64Encode(
    Utilities.computeHmacSha256Signature(payload, key, Utilities.Charset.UTF_8)
  );
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return difference === 0;
}

// Keep a short replay window across concurrent web app executions.
function claim_(id) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return false;
  try {
    const settings = PropertiesService.getScriptProperties();
    const now = Date.now();
    const recent = JSON.parse(settings.getProperty("RECENT_IDS") || "{}");
    for (const key of Object.keys(recent)) {
      if (recent[key] < now) delete recent[key];
    }
    if (recent[id] || Object.keys(recent).length >= 140) return false;
    recent[id] = now + 130000;
    settings.setProperty("RECENT_IDS", JSON.stringify(recent));
    return true;
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  const denied = {ok: false, error: "denied"};
  try {
    if (!e || !e.postData || e.postData.contents.length > 2048) return reply_(denied);
    const request = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty("CAMPUS_SECRET");
    if (typeof request.payload !== "string" ||
        !validSignature_(request.payload, request.signature, secret)) return reply_(denied);
    const data = JSON.parse(request.payload);
    if (!Number.isSafeInteger(data.time) || Math.abs(Date.now() - data.time) > 60000 ||
        !/^[a-f0-9]{32}$/.test(data.id)) return reply_(denied);
    const remaining = MailApp.getRemainingDailyQuota();
    if (data.type === "check") return reply_({ok: true, id: data.id, remaining: remaining});
    if (data.type !== "verify" || typeof data.to !== "string" || data.to.length > 254 ||
        !/^[^\s,;@<>]+@[^\s,;@<>]+\.[^\s,;@<>]+$/.test(data.to) ||
        typeof data.code !== "string" || !/^[0-9]{6}$/.test(data.code)) return reply_(denied);
    if (remaining < 1) return reply_({ok: false, error: "quota"});
    if (!claim_(data.id)) return reply_(denied);
    const note = "Enter this code on the Campus Supply registration page within 10 minutes. Never share it. If you did not request this, ignore this message.";
    MailApp.sendEmail({
      to: data.to,
      name: "Campus Supply",
      subject: "Your Campus Supply verification code",
      body: "Your verification code is " + data.code + ".\n\n" + note,
      htmlBody: '<div style="font:16px Arial;color:#16345a;max-width:460px;padding:24px">' +
        '<b>Campus Supply</b><h2>Verify your email</h2>' +
        '<p style="font-size:32px;font-weight:bold;letter-spacing:6px;background:#eff7ff;padding:16px">' +
        data.code + '</p><p>' + note + '</p></div>'
    });
    return reply_({ok: true, id: data.id});
  } catch (_) {
    return reply_({ok: false, error: "delivery"});
  }
}
