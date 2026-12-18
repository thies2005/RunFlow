ALTER TABLE "MobileActivityReceipt" ADD COLUMN "payloadHash" TEXT;

CREATE TABLE "MobileStravaPkce" (
    "stateHash" TEXT PRIMARY KEY,
    "codeChallenge" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "MobileStravaPkce_expiresAt_idx" ON "MobileStravaPkce"("expiresAt");
