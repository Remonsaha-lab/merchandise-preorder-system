-- CreateEnum
CREATE TYPE "GatewayState" AS ENUM ('CREATING', 'READY', 'UNCERTAIN', 'FAILED');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "paymentReviewRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "successfulPaymentId" UUID;

-- AlterTable
ALTER TABLE "gateway_orders" ADD COLUMN     "checkoutSession" TEXT,
ADD COLUMN     "creationStatus" "GatewayState" NOT NULL DEFAULT 'READY',
ADD COLUMN     "environment" TEXT NOT NULL DEFAULT 'fixture',
ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "lastCheckedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "capturedAt" TIMESTAMPTZ(3),
ADD COLUMN     "failureCode" TEXT,
ADD COLUMN     "isDuplicate" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "webhook_events" ADD COLUMN     "nextRetryAt" TIMESTAMPTZ(3),
ADD COLUMN     "payloadHash" TEXT,
ADD COLUMN     "retryCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "payment_discrepancies" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "paymentId" UUID,
    "fingerprint" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(3),
    "resolvedBy" UUID,

    CONSTRAINT "payment_discrepancies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_discrepancies_fingerprint_key" ON "payment_discrepancies"("fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "orders_successfulPaymentId_key" ON "orders"("successfulPaymentId");

-- CreateIndex
CREATE INDEX "gateway_orders_environment_lastCheckedAt_idx" ON "gateway_orders"("environment", "lastCheckedAt");

-- CreateIndex
CREATE INDEX "webhook_events_processingStatus_nextRetryAt_idx" ON "webhook_events"("processingStatus", "nextRetryAt");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_successfulPaymentId_fkey" FOREIGN KEY ("successfulPaymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_discrepancies" ADD CONSTRAINT "payment_discrepancies_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_discrepancies" ADD CONSTRAINT "payment_discrepancies_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX one_checkout_per_order ON gateway_orders ("orderId") WHERE environment IN ('test','simulate');
