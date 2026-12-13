CREATE TABLE "MobileActivityReceipt" (
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key" TEXT NOT NULL,
  "activityId" TEXT REFERENCES "Activity"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "createdHere" BOOLEAN NOT NULL,
  PRIMARY KEY ("userId", "key")
);
CREATE INDEX "MobileActivityReceipt_activityId_idx" ON "MobileActivityReceipt"("activityId");
