import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { PlanPhase, WorkoutType } from '@/generated/prisma/enums';
import { dateLabel, serializeWorkoutDates } from '@/lib/api/workoutSerializer';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

const revisions = {
    expectedPlanRevision: z.number().int().min(0).max(2_147_483_647),
    expectedWorkoutRevision: z.number().int().min(0).max(2_147_483_647),
};
const dateOnlySchema = z.iso.date().refine(date => !date.startsWith('0000-'));
const moveSchema = z.strictObject({
    ...revisions,
    scheduledDate: dateOnlySchema,
});
const undoSchema = z.strictObject({ ...revisions, undoSnapshotId: z.string().min(1).max(128) });
const updateSchema = z.strictObject({
    ...revisions,
    scheduledDate: dateOnlySchema.optional(),
    workoutType: z.enum(WorkoutType).optional(),
    description: z.string().optional(),
    displayDesc: z.string().nullish(),
    phase: z.enum(PlanPhase).optional(),
    order: z.number().int().optional(),
    notes: z.string().nullish(),
    targetDistance: z.number().finite().nullish(),
    targetDuration: z.number().int().nullish(),
    targetPace: z.number().finite().nullish(),
    targetPaceMinSecondsPerKm: z.number().finite().nullish(),
    targetPaceMaxSecondsPerKm: z.number().finite().nullish(),
    targetPaceZoneLabel: z.string().nullish(),
    targetHrZone: z.number().int().nullish(),
    targetHrMinBpm: z.number().int().nullish(),
    targetHrMaxBpm: z.number().int().nullish(),
    targetHrZoneLabel: z.string().nullish(),
    targetPowerWatts: z.number().int().nullish(),
    targetPowerMinWatts: z.number().int().nullish(),
    targetPowerMaxWatts: z.number().int().nullish(),
    targetPowerZone: z.number().int().nullish(),
    targetFtpPercent: z.number().int().nullish(),
    targetCadenceRpm: z.number().int().nullish(),
    targetRpe: z.number().int().nullish(),
    intensityZone: z.string().nullish(),
    plannedTss: z.number().finite().nullish(),
    sport: z.string().optional(),
    isCompleted: z.boolean().optional(),
    completedAt: z.iso.datetime().nullish(),
    linkedActivityId: z.string().nullish(),
    customName: z.string().nullish(),
    color: z.string().nullish(),
    structuredSteps: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]).nullish(),
    adaptationType: z.enum(['REDUCE', 'RESCHEDULE']).nullish(),
    originalType: z.enum(WorkoutType).nullish(),
}).refine(
    data => Object.keys(data).some(k => k !== 'expectedPlanRevision' && k !== 'expectedWorkoutRevision'),
    { message: 'At least one editable workout field is required' },
);
const editSchema = z.union([moveSchema, undoSchema, updateSchema]);
const beforeDateSchema = z.array(z.object({ id: z.string(), scheduledDate: z.iso.datetime() })).length(1);
const moveMetadataSchema = z.object({
    kind: z.literal('move'),
    workoutId: z.string(),
    resultWorkoutRevision: z.number().int(),
    resultScheduledDate: z.iso.date(),
});

const targetedSnapshotScope = 'workout_move';
const targetedEditSnapshotScope = 'workout_edit';

export function revisionedMoveAvailable(goal: { requireWorkoutRevisions?: boolean }) {
    return goal.requireWorkoutRevisions === true && process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE !== 'false';
}

export function revisionedEditAvailable(goal: { requireWorkoutRevisions?: boolean }) {
    return goal.requireWorkoutRevisions === true || process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE === 'true';
}

export function goalScheduleFields(goal: {
    raceDateLocal?: Date | null;
    planStartDateLocal?: Date | null;
    requireWorkoutRevisions?: boolean;
}) {
    return {
        raceDateLocal: goal.raceDateLocal ? dateLabel(goal.raceDateLocal) : null,
        planStartDateLocal: goal.planStartDateLocal ? dateLabel(goal.planStartDateLocal) : null,
        revisionedMoveAvailable: revisionedMoveAvailable(goal),
    };
}

export function isRevisionedWorkoutEdit(body: object) {
    return 'expectedPlanRevision' in body || 'expectedWorkoutRevision' in body || 'undoSnapshotId' in body;
}

export const revisionRequired = {
    error: 'REVISION_REQUIRED',
    resolution: 'UPDATE_CLIENT_AND_REVIEW',
} as const;

/** A revisionless writer found an enrolled plan under the Goal lock. Routes answer it with `revisionRequired` (428). */
export class WorkoutRevisionRequiredError extends Error {
    constructor() {
        super('This plan requires revision-checked workout edits');
        this.name = 'WorkoutRevisionRequiredError';
    }
}

