-- AlterTable Activity: decouple from Strava-only lock-in and add gear/RPE/feel
ALTER TABLE "Activity" ALTER COLUMN "stravaId" DROP NOT NULL;
ALTER TABLE "Activity" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'STRAVA';
ALTER TABLE "Activity" ADD COLUMN "externalId" TEXT;
ALTER TABLE "Activity" ADD COLUMN "gearId" TEXT;
ALTER TABLE "Activity" ADD COLUMN "actualRpe" INTEGER;
ALTER TABLE "Activity" ADD COLUMN "feel" TEXT;

-- AlterTable Lap: add HR, watts, and speed for interval compliance
ALTER TABLE "Lap" ADD COLUMN "averageHr" DOUBLE PRECISION;
ALTER TABLE "Lap" ADD COLUMN "averageWatts" DOUBLE PRECISION;
ALTER TABLE "Lap" ADD COLUMN "averageSpeed" DOUBLE PRECISION;

-- CreateTable Gear
CREATE TABLE "Gear" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "externalId" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'SHOE',
    "brand" TEXT,
    "model" TEXT,
    "initialDistanceMeters" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "maxDistanceMeters" DOUBLE PRECISION,
    "purchasePrice" DOUBLE PRECISION,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "isRetired" BOOLEAN NOT NULL DEFAULT false,
    "retiredAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Gear_pkey" PRIMARY KEY ("id")
);

-- CreateTable GearComponent
CREATE TABLE "GearComponent" (
    "id" TEXT NOT NULL,
    "gearId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'OTHER',
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "installedDistanceMeters" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "maxDistanceMeters" DOUBLE PRECISION,
    "isRetired" BOOLEAN NOT NULL DEFAULT false,
    "retiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GearComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable CalendarStatusTag
CREATE TABLE "CalendarStatusTag" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "affectedSports" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "volumeReductionPct" INTEGER NOT NULL DEFAULT 100,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarStatusTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable SyncConnection
CREATE TABLE "SyncConnection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalAthleteId" TEXT,
    "encryptedApiKey" TEXT,
    "encryptedAccessToken" TEXT,
    "encryptedRefreshToken" TEXT,
    "expiresAt" TIMESTAMP(3),
    "autoPushWorkouts" BOOLEAN NOT NULL DEFAULT true,
    "autoPullActivities" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncConnection_pkey" PRIMARY KEY ("id")
);

-- Indexes & Foreign Keys
CREATE INDEX "Activity_userId_gearId_idx" ON "Activity"("userId", "gearId");
CREATE UNIQUE INDEX "Activity_userId_source_externalId_key" ON "Activity"("userId", "source", "externalId");

CREATE UNIQUE INDEX "Gear_userId_externalId_key" ON "Gear"("userId", "externalId");
CREATE INDEX "Gear_userId_type_isRetired_idx" ON "Gear"("userId", "type", "isRetired");

CREATE INDEX "GearComponent_gearId_idx" ON "GearComponent"("gearId");

CREATE INDEX "CalendarStatusTag_userId_startDate_endDate_idx" ON "CalendarStatusTag"("userId", "startDate", "endDate");

CREATE UNIQUE INDEX "SyncConnection_userId_provider_key" ON "SyncConnection"("userId", "provider");
CREATE INDEX "SyncConnection_userId_idx" ON "SyncConnection"("userId");

ALTER TABLE "Activity" ADD CONSTRAINT "Activity_gearId_fkey" FOREIGN KEY ("gearId") REFERENCES "Gear"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Gear" ADD CONSTRAINT "Gear_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GearComponent" ADD CONSTRAINT "GearComponent_gearId_fkey" FOREIGN KEY ("gearId") REFERENCES "Gear"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CalendarStatusTag" ADD CONSTRAINT "CalendarStatusTag_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SyncConnection" ADD CONSTRAINT "SyncConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill legacy Activity source and externalId values
UPDATE "Activity" SET "externalId" = "stravaId"::text WHERE "stravaId" IS NOT NULL AND "stravaId" > 0 AND "externalId" IS NULL;
UPDATE "Activity" SET "source" = 'MANUAL' WHERE "stravaId" IS NOT NULL AND "stravaId" < 0 AND "source" = 'STRAVA';
