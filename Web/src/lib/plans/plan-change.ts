import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma, type Workout } from '@/generated/prisma/client';
import { dateLabel } from '@/lib/api/workoutSerializer';
import { prisma } from '@/lib/db';
import { evaluateWorkoutScheduleSafety } from '@/lib/mcp/safety';
import { isConcurrentWrite, lockGoalForWorkoutWrite } from './revisioned-move';
import {
    MAX_REPEAT_DEPTH, structuredWorkoutV2Schema, type Duration, type StepNode, type StructuredWorkoutV2,
} from './structured';

const scope = 'plan_change';
const id = z.string().min(1).max(128);
const int = z.number().int().min(0).max(2_147_483_647);
const operationSchema = z.discriminatedUnion('type', [
    z.strictObject({
        type: z.literal('MOVE'), workoutId: id,
        scheduledDate: z.iso.date().refine(date => !date.startsWith('0000-')),
    }),
    z.strictObject({
        type: z.literal('REDUCE'), workoutId: id, targetDurationSeconds: int.min(1),
    }),
]);
const operationsSchema = z.array(operationSchema).min(1).max(200).refine(
    operations => new Set(operations.map(({ type, workoutId }) => JSON.stringify([workoutId, type]))).size === operations.length,
);
const identitySchema = z.object({ userId: id, goalId: id });

type Identity = z.infer<typeof identitySchema>;
type Operation = z.infer<typeof operationSchema>;
type Proposal = Identity & { operations: unknown };
type Fields = Pick<Workout, 'targetDuration' | 'targetDistance' | 'plannedTss' | 'structuredSteps'>;
type State = Fields & { scheduledDate: string };
type Change = {
    workoutId: string;
    workoutRevision: number;
    before: State;
    after: State;
    reduction?: { transformVersion: 1; originalStructuredHash: string; occurrencePaths: string[]; loadReason: string };
};

function hash(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function sortedJson(value: Prisma.JsonValue): Prisma.JsonValue {
    if (Array.isArray(value)) return value.map(sortedJson);
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedJson(value[key]!)]));
    }
    return value;
}

function canonicalOperations(operations: Operation[]) {
    return [...operations].sort((a, b) => a.workoutId < b.workoutId ? -1 : a.workoutId > b.workoutId ? 1 :
        a.type < b.type ? -1 : a.type > b.type ? 1 : 0);
}

function failure<T extends 404 | 409 | 422 | 503>(status: T, error: string) {
    return { status, error };
}

function withinDepth(value: unknown, depth = 0): boolean {
    if (!Array.isArray(value)) return false;
    return value.every(node => node?.kind !== 'repeat' ||
        (depth < MAX_REPEAT_DEPTH && withinDepth(node.steps, depth + 1)));
}

