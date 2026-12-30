import "dotenv/config";
import { PrismaClient, type PayState } from "@prisma/client";
import { randomUUID, randomBytes } from "node:crypto";
const db = new PrismaClient();
const products = [
  ["Summit Hoodie", "Hoodies", "Denim blue", 1499],
  ["Ridge Tee", "T-shirts", "Ivory", 699],
  ["Bloom Tote", "Accessories", "Forest green", 449],
  ["North Cap", "Accessories", "Burgundy", 499],
  ["Orbit Tee", "T-shirts", "Washed black", 749],
  ["Nova Crewneck", "Sweatshirts", "Lilac", 1199],
] as const;

async function seed() {
  if (process.env.NODE_ENV === "production")
    throw Error("Fixtures are for local development only");
  await db.$transaction(
    async (tx) => {
      const id = "00000000-0000-4000-8000-000000000001";
      if (await tx.campaign.findUnique({ where: { id } })) return;
      await tx.campaign.create({
        data: {
          id,
          name: "Campus collection",
          status: "OPEN",
          opensAt: new Date(Date.now() - 86400000),
          closesAt: new Date(Date.now() + 30 * 86400000),
        },
      });
      const variants = [];
      for (const [tile, [name, category, color, price]] of products.entries()) {
        const product = await tx.product.create({
          data: {
            name,
            category,
            basePrice: price * 100,
            campaignId: id,
            description: color,
            tile,
            imageUrl: "/collection.png",
          },
        });
        for (const size of category === "Accessories"
          ? ["One size"]
          : ["S", "M", "L", "XL", "XXL"]) {
          const variant = await tx.variant.create({
            data: {
              size,
              color,
              productId: product.id,
              sku: "DEMO-" + tile + "-" + size,
            },
          });
          variants.push({ ...variant, name, unitPrice: product.basePrice });
        }
      }
      const people = [];
      for (let i = 0; i < 14; i++)
        people.push(
          await tx.user.create({
            data: {
              fullName: "Demo " + i,
              email: "demo" + i + "@example.invalid",
              role: i === 0 ? "ADMIN" : i < 4 ? "VOLUNTEER" : "CUSTOMER",
            },
          }),
        );
      for (let i = 0; i < 13; i++) {
        const state: PayState =
          i < 8 ? "PAID" : i < 10 ? "FAILED" : i < 12 ? "PENDING" : "REFUNDED";
        const collected = i < 3,
          paid = i < 8 || i === 12;
        const v = variants[i],
          amount = v.unitPrice,
          now = new Date();
        const order = await tx.order.create({
          data: {
            orderNumber: "DEMO-" + i,
            campaignId: id,
            userId: people[4 + (i % 10)].id,
            checkoutKey: randomUUID(),
            paymentStatus: state,
            totalAmount: amount,
            paidAt: paid ? now : null,
            orderStatus: collected
              ? "COMPLETED"
              : state === "REFUNDED"
                ? "CANCELLED"
                : paid
                  ? "CONFIRMED"
                  : "OPEN",
            items: {
              create: {
                productName: v.name,
                variantId: v.id,
                size: v.size,
                color: v.color,
                quantity: 1,
                unitPrice: amount,
              },
            },
          },
        });
        const provider = i % 2 ? "CASHFREE" : "RAZORPAY";
        const status = paid ? "SUCCESS" : i < 10 ? "FAILED" : "PENDING";
        const gateway = await tx.gatewayOrder.create({
          data: {
            orderId: order.id,
            amount,
            provider,
            status,
            gatewayOrderId: "demo-order-" + i,
            idempotencyKey: randomUUID(),
          },
        });
        const payment = await tx.payment.create({
          data: {
            gatewayOrderId: gateway.id,
            amount,
            provider,
            status,
            paymentMethod: "UPI",
            providerPaymentId: "demo-pay-" + i,
            verifiedAt: paid ? now : null,
          },
        });
        if (!paid) continue;
        await tx.webhookEvent.create({
          data: {
            provider,
            eventKey: "fixture-" + i,
            paymentId: payment.id,
            eventType: "demo.success",
            payload: { demo: true },
            processingStatus: "PROCESSED",
            processedAt: now,
          },
        });
        await tx.receipt.create({
          data: {
            orderId: order.id,
            paymentId: payment.id,
            amount,
            receiptNumber: "DEMO-R-" + i,
          },
        });
        await tx.collection.create({
          data: {
            orderId: order.id,
            tokenHash: randomBytes(32).toString("hex"),
            status: collected ? "COLLECTED" : i === 12 ? "REVOKED" : "READY",
            collectedAt: collected ? now : null,
            collectedById: collected ? people[i + 1].id : null,
            revokedAt: i === 12 ? now : null,
          },
        });
        if (collected)
          await tx.auditLog.create({
            data: {
              userId: people[i + 1].id,
              action: "ORDER_COLLECTED",
              entityType: "Order",
              entityId: order.id,
            },
          });
        if (i === 12)
          await tx.refund.create({
            data: {
              paymentId: payment.id,
              providerRefundId: "demo-refund",
              idempotencyKey: randomUUID(),
              amount,
              reason: "Fixture",
              status: "SUCCESS",
              approvedById: people[0].id,
              processedAt: now,
            },
          });
      }
    },
    { timeout: 20000 },
  );
}
seed().finally(() => db.$disconnect());
