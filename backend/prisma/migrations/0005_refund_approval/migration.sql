-- AlterEnum
ALTER TYPE "RefundState" ADD VALUE 'REJECTED';

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "checkedAt" TIMESTAMPTZ(3),
ADD COLUMN     "decidedAt" TIMESTAMPTZ(3),
ADD COLUMN     "decisionNote" TEXT,
ADD COLUMN     "providerStatus" TEXT,
ALTER COLUMN "approvedById" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "refunds_status_checkedAt_idx" ON "refunds"("status", "checkedAt");
CREATE UNIQUE INDEX one_full_refund_per_payment ON refunds ("paymentId") WHERE status IN ('REQUESTED','PROCESSING','SUCCESS');