function reduceStructured(original: Prisma.JsonValue, target: number) {
    if (!original || typeof original !== 'object' || Array.isArray(original) ||
        !withinDepth(original.steps) || !structuredWorkoutV2Schema.safeParse(original).success) return null;
    // Keep source metadata and intensity targets from the stored tree.
    const tree = original as unknown as StructuredWorkoutV2;
    const occurrences: { seconds: number; path: string; scaled: number; remainder: number }[] = [];
    let unsupported = false;

    function occurrence(duration: Duration, path: string) {
        if (duration.type !== 'time') {
            unsupported = true;
            return () => duration;
        }
        const item = { seconds: duration.seconds, path, scaled: 0, remainder: 0 };
        occurrences.push(item);
        return () => ({ ...duration, seconds: item.scaled });
    }

    function build(nodes: StepNode[], parent: string): () => StepNode[] {
        const renderers = nodes.map((node, index): (() => StepNode[]) => {
            const path = `${parent}/${index}`;
            if (node.kind !== 'repeat') {
                const duration = occurrence(node.duration, `${path}/duration`);
                return () => [{ ...node, duration: duration() }];
            }
            const iterations: (() => StepNode[])[] = [];
            const rests: (() => Duration)[] = [];
            for (let i = 0; i < node.times; i++) {
                iterations.push(build(node.steps, `${path}/steps`));
                if (node.setRest && i < node.times - 1) rests.push(occurrence(node.setRest, `${path}/setRest`));
            }
            if (node.setRest && node.setRest.type !== 'time') unsupported = true;
            return () => {
                const steps = iterations.map(render => render());
                const setRests = rests.map(render => render());
                const firstSteps = JSON.stringify(steps[0]);
                const firstRest = JSON.stringify(setRests[0]);
                if (steps.every(iteration => JSON.stringify(iteration) === firstSteps) &&
                    setRests.every(rest => JSON.stringify(rest) === firstRest)) {
                    return [{ ...node, steps: steps[0], ...(setRests.length && { setRest: setRests[0] }) }];
                }
                return steps.flatMap((iteration, i) => i < setRests.length ? [
                    ...iteration,
                    { kind: 'recovery', label: node.label ? `${node.label} Rest` : 'Set Rest', duration: setRests[i] },
                ] : iteration);
            };
        });
        return () => renderers.flatMap(render => render());
    }

    const render = build(tree.steps, '/steps');
    const total = occurrences.reduce((sum, item) => sum + item.seconds, 0);
    if (unsupported || target > total) return null;
    if (target === total) return { unchanged: true as const };

    let remaining = target;
    for (const item of occurrences) {
        const numerator = item.seconds * target;
        item.scaled = Math.floor(numerator / total);
        item.remainder = numerator % total;
        remaining -= item.scaled;
    }
    // Stable sort breaks ties by occurrence order, including between-set rests.
    const ranked = [...occurrences].sort((a, b) => b.remainder - a.remainder);
    for (const item of ranked.slice(0, remaining)) item.scaled++;
    if (occurrences.some(item => item.scaled === 0)) return null;

    const reduced = { ...tree, steps: render() };
    delete reduced.lockedPlannedTss;
    return {
        structuredSteps: reduced as unknown as Prisma.JsonObject,
        reduction: {
            transformVersion: 1 as const,
            originalStructuredHash: hash(sortedJson(original)),
            occurrencePaths: occurrences.map(item => item.path),
            loadReason: 'missing_authoritative_intensity',
        },
    };
}

function state(workout: Workout): State {
    return {
        scheduledDate: dateLabel(workout.scheduledDateLocal ?? workout.scheduledDate),
        targetDuration: workout.targetDuration,
        targetDistance: workout.targetDistance,
        structuredSteps: workout.structuredSteps,
        plannedTss: workout.plannedTss,
    };
}

function weeklyDeltas(changes: Change[]) {
    const weeks = new Map<string, { weekStart: string; distanceMetersDelta: number; durationSecondsDelta: number; distanceIncomplete: boolean }>();
    for (const { before, after } of changes) {
        for (const [value, sign] of [[before, -1], [after, 1]] as const) {
            const monday = new Date(value.scheduledDate);
            monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
            const weekStart = dateLabel(monday);
            const week = weeks.get(weekStart) ?? {
                weekStart, distanceMetersDelta: 0, durationSecondsDelta: 0, distanceIncomplete: false,
            };
            week.distanceMetersDelta += sign * (value.targetDistance ?? 0);
            week.durationSecondsDelta += sign * (value.targetDuration ?? 0);
            week.distanceIncomplete ||= value.targetDistance === null;
            weeks.set(weekStart, week);
        }
    }
    return [...weeks.keys()].sort().map(key => weeks.get(key)!);
}