/**
 * Locks the owning Goal row with the move's row lock (FOR NO KEY UPDATE) and
 * reports whether the plan is enrolled in the revisioned editing contract.
 *
 * Call it as the first statement of a write transaction: every Workout write
 * that follows then keeps the Goal-before-Workout order, and a revisionless
 * writer can refuse an enrolled plan before it snapshots or mutates anything.
 * Returns null when no matching goal exists.
 */
export async function lockGoalForWorkoutWrite(
    db: Prisma.TransactionClient,
    goalId: string,
    { userId, includeDeleted = false }: { userId?: string; includeDeleted?: boolean } = {},
): Promise<{ requireWorkoutRevisions: boolean } | null> {
    const rows = await db.$queryRaw<{ requireWorkoutRevisions: boolean }[]>`
        SELECT "requireWorkoutRevisions" FROM "Goal"
        WHERE "id" = ${goalId}
          ${userId === undefined ? Prisma.empty : Prisma.sql`AND "userId" = ${userId}`}
          ${includeDeleted ? Prisma.empty : Prisma.sql`AND "deletedAt" IS NULL`}
        FOR NO KEY UPDATE
    `;
    return rows[0] ?? null;
}

type Edit = z.infer<typeof editSchema>;
type UpdateEdit = z.infer<typeof updateSchema>;
type EditResult = { status: 200 | 400 | 404 | 409 | 422 | 428 | 503; body: Prisma.InputJsonObject };

function isPureMove(edit: Edit): edit is z.infer<typeof moveSchema> {
    return !('undoSnapshotId' in edit) && Object.keys(edit).length === 3 && 'scheduledDate' in edit && edit.scheduledDate !== undefined;
}

export async function applyRevisionedWorkoutEdit(input: {
    actorId: string;
    workoutId: string;
    goalId?: string;
    requestKey: string | null;
    body: unknown;
}): Promise<EditResult> {
    const parsed = editSchema.safeParse(input.body);
    if (!parsed.success || !input.requestKey || !/^[\w.:-]{1,128}$/.test(input.requestKey)) {
        return { status: 422, body: { error: 'INVALID_REVISIONED_WORKOUT_EDIT' } };
    }
    const edit = parsed.data;
    const requestKey = input.requestKey;
    for (let attempt = 0; ; attempt++) {
        try {
            return await prisma.$transaction(tx => applyLockedEdit(tx, input, edit, requestKey));
        } catch (error) {
            if (!isConcurrentWrite(error)) throw error;
            if (attempt === 2) return { status: 503, body: { error: 'WORKOUT_EDIT_RETRY' } };
        }
    }
}

/** True for a serialization failure, deadlock or unique violation: the write can be retried as a whole. */
export function isConcurrentWrite(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
    return error.code === 'P2002' || error.code === 'P2034' ||
        (error.code === 'P2010' && ['40P01', '40001'].includes(String(error.meta?.code)));
}

