import "dotenv/config";
import express from "express";
import helmet from "helmet";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";
const db = new PrismaClient();
const app = express();
app.use(helmet());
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
app.use(
  (
    _error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    res.status(503).json({ error: "Service unavailable" });
  },
);
app.listen(
  z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.PORT ?? 5000),
  "127.0.0.1",
);