function computeChanges(workouts: Workout[], operations: Operation[]) {
    const byId = new Map(workouts.map(workout => [workout.id, workout]));
    const changes = new Map<string, Change>();
    for (const operation of operations) {
        const workout = byId.get(operation.workoutId);
        if (!workout) return failure(404, 'WORKOUT_NOT_FOUND');
        if (workout.isCompleted !== false) return failure(422, 'WORKOUT_COMPLETED');
        const before = state(workout);
        const change = changes.get(workout.id) ?? {
            workoutId: workout.id, workoutRevision: workout.revision, before, after: { ...before },
        };
        if (operation.type === 'MOVE') {
            change.after.scheduledDate = operation.scheduledDate;
        } else {
            const reduced = reduceStructured(before.structuredSteps, operation.targetDurationSeconds);
            if (!reduced) return { ...failure(422, 'UNSUPPORTED_REDUCTION'), workoutId: workout.id };
            if (!reduced.unchanged) {
                change.reduction = reduced.reduction;
                Object.assign(change.after, {
                    structuredSteps: reduced.structuredSteps, targetDuration: operation.targetDurationSeconds,
                    targetDistance: null, plannedTss: null,
                });
            } else if (before.targetDuration !== operation.targetDurationSeconds) {
                change.after.targetDuration = operation.targetDurationSeconds;
            }
        }
        changes.set(workout.id, change);
    }
    return { status: 200 as const, changes: [...changes.values()].filter(
        change => change.reduction ||
            change.before.scheduledDate !== change.after.scheduledDate ||
            change.before.targetDuration !== change.after.targetDuration,
    ) };
}

function proposalHash({ userId, goalId }: Identity, revision: number, operations: Operation[]) {
    return hash([userId, goalId, revision, operations.map(operation => sortedJson(operation))]);
}

