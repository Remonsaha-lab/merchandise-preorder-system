import { refunds } from "./refunds.js";
import { pickup } from "./pickup.js";
import { hooks, payments, adminPayments } from "./payments/routes.js";
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import { Prisma } from "@prisma/client";
import { db, origin, Problem, production } from "./core.js";
import { auth, authenticated } from "./auth.js";
import { shop } from "./shop.js";
import cookies from "cookie-parser";
import { z } from "zod";

export const app = express();
app.use(helmet());
app.use("/api/webhooks", hooks);
app.use(
  cookies(),
  (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD"].includes(req.method)) {
      const allowed = [
        origin,
        ...(production ? [] : ["http://localhost:5173"]),
      ];
      if (
        !allowed.includes(req.get("Origin") || "") ||
        req.get("X-Campus") !== "1" ||
        !req.is("application/json")
      ) {
        res.status(403).json({ error: "Untrusted request." });
        return;
      }
    }
    next();
  },
  express.json({ limit: "32kb" }),
);
app.use("/api/auth", auth);
app.get("/api/health", async (_req, res) => {
  await db.$queryRaw`SELECT 1`;
  res.json({ status: "ok", database: "connected" });
});
app.get("/api/products", async (_req, res) => {
  const now = new Date();
  const campaign = await db.campaign.findFirst({
    where: { status: "OPEN", opensAt: { lte: now }, closesAt: { gt: now } },
    orderBy: { closesAt: "asc" },
    select: {
      id: true,
      name: true,
      closesAt: true,
      products: {
        where: { isActive: true, variants: { some: { isActive: true } } },
        orderBy: { tile: "asc" },
        select: {
          id: true,
          name: true,
          category: true,
          basePrice: true,
          imageUrl: true,
          tile: true,
          variants: {
            where: { isActive: true },
            orderBy: { sku: "asc" },
            select: { id: true, size: true, color: true, priceOverride: true },
          },
        },
      },
    },
  });
  res.json(campaign);
});

app.use("/api", authenticated);
app.use("/api/payments", payments);
app.use("/api", refunds);
app.use("/api/admin", adminPayments);
app.use("/api", pickup);
app.use("/api", shop);
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (err instanceof Problem)
      res.status(err.status).json({ error: err.message });
    else if (err instanceof z.ZodError)
      res.status(400).json({ error: err.issues[0].message });
    else if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      ["P2002", "P2025", "P2034"].includes(err.code)
    )
      res.status(409).json({ error: "Data changed. Refresh and retry." });
    else if (err instanceof SyntaxError)
      res.status(400).json({ error: "Invalid JSON." });
    else {
      console.error("API error", err instanceof Error ? err.name : "unknown");
      res.status(503).json({ error: "Service unavailable. Please retry." });
    }
  },
);
