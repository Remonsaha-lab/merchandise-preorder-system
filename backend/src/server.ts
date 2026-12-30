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
