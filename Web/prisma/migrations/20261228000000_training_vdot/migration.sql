ALTER TABLE "User"
    ADD COLUMN "manualVdot" DOUBLE PRECISION,
    ADD COLUMN "autoEstimateVdot" BOOLEAN NOT NULL DEFAULT true,
    ADD CONSTRAINT "User_manualVdot_range" CHECK ("manualVdot" BETWEEN 20 AND 85);
