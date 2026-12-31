import { pollRefunds } from "./payments/refundLedger.js";
import { reconcile } from "./payments/ledger.js";
import { app } from "./app.js";
import { z } from "zod";
app.listen(
  z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.PORT ?? 5000),
  "127.0.0.1",
);
setInterval(
  () => reconcile().catch(() => console.warn("Payment checks deferred")),
  30000,
).unref();
setInterval(
  () => pollRefunds().catch(() => console.warn("Refund checks deferred")),
  30000,
).unref();