export async function previewPlanChange(input: Proposal) {
    const parsed = operationsSchema.safeParse(input.operations);
    if (!identitySchema.safeParse(input).success || !parsed.success) return failure(422, 'INVALID_PLAN_CHANGE');
    const operations = canonicalOperations(parsed.data);
    return prisma.$transaction(async tx => {
        const goal = await tx.goal.findFirst({
            where: { id: input.goalId, userId: input.userId, deletedAt: null },
            select: { planRevision: true, workouts: true },
        });
        if (!goal) return failure(404, 'GOAL_NOT_FOUND');
        const result = computeChanges(goal.workouts, operations);
        if (result.status !== 200) return result;
        const changes = new Map(result.changes.map(change => [change.workoutId, change.after]));
        const proposed = goal.workouts.map(workout => {
            const after = changes.get(workout.id) ?? state(workout);
            return { ...workout, ...after, scheduledDate: new Date(after.scheduledDate) };
        }).sort((a, b) => a.scheduledDate.getTime() - b.scheduledDate.getTime());
        const fitness = proposed.length ? await tx.dailyFitness.findFirst({
            where: { userId: input.userId }, orderBy: { date: 'desc' }, select: { ctl: true, atl: true },
        }) : null;
        return {
            ...result, operations, basePlanRevision: goal.planRevision,
            proposalHash: proposalHash(input, goal.planRevision, operations),
            weeklyDeltas: weeklyDeltas(result.changes),
            safetyAdvisories: evaluateWorkoutScheduleSafety(proposed, fitness),
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

const receiptSchema = z.object({
    status: z.literal(200), receiptId: id, planRevision: int, appliedCount: int, changes: z.array(z.json()),
});
const imagesSchema = z.array(z.object({
    workoutId: id,
    postRevision: int,
    scheduledDate: z.iso.datetime().optional(),
    reduction: z.object({
        targetDuration: int.nullable(), targetDistance: z.number().nullable(),
        plannedTss: z.number().nullable(), structuredSteps: z.json(),
    }).optional(),
    afterDate: z.string().optional(),
    afterReduction: z.object({
        targetDuration: int.nullable(), targetDistance: z.number().nullable(),
        plannedTss: z.number().nullable(), structuredStepsHash: z.string(),
    }).optional(),
}));

async function writeWithRetry<T>(write: (tx: Prisma.TransactionClient) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await prisma.$transaction(write);
        } catch (error) {
            if (!isConcurrentWrite(error)) throw error;
            if (attempt === 2) return failure(503, 'PLAN_CHANGE_RETRY');
        }
    }
}

function reductionData(fields: Fields) {
    return {
        targetDuration: fields.targetDuration, targetDistance: fields.targetDistance, plannedTss: fields.plannedTss,
        structuredSteps: fields.structuredSteps ?? Prisma.DbNull,
    };
}

async function setRevisionedDateWrite(tx: Prisma.TransactionClient, workoutId: string) {
    await tx.$queryRaw`SELECT set_config('runflow.revisioned_workout_id', ${workoutId}, true)`;
}

function currentRevision(tx: Prisma.TransactionClient, goalId: string) {
    return tx.goal.findUniqueOrThrow({ where: { id: goalId }, select: { planRevision: true } });
}

export async function applyPlanChange(input: Proposal & {
    expectedPlanRevision: number; proposalHash: string; idempotencyKey: string;
}) {
    const parsed = operationsSchema.safeParse(input.operations);
    if (!identitySchema.safeParse(input).success || !parsed.success ||
        !int.safeParse(input.expectedPlanRevision).success ||
        !z.string().regex(/^[a-f0-9]{64}$/).safeParse(input.proposalHash).success ||
        !z.string().regex(/^[\w.:-]{1,128}$/).safeParse(input.idempotencyKey).success) {
        return failure(422, 'INVALID_PLAN_CHANGE');
    }
    const { userId, goalId, expectedPlanRevision, idempotencyKey } = input;
    const operations = canonicalOperations(parsed.data);
    const expectedHash = proposalHash(input, expectedPlanRevision, operations);
    const requestHash = hash([scope, expectedHash, input.proposalHash]);

    return writeWithRetry(async tx => {
        if (!await lockGoalForWorkoutWrite(tx, goalId, { userId })) return failure(404, 'GOAL_NOT_FOUND');
        const prior = await tx.planSnapshot.findUnique({
            where: { actorId_requestKey: { actorId: userId, requestKey: idempotencyKey } },
        });
        if (prior) {
            if (prior.goalId !== goalId || prior.scope !== scope || prior.requestHash !== requestHash) {
                return failure(422, 'IDEMPOTENCY_KEY_REUSED');
            }
            return receiptSchema.parse(prior.result);
        }
        const { planRevision } = await currentRevision(tx, goalId);
        if (expectedPlanRevision !== planRevision) return {
            ...failure(409, 'REVISION_CONFLICT'), expectedPlanRevision, currentPlanRevision: planRevision,
        };
        if (input.proposalHash !== expectedHash) return failure(409, 'PROPOSAL_HASH_MISMATCH');

        const workouts = await tx.workout.findMany({
            where: { goalId, id: { in: operations.map(operation => operation.workoutId) } },
        });
        const result = computeChanges(workouts, operations);
        if (result.status !== 200) return result;
        const beforeDates = new Map(workouts.map(workout => [workout.id, workout.scheduledDate]));
        const images = [];
        for (const change of result.changes) {
            const { workoutId, before, after, reduction } = change;
            const moved = before.scheduledDate !== after.scheduledDate;
            const reducedFields = Boolean(reduction) || before.targetDuration !== after.targetDuration;
            if (moved) await setRevisionedDateWrite(tx, workoutId);
            // Database triggers advance both revisions on each changed workout.
            const updated = await tx.workout.update({
                where: { id: workoutId },
                data: {
                    ...(moved && { scheduledDate: new Date(after.scheduledDate) }),
                    ...(reducedFields && reductionData(after)),
                },
                select: { revision: true },
            });
            images.push({
                workoutId, postRevision: updated.revision,
                ...(moved && { scheduledDate: beforeDates.get(workoutId)!.toISOString(), afterDate: after.scheduledDate }),
                ...(reducedFields && {
                    reduction: {
                        targetDuration: before.targetDuration, targetDistance: before.targetDistance,
                        plannedTss: before.plannedTss, structuredSteps: before.structuredSteps,
                    },
                    afterReduction: {
                        targetDuration: after.targetDuration, targetDistance: after.targetDistance,
                        plannedTss: after.plannedTss, structuredStepsHash: hash(sortedJson(after.structuredSteps)),
                    },
                }),
            });
        }
        const { id: receiptId } = await tx.planSnapshot.create({
            data: {
                goalId, scope, actorId: userId, requestKey: idempotencyKey, requestHash,
                operation: 'apply_plan_change', snapshot: images,
                editMetadata: { basePlanRevision: planRevision, proposalHash: expectedHash, operations },
            },
            select: { id: true },
        });
        const revision = await currentRevision(tx, goalId);
        const receipt = {
            status: 200 as const, receiptId, planRevision: revision.planRevision,
            appliedCount: result.changes.length, changes: result.changes,
        };
        await tx.planSnapshot.update({ where: { id: receiptId }, data: { result: receipt } });
        return receipt;
    });
}

export async function undoPlanChange(input: Identity & { receiptId: string }) {
    if (!identitySchema.safeParse(input).success || !id.safeParse(input.receiptId).success) {
        return failure(422, 'INVALID_PLAN_CHANGE');
    }
    const { userId, goalId, receiptId } = input;
    return writeWithRetry(async tx => {
        if (!await lockGoalForWorkoutWrite(tx, goalId, { userId })) return failure(404, 'GOAL_NOT_FOUND');
        const snapshot = await tx.planSnapshot.findFirst({
            where: { id: receiptId, goalId, scope, actorId: userId, operation: 'apply_plan_change' },
        });
        if (!snapshot) return failure(404, 'PLAN_CHANGE_NOT_FOUND');
        const metadata = (snapshot.editMetadata && typeof snapshot.editMetadata === 'object' && !Array.isArray(snapshot.editMetadata))
            ? snapshot.editMetadata as Record<string, unknown>
            : {};
        if (metadata.undoResult && typeof metadata.undoResult === 'object') {
            return metadata.undoResult as { status: 200; receiptId: string; undoneCount: number; planRevision: number };
        }
        const images = imagesSchema.parse(snapshot.snapshot);
        const workouts = await tx.workout.findMany({
            where: { goalId, id: { in: images.map(image => image.workoutId) } },
            select: {
                id: true, revision: true, isCompleted: true, scheduledDate: true, scheduledDateLocal: true,
                targetDuration: true, targetDistance: true, plannedTss: true, structuredSteps: true,
            },
        });
        const byId = new Map(workouts.map(workout => [workout.id, workout]));
        for (const image of images) {
            const current = byId.get(image.workoutId);
            const currentWorkoutRevision = current?.revision ?? null;
            if (!current) return {
                ...failure(409, 'REVISION_CONFLICT'), workoutId: image.workoutId,
                expectedWorkoutRevision: image.postRevision, currentWorkoutRevision,
            };
            if (current.isCompleted !== false) return {
                ...failure(409, 'WORKOUT_COMPLETED'), workoutId: image.workoutId,
            };
            if (currentWorkoutRevision !== image.postRevision) {
                // Allow undo when only unrelated fields (e.g. notes) changed;
                // reject if any field modified by this receipt has diverged.
                const hasFieldEvidence = Boolean(image.afterDate || image.afterReduction);
                const dateMatches = !image.afterDate ||
                    (current.scheduledDate != null && dateLabel(current.scheduledDateLocal ?? current.scheduledDate) === image.afterDate);
                const reductionMatches = !image.afterReduction || (
                    current.targetDuration === image.afterReduction.targetDuration &&
                    current.targetDistance === image.afterReduction.targetDistance &&
                    current.plannedTss === image.afterReduction.plannedTss &&
                    hash(sortedJson(current.structuredSteps ?? null)) === image.afterReduction.structuredStepsHash
                );
                if (!hasFieldEvidence || !dateMatches || !reductionMatches) return {
                    ...failure(409, 'REVISION_CONFLICT'), workoutId: image.workoutId,
                    expectedWorkoutRevision: image.postRevision, currentWorkoutRevision,
                };
            }
        }
        for (const image of images) {
            if (image.scheduledDate) await setRevisionedDateWrite(tx, image.workoutId);
            await tx.workout.update({
                where: { id: image.workoutId },
                data: {
                    ...(image.scheduledDate && { scheduledDate: new Date(image.scheduledDate) }),
                    ...(image.reduction && reductionData(image.reduction)),
                },
            });
        }
        const undoResult = { status: 200 as const, receiptId, undoneCount: images.length, ...await currentRevision(tx, goalId) };
        await tx.planSnapshot.update({
            where: { id: receiptId },
            data: { editMetadata: { ...metadata, undoResult } as Prisma.InputJsonValue },
        });
        return undoResult;
    });
}
