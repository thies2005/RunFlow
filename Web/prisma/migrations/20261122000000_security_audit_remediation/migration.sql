-- Security audit remediation (RF-15, RF-19, RF-21, HN-1)

-- RF-15: Scope user-created FoodItem records by optional userId
ALTER TABLE "FoodItem" ADD COLUMN IF NOT EXISTS "userId" TEXT;
CREATE INDEX IF NOT EXISTS "FoodItem_userId_idx" ON "FoodItem"("userId");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'FoodItem_userId_fkey'
  ) THEN
    ALTER TABLE "FoodItem"
      ADD CONSTRAINT "FoodItem_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RF-21: Scope Goal import idempotency keys per user instead of globally
DROP INDEX IF EXISTS "Goal_importKey_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Goal_userId_importKey_key" ON "Goal"("userId", "importKey");

-- HN-1: Family tracking for MCP OAuth refresh token replay revocation
ALTER TABLE "McpOAuthToken" ADD COLUMN IF NOT EXISTS "familyId" TEXT;
CREATE INDEX IF NOT EXISTS "McpOAuthToken_familyId_idx" ON "McpOAuthToken"("familyId");

-- RF-19: Stateful single-use mobile refresh tokens with family revocation
CREATE TABLE IF NOT EXISTS "MobileRefreshToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MobileRefreshToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MobileRefreshToken_tokenHash_key" ON "MobileRefreshToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "MobileRefreshToken_userId_idx" ON "MobileRefreshToken"("userId");
CREATE INDEX IF NOT EXISTS "MobileRefreshToken_familyId_idx" ON "MobileRefreshToken"("familyId");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'MobileRefreshToken_userId_fkey'
  ) THEN
    ALTER TABLE "MobileRefreshToken"
      ADD CONSTRAINT "MobileRefreshToken_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
