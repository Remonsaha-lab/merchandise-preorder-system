import PDFDocument from "pdfkit";
import { createRequire } from "node:module";
import QRCode from "qrcode";
import {
  type Details,
  blocked,
  environment,
  formatTime,
  pickupToken,
} from "./fulfilment.js";
const require = createRequire(import.meta.url);
const navy = "#142949",
  teal = "#007D80",
  muted = "#516680";
const money = (n: number) =>
  "INR " + (n / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 });
export const qrOptions = {
  width: 512,
  margin: 4,
  errorCorrectionLevel: "M" as const,
};

export async function renderReceipt(o: Details) {
  const receipt = o.receipt!,
    payment = o.successfulPayment!;
  const token = pickupToken(o);
  const qr = token ? await QRCode.toBuffer(token, qrOptions) : null;
  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    info: { Title: receipt.receiptNumber, Author: "Campus Supply" },
  });
  const chunks: Buffer[] = [];
  const output = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (b) => chunks.push(b));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  for (const name of ["400Regular", "700Bold"])
    doc.registerFont(
      name.slice(0, 3),
      require.resolve(
        "@expo-google-fonts/noto-sans/" + name + "/NotoSans_" + name + ".ttf",
      ),
    );
  function text(
    s: string,
    x: number,
    y: number,
    width: number,
    size = 10,
    bold = false,
    color = navy,
    right = false,
  ) {
    doc
      .font(bold ? "700" : "400")
      .fontSize(size)
      .fillColor(color)
      .text(s.replace(/[\r\n]+/g, " "), x, y, {
        width,
        height: size * 1.6,
        ellipsis: true,
        align: right ? "right" : "left",
      });
  }
  function line(y: number) {
    doc.moveTo(38, y).lineTo(557, y).strokeColor("#D6E1ED").stroke();
  }
  function header() {
    doc.rect(0, 0, 596, 82).fill(navy);
    text("Campus Supply", 38, 23, 270, 21, true, "white");
    text(
      environment.toUpperCase() + "  /  TEST ONLY",
      295,
      30,
      262,
      11,
      true,
      "#8CE8D6",
      true,
    );
    text("Payment receipt", 38, 102, 280, 22, true);
    text(receipt.receiptNumber, 295, 111, 262, 11, true, teal, true);
    text(o.campaign.name, 38, 141, 265, 10, false, muted);
    text(
      formatTime(receipt.generatedAt),
      298,
      141,
      259,
      10,
      false,
      muted,
      true,
    );
    line(172);
  }
  function table(y: number) {
    doc.roundedRect(38, y, 519, 31, 5).fill("#EDF3FB");
    text("Merchandise", 49, y + 8, 180, 10, true);
    text("Qty", 243, y + 8, 34, 10, true, navy, true);
    text("Unit price", 282, y + 8, 116, 10, true, navy, true);
    text("Amount", 402, y + 8, 144, 10, true, navy, true);
    return y + 34;
  }
  function footer() {
    line(761);
    text(
      "Test receipt only. No money was charged. No physical merchandise is due.",
      38,
      774,
      519,
      10,
      true,
      muted,
    );
    text(
      "Event entry is free. This receipt covers merchandise only.",
      38,
      794,
      519,
      9,
      false,
      muted,
    );
  }
  header();
  text(o.customerName || "Customer", 38, 188, 250, 13, true);
  text(o.customerEmail || "", 38, 212, 255, 10, false, muted);
  text("Order " + o.orderNumber, 295, 188, 262, 11, true, navy, true);
  text(
    payment.provider + "  /  " + (payment.paymentMethod || "OTHER"),
    295,
    212,
    262,
    10,
    false,
    muted,
    true,
  );
  text(
    "Payment ID   " + payment.providerPaymentId,
    38,
    239,
    519,
    9,
    false,
    muted,
  );
  let y = table(273);
  for (const item of o.items) {
    if (y + 49 > 749) {
      footer();
      doc.addPage();
      header();
      y = table(192);
    }
    text(item.productName, 49, y + 4, 190, 11, true);
    text(item.color + "  /  " + item.size, 49, y + 22, 190, 9, false, muted);
    text(String(item.quantity), 243, y + 10, 34, 10, false, navy, true);
    text(money(item.unitPrice), 282, y + 10, 116, 10, false, navy, true);
    text(
      money(item.unitPrice * item.quantity),
      402,
      y + 10,
      144,
      10,
      true,
      navy,
      true,
    );
    y += 47;
    line(y);
  }
  if (y + 244 > 749) {
    footer();
    doc.addPage();
    header();
    y = 185;
  }
  text(
    o.paymentStatus === "REFUNDED" ? "Refunded (test)" : "Total paid (test)",
    38,
    y + 12,
    210,
    14,
    true,
  );
  text(money(receipt.amount), 253, y + 8, 304, 18, true, teal, true);
  y += 59;
  doc.roundedRect(38, y, 519, 174, 12).fill("#EFF6FC");
  if (qr) doc.image(qr, 397, y + 14, { width: 146 });
  text(
    qr ? "Single-use pickup pass" : blocked(o) || "Pass unavailable",
    56,
    y + 19,
    336,
    15,
    true,
  );
  text(
    qr
      ? "Show this code to a volunteer at the test counter."
      : "This copy has no active collection code.",
    56,
    y + 55,
    335,
  );
  text(
    qr
      ? "Keep the QR private. A copy can also be scanned."
      : "Check My orders for your current status.",
    56,
    y + 77,
    335,
  );
  text(
    o.collection?.collectedAt
      ? formatTime(o.collection.collectedAt)
      : "Staff must verify the order online.",
    56,
    y + 116,
    335,
    10,
    true,
    teal,
  );
  text("FOR PRACTICE ONLY", 56, y + 138, 330, 9, true, muted);
  footer();
  doc.end();
  return output;
}