async function applyLockedEdit(
    tx: Prisma.TransactionClient,
    input: { actorId: string; workoutId: string; goalId?: string },
    edit: Edit,
    requestKey: string,
): Promise<EditResult> {
    const { actorId, workoutId } = input;
    const owned = await tx.$queryRaw<{ id: string }[]>`
        SELECT w.id FROM "Workout" w
        JOIN "Goal" g ON g.id = w."goalId"
        WHERE w.id = ${workoutId} AND g."userId" = ${actorId} AND g."deletedAt" IS NULL
        ${input.goalId ? Prisma.sql`AND g.id = ${input.goalId}` : Prisma.empty}
        FOR NO KEY UPDATE OF w, g
    `;
    if (!owned.length) return { status: 404, body: { error: 'WORKOUT_NOT_FOUND' } };

    const workout = await tx.workout.findUniqueOrThrow({ where: { id: workoutId }, include: { goal: true } });
    const { goal } = workout;
    const goalId = goal.id;
    const requestHash = createHash('sha256').update(JSON.stringify([goalId, workoutId, edit])).digest('hex');
    const replay = await tx.planSnapshot.findUnique({
        where: { actorId_requestKey: { actorId, requestKey } },
        select: { requestHash: true, result: true },
    });
    if (replay) {
        if (replay.requestHash !== requestHash) {
            return { status: 422, body: { error: 'IDEMPOTENCY_KEY_REUSED' } };
        }
        if (!replay.result || typeof replay.result !== 'object' || Array.isArray(replay.result)) {
            throw new Error('Revisioned workout edit has no saved result');
        }
        return { status: 200, body: { ...replay.result, replayed: true } };
    }
    if (!revisionedEditAvailable(goal)) {
        return { status: 428, body: { error: 'REVISIONED_MOVE_UNAVAILABLE' } };
    }

    const currentDate = dateLabel(workout.scheduledDateLocal ?? workout.scheduledDate);
    const conflict: EditResult = {
        status: 409, body: {
            error: 'REVISION_CONFLICT',
            workoutId,
            goalId,
            expected: { planRevision: edit.expectedPlanRevision, workoutRevision: edit.expectedWorkoutRevision },
            current: { planRevision: goal.planRevision, workoutRevision: workout.revision },
            canonical: { scheduledDate: currentDate, isCompleted: workout.isCompleted, revision: workout.revision },
            resolution: 'REVIEW_CURRENT_STATE',
        },
    };
    if (goal.planRevision !== edit.expectedPlanRevision || workout.revision !== edit.expectedWorkoutRevision) {
        return conflict;
    }

    if ('undoSnapshotId' in edit || isPureMove(edit)) {
        let newDate: Date;
        if ('undoSnapshotId' in edit) {
            const prior = await tx.planSnapshot.findFirst({
                where: { id: edit.undoSnapshotId, goalId, actorId, scope: targetedSnapshotScope },
                select: { editMetadata: true, snapshot: true },
            });
            const metadata = moveMetadataSchema.safeParse(prior?.editMetadata);
            const before = beforeDateSchema.safeParse(prior?.snapshot);
            if (!metadata.success || !before.success || metadata.data.workoutId !== workoutId || before.data[0].id !== workoutId) {
                return { status: 404, body: { error: 'WORKOUT_MOVE_NOT_FOUND' } };
            }
            if (metadata.data.resultWorkoutRevision !== workout.revision || metadata.data.resultScheduledDate !== currentDate) {
                return conflict;
            }
            newDate = new Date(before.data[0].scheduledDate);
        } else {
            newDate = new Date(`${edit.scheduledDate}T00:00:00.000Z`);
        }
        const { id: snapshotId } = await tx.planSnapshot.create({
            data: {
                goalId,
                actorId,
                requestKey,
                requestHash,
                scope: targetedSnapshotScope,
                operation: 'undoSnapshotId' in edit ? 'undo_move_workout' : 'move_workout',
                snapshot: [{ id: workoutId, scheduledDate: workout.scheduledDate.toISOString() }],
            },
            select: { id: true },
        });
        await tx.$queryRaw`SELECT set_config('runflow.revisioned_workout_id', ${workoutId}, true)`;
        const updated = await tx.workout.update({ where: { id: workoutId }, data: { scheduledDate: newDate } });
        const { planRevision } = await tx.goal.findUniqueOrThrow({ where: { id: goalId }, select: { planRevision: true } });
        const scheduledDate = dateLabel(updated.scheduledDateLocal ?? updated.scheduledDate);
        const body = {
            ...serializeWorkoutDates(updated),
            scheduledDate,
            scheduledDateLocal: scheduledDate,
            planRevision,
            snapshotId,
            replayed: false,
        } satisfies Prisma.InputJsonObject;
        await tx.planSnapshot.update({
            where: { id: snapshotId },
            data: {
                result: body,
                editMetadata: {
                    kind: 'undoSnapshotId' in edit ? 'undo_move' : 'move',
                    workoutId,
                    fields: ['scheduledDate'],
                    basePlanRevision: edit.expectedPlanRevision,
                    baseWorkoutRevision: edit.expectedWorkoutRevision,
                    resultPlanRevision: planRevision,
                    resultWorkoutRevision: updated.revision,
                    resultScheduledDate: scheduledDate,
                },
            },
        });
        return { status: 200, body };
    }

    // Revisioned workout field & structuredSteps edit
    const patch = edit as UpdateEdit;
    const normalizedLinkedActivityId =
        patch.linkedActivityId === undefined
            ? undefined
            : patch.linkedActivityId === null || patch.linkedActivityId.trim() === ''
                ? null
                : patch.linkedActivityId;

    if (normalizedLinkedActivityId && tx.activity) {
        const activity = await tx.activity.findFirst({
            where: { id: normalizedLinkedActivityId, userId: actorId },
            select: { id: true },
        });
        if (!activity) {
            return { status: 404, body: { error: 'ACTIVITY_NOT_FOUND' } };
        }
    }

    if (patch.adaptationType !== undefined && patch.adaptationType !== null) {
        await lockHealthDataUser(tx, actorId);
        if (await healthDataConsentWithdrawn(actorId, tx)) {
            return { status: 400, body: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
        }
    }

    const updateData: Record<string, unknown> = {};
    const scalarFields = [
        'workoutType', 'description', 'displayDesc', 'phase', 'order', 'notes',
        'targetDistance', 'targetDuration', 'targetPace',
        'targetPaceMinSecondsPerKm', 'targetPaceMaxSecondsPerKm', 'targetPaceZoneLabel',
        'targetHrZone', 'targetHrMinBpm', 'targetHrMaxBpm', 'targetHrZoneLabel',
        'targetPowerWatts', 'targetPowerMinWatts', 'targetPowerMaxWatts', 'targetPowerZone',
        'targetFtpPercent', 'targetCadenceRpm', 'targetRpe', 'intensityZone',
        'plannedTss', 'sport', 'isCompleted', 'customName', 'color', 'adaptationType',
    ] as const;

    for (const field of scalarFields) {
        if (patch[field] !== undefined) {
            updateData[field] = patch[field];
        }
    }
    if (patch.scheduledDate !== undefined) {
        updateData.scheduledDate = new Date(`${patch.scheduledDate}T00:00:00.000Z`);
    }
    if (patch.completedAt !== undefined) {
        updateData.completedAt = patch.completedAt ? new Date(patch.completedAt) : null;
    }
    if (normalizedLinkedActivityId !== undefined) {
        updateData.linkedActivityId = normalizedLinkedActivityId;
    }
    if (patch.structuredSteps !== undefined) {
        updateData.structuredSteps = patch.structuredSteps === null
            ? Prisma.JsonNull
            : (patch.structuredSteps as Prisma.InputJsonValue);
    }
    if (patch.isCompleted !== undefined) {
        if (patch.completedAt === undefined) {
            updateData.completedAt = patch.isCompleted ? (workout.completedAt ?? new Date()) : null;
        }
        if (!patch.isCompleted && patch.linkedActivityId === undefined) {
            updateData.linkedActivityId = null;
        }
    }

    const changedFields = Object.keys(updateData);
    const { id: snapshotId } = await tx.planSnapshot.create({
        data: {
            goalId,
            actorId,
            requestKey,
            requestHash,
            scope: targetedEditSnapshotScope,
            operation: 'edit_workout',
            snapshot: [{
                id: workoutId,
                scheduledDate: workout.scheduledDate.toISOString(),
                workoutType: workout.workoutType,
                description: workout.description,
                isCompleted: workout.isCompleted,
            }],
        },
        select: { id: true },
    });
    await tx.$queryRaw`SELECT set_config('runflow.revisioned_workout_id', ${workoutId}, true)`;
    const updated = await tx.workout.update({ where: { id: workoutId }, data: updateData });

    if (patch.adaptationType !== undefined && tx.adaptedWorkout) {
        const identity = { userId: actorId, originalWorkoutId: updated.id };
        if (patch.adaptationType === null) {
            await tx.adaptedWorkout.updateMany({ where: identity, data: { isAccepted: false } });
        } else {
            const applied = {
                adaptedType: updated.workoutType,
                adaptationType: patch.adaptationType,
                adaptedTargetDistance: updated.targetDistance,
                adaptedTargetDuration: updated.targetDuration,
                adaptedTargetPace: updated.targetPace,
                isAccepted: true,
            };
            await tx.adaptedWorkout.upsert({
                where: { userId_originalWorkoutId: identity },
                create: {
                    ...identity,
                    date: workout.scheduledDate,
                    originalType: patch.originalType ?? workout.workoutType,
                    originalTargetDistance: workout.targetDistance ?? 0,
                    originalTargetDuration: workout.targetDuration ?? 0,
                    originalTargetPace: workout.targetPace ?? 0,
                    ...applied,
                },
                update: applied,
            });
        }
    }

    const { planRevision } = await tx.goal.findUniqueOrThrow({ where: { id: goalId }, select: { planRevision: true } });
    const scheduledDate = dateLabel(updated.scheduledDateLocal ?? updated.scheduledDate);
    const body = {
        ...serializeWorkoutDates(updated),
        scheduledDate,
        scheduledDateLocal: scheduledDate,
        planRevision,
        snapshotId,
        replayed: false,
    } satisfies Prisma.InputJsonObject;
    await tx.planSnapshot.update({
        where: { id: snapshotId },
        data: {
            result: body,
            editMetadata: {
                kind: 'edit',
                workoutId,
                fields: changedFields,
                basePlanRevision: patch.expectedPlanRevision,
                baseWorkoutRevision: patch.expectedWorkoutRevision,
                resultPlanRevision: planRevision,
                resultWorkoutRevision: updated.revision,
                resultScheduledDate: scheduledDate,
            },
        },
    });
    return { status: 200, body };
}
