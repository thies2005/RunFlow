-- CreateTable
CREATE TABLE "DeletedStravaActivity" (
    "userId" TEXT NOT NULL,
    "stravaId" BIGINT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeletedStravaActivity_pkey" PRIMARY KEY ("userId","stravaId")
);

-- CreateIndex
CREATE INDEX "DeletedStravaActivity_userId_deletedAt_idx" ON "DeletedStravaActivity"("userId", "deletedAt");

-- AddForeignKey
ALTER TABLE "DeletedStravaActivity" ADD CONSTRAINT "DeletedStravaActivity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
