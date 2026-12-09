-- AlterTable
ALTER TABLE "Activity" ADD COLUMN "locationLabel" TEXT;

-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN "metadata" JSONB;
