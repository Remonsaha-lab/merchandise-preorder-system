ALTER TABLE "auth_tokens" ADD COLUMN "resendAt" TIMESTAMPTZ(3);
UPDATE "auth_tokens" SET "resendAt" = "expiresAt" - INTERVAL '9 minutes'
WHERE purpose = 'VERIFY' AND "codeHash" IS NOT NULL AND "usedAt" IS NULL;
