ALTER TABLE "Workout" ADD COLUMN "adaptationType" TEXT;

-- Backfill the denormalized adaptation marker from accepted history. A row is
-- populated only when exactly one accepted REDUCE/RESCHEDULE adaptation exists
-- for it and the workout's current type and targets still equal that
-- adaptation's values; an edited workout, a rejected or unknown adaptation, or
-- conflicting history leaves the column NULL. Only NULL rows are written, so
-- re-running the statement changes nothing.
UPDATE "Workout" AS w
SET "adaptationType" = accepted."adaptationType"
FROM (
    SELECT h."userId",
           h."originalWorkoutId",
           min(h."adaptationType") AS "adaptationType",
           min(h."adaptedType") AS "adaptedType",
           min(h."adaptedTargetDistance") AS "adaptedTargetDistance",
           min(h."adaptedTargetDuration") AS "adaptedTargetDuration",
           min(h."adaptedTargetPace") AS "adaptedTargetPace"
    FROM "adapted_workouts" h
    WHERE h."isAccepted" = true
      AND h."adaptationType" IN ('REDUCE', 'RESCHEDULE')
    GROUP BY h."userId", h."originalWorkoutId"
    HAVING count(*) = 1
) AS accepted
JOIN "Goal" AS g ON g."userId" = accepted."userId"
WHERE w."adaptationType" IS NULL
  AND w."goalId" = g.id
  AND w.id = accepted."originalWorkoutId"
  AND w."workoutType"::text = accepted."adaptedType"
  AND w."targetDistance" IS NOT DISTINCT FROM accepted."adaptedTargetDistance"
  AND w."targetDuration" IS NOT DISTINCT FROM accepted."adaptedTargetDuration"
  AND w."targetPace" IS NOT DISTINCT FROM accepted."adaptedTargetPace";

CREATE TABLE "PlanImportRequest" (
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "goalId" TEXT NOT NULL,

    CONSTRAINT "PlanImportRequest_pkey" PRIMARY KEY ("userId", "key")
);

CREATE INDEX "PlanImportRequest_goalId_idx" ON "PlanImportRequest"("goalId");

ALTER TABLE "PlanImportRequest" ADD CONSTRAINT "PlanImportRequest_goalId_fkey"
    FOREIGN KEY ("goalId") REFERENCES "Goal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
