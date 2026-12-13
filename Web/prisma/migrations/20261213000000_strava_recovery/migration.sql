ALTER TABLE "User"
    ADD COLUMN "fitnessDirtyFrom" TIMESTAMP(3),
    ADD COLUMN "stravaRetryAt" TIMESTAMP(3),
    ADD COLUMN "stravaSyncAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "StravaWebhookJob" ADD COLUMN "unavailableAttempts" INTEGER NOT NULL DEFAULT 0;
