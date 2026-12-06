BEGIN;

ALTER TABLE "User" ADD COLUMN "trainingTimezone" TEXT;

ALTER TABLE "Goal"
    ADD COLUMN "planRevision" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "requireWorkoutRevisions" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "raceDateLocal" DATE,
    ADD COLUMN "planStartDateLocal" DATE,
    ADD CONSTRAINT "Goal_planRevision_nonnegative" CHECK ("planRevision" >= 0);

ALTER TABLE "Workout"
    ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "scheduledDateLocal" DATE,
    ADD CONSTRAINT "Workout_revision_nonnegative" CHECK ("revision" >= 0);

ALTER TABLE "PlanSnapshot"
    ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'plan',
    ADD COLUMN "actorId" TEXT,
    ADD COLUMN "requestKey" TEXT,
    ADD COLUMN "requestHash" TEXT,
    ADD COLUMN "editMetadata" JSONB,
    ADD COLUMN "result" JSONB;

CREATE UNIQUE INDEX "PlanSnapshot_actorId_requestKey_key"
    ON "PlanSnapshot" ("actorId", "requestKey");

-- These legacy TIMESTAMP WITHOUT TIME ZONE columns hold UTC wall times.
-- Casting directly preserves the date label regardless of session time zone.
-- Backfill before installing triggers so existing revisions start at zero.
UPDATE "Goal"
SET "raceDateLocal" = "raceDate"::date,
    "planStartDateLocal" = "planStartDate"::date
WHERE "raceDate" IS NOT NULL OR "planStartDate" IS NOT NULL;

UPDATE "Workout" SET "scheduledDateLocal" = "scheduledDate"::date;

-- Keep the Prisma input optional for legacy creates. The BEFORE trigger fills
-- it for every write, and the database enforces presence via this check.
ALTER TABLE "Workout" ADD CONSTRAINT "Workout_scheduledDateLocal_present"
    CHECK ("scheduledDateLocal" IS NOT NULL);

CREATE FUNCTION runflow_prepare_goal_revision()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    revision_floor INTEGER;
BEGIN
    NEW."raceDateLocal" := NEW."raceDate"::date;
    NEW."planStartDateLocal" := NEW."planStartDate"::date;

    IF TG_OP = 'INSERT' THEN
        NEW."planRevision" := 0;
        RETURN NEW;
    END IF;

    IF NEW."planRevision" IS DISTINCT FROM OLD."planRevision" OR
        (to_jsonb(NEW) - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'updatedAt')
    THEN
        IF NEW."planRevision" > OLD."planRevision" + 1 THEN
            -- An incoming workout can carry a higher revision across goals.
            -- Derive the floor from stored workouts, even if a writer supplied
            -- an arbitrary planRevision. Ordinary updates need no scan.
            SELECT max("revision") INTO revision_floor
            FROM "Workout" WHERE "goalId" = NEW."id";
        END IF;
        NEW."planRevision" := greatest(OLD."planRevision" + 1, revision_floor);
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER runflow_goal_before_write
BEFORE INSERT OR UPDATE ON "Goal"
FOR EACH ROW EXECUTE FUNCTION runflow_prepare_goal_revision();

CREATE FUNCTION runflow_prepare_workout_revision()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    NEW."scheduledDateLocal" := NEW."scheduledDate"::date;

    IF TG_OP = 'INSERT' THEN
        -- Seed from the plan's revision so a legacy restore that reuses a
        -- workout ID cannot also reuse the old workout's revision.
        SELECT "planRevision" INTO NEW."revision"
        FROM "Goal" WHERE "id" = NEW."goalId" FOR NO KEY UPDATE;
        NEW."revision" := coalesce(NEW."revision", 0);
    ELSE
        -- An old full-state edit can carry a stale date. Keep the date lock
        -- effective for writers that bypass the revisioned route, too.
        IF NEW."scheduledDateLocal" IS DISTINCT FROM OLD."scheduledDateLocal" AND
            current_setting('runflow.revisioned_workout_id', true) IS DISTINCT FROM OLD."id" AND
            EXISTS (
                SELECT 1 FROM "Goal"
                WHERE "id" IN (OLD."goalId", NEW."goalId") AND "requireWorkoutRevisions"
            )
        THEN
            RAISE EXCEPTION 'This plan requires a revision-checked workout date edit'
                USING ERRCODE = '23514', CONSTRAINT = 'Workout_schedule_revision_required';
        END IF;
        NEW."revision" := OLD."revision" + 1;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER runflow_workout_before_write
BEFORE INSERT OR UPDATE ON "Workout"
FOR EACH ROW EXECUTE FUNCTION runflow_prepare_workout_revision();

CREATE FUNCTION runflow_advance_workout_goals()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    change RECORD;
BEGIN
    -- Batch writes advance each owning goal once per statement in goal-ID
    -- order. Cascaded deletes simply skip goals that have already been deleted.
    IF TG_OP = 'UPDATE' THEN
        FOR change IN
            SELECT goal_id, max(revision) AS revision
            FROM (
                SELECT "goalId" AS goal_id, "revision" AS revision FROM new_workouts
                UNION ALL
                SELECT "goalId", NULL::integer FROM old_workouts
            ) AS affected
            GROUP BY goal_id ORDER BY goal_id
        LOOP
            UPDATE "Goal"
            SET "planRevision" = greatest("planRevision" + 1, change.revision)
            WHERE "id" = change.goal_id;
        END LOOP;
    ELSE
        FOR change IN SELECT DISTINCT "goalId" FROM changed_workouts ORDER BY "goalId"
        LOOP
            UPDATE "Goal" SET "planRevision" = "planRevision" + 1
            WHERE "id" = change."goalId";
        END LOOP;
    END IF;

    RETURN NULL;
END;
$$;

CREATE TRIGGER runflow_workout_after_insert
AFTER INSERT ON "Workout" REFERENCING NEW TABLE AS changed_workouts
FOR EACH STATEMENT EXECUTE FUNCTION runflow_advance_workout_goals();

CREATE TRIGGER runflow_workout_after_update
AFTER UPDATE ON "Workout" REFERENCING OLD TABLE AS old_workouts NEW TABLE AS new_workouts
FOR EACH STATEMENT EXECUTE FUNCTION runflow_advance_workout_goals();

CREATE TRIGGER runflow_workout_after_delete
AFTER DELETE ON "Workout" REFERENCING OLD TABLE AS changed_workouts
FOR EACH STATEMENT EXECUTE FUNCTION runflow_advance_workout_goals();

COMMIT;
