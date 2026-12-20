import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma, type Workout } from '@/generated/prisma/client';
import { PlanPhase, WorkoutType } from '@/generated/prisma/enums';
import { dateLabel } from '@/lib/api/workoutSerializer';
import { prisma } from '@/lib/db';
import { evaluateWorkoutScheduleSafety } from '@/lib/mcp/safety';
import { isConcurrentWrite, lockGoalForWorkoutWrite } from './revisioned-move';
import { normalizeStructuredStepsInput } from './ai-workout-action';
import {
    MAX_REPEAT_DEPTH, resolveWorkoutSport, structuredWorkoutV2Schema, type Duration, type StepNode, type StructuredWorkoutV2,
} from './structured';

const scope = 'plan_change';
const id = z.string().min(1).max(128);
const int = z.number().int().min(0).max(2_147_483_647);
const isoDate = z.iso.date().refine(date => !date.startsWith('0000-'));

const structuredStepsInput = z.preprocess(
    normalizeStructuredStepsInput,
    structuredWorkoutV2Schema.nullable().optional(),
);

const contentFieldsShape = {
    workoutType: z.enum(WorkoutType).optional(),
    customName: z.string().trim().max(160).nullable().optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    phase: z.enum(PlanPhase).optional(),
    targetDistance: z.number().min(0).max(300000).nullable().optional(),
    targetDuration: int.max(86400).nullable().optional(),
    targetFtpPercent: int.min(20).max(250).nullable().optional(),
    targetPaceMin: z.number().min(60).max(1800).nullable().optional(),
    targetPaceMax: z.number().min(60).max(1800).nullable().optional(),
    targetHrZone: int.min(1).max(6).nullable().optional(),
    structuredSteps: structuredStepsInput,
};

const CONTENT_FIELD_KEYS = [
    'scheduledDate',
    'workoutType',
    'customName',
    'description',
    'notes',
    'phase',
    'targetDistance',
    'targetDuration',
    'targetFtpPercent',
    'targetPaceMin',
    'targetPaceMax',
    'targetHrZone',
    'structuredSteps',
] as const;

const operationSchema = z.discriminatedUnion('type', [
    z.strictObject({
        type: z.literal('MOVE'), workoutId: id,
        scheduledDate: isoDate,
    }),
    z.strictObject({
        type: z.literal('REDUCE'), workoutId: id, targetDurationSeconds: int.min(1),
    }),
    z.strictObject({
        type: z.literal('ADD'),
        scheduledDate: isoDate,
        workoutType: z.enum(WorkoutType),
        customName: contentFieldsShape.customName,
        description: contentFieldsShape.description,
        notes: contentFieldsShape.notes,
        phase: contentFieldsShape.phase,
        targetDistance: contentFieldsShape.targetDistance,
        targetDuration: contentFieldsShape.targetDuration,
        targetFtpPercent: contentFieldsShape.targetFtpPercent,
        targetPaceMin: contentFieldsShape.targetPaceMin,
        targetPaceMax: contentFieldsShape.targetPaceMax,
        targetHrZone: contentFieldsShape.targetHrZone,
        structuredSteps: contentFieldsShape.structuredSteps,
    }),
    z.strictObject({
        type: z.literal('MODIFY'),
        workoutId: id,
        scheduledDate: isoDate.optional(),
        ...contentFieldsShape,
    }),
    z.strictObject({
        type: z.literal('DELETE'),
        workoutId: id,
    }),
]);

const operationsSchema = z.array(operationSchema).min(1).max(200).refine(operations => {
    const seenExisting = new Set<string>();
    const exclusiveIds = new Set<string>();
    const touchedIds = new Set<string>();
    for (const op of operations) {
        if (op.type === 'ADD') continue;
        if (op.type === 'MODIFY') {
            const hasAnyField = CONTENT_FIELD_KEYS.some(key => op[key] !== undefined);
            if (!hasAnyField) return false;
        }
        const key = JSON.stringify([op.workoutId, op.type]);
        if (seenExisting.has(key)) return false;
        seenExisting.add(key);
        if (op.type === 'DELETE' || op.type === 'MODIFY') {
            if (exclusiveIds.has(op.workoutId)) return false;
            exclusiveIds.add(op.workoutId);
        }
        else touchedIds.add(op.workoutId);
    }
    for (const exclusiveId of exclusiveIds) {
        if (touchedIds.has(exclusiveId)) return false;
    }
    return true;
});

const identitySchema = z.object({ userId: id, goalId: id });

type Identity = z.infer<typeof identitySchema>;
export type PlanChangeOperation = z.infer<typeof operationSchema>;
type Operation = PlanChangeOperation;
type Proposal = Identity & { operations: unknown };
type Fields = Pick<Workout, 'targetDuration' | 'targetDistance' | 'plannedTss' | 'structuredSteps'>;
type State = Fields & { scheduledDate: string };
type ContentSnapshot = {
    workoutType: WorkoutType;
    sport: string;
    customName: string | null;
    description: string;
    notes: string | null;
    phase: PlanPhase;
    targetFtpPercent: number | null;
    targetPaceMinSecondsPerKm: number | null;
    targetPaceMaxSecondsPerKm: number | null;
    targetHrZone: number | null;
};
type Change = {
    workoutId: string;
    workoutRevision: number;
    action?: 'MOVE' | 'REDUCE' | 'ADD' | 'MODIFY' | 'DELETE';
    before: State;
    after: State;
    contentBefore?: Partial<ContentSnapshot>;
    contentAfter?: Partial<ContentSnapshot>;
    addOperation?: Extract<Operation, { type: 'ADD' }>;
    modifyOperation?: Extract<Operation, { type: 'MODIFY' }>;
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

function resolveSportForWorkoutType(workoutType: WorkoutType, fallback = 'RUN'): string {
    if (workoutType === WorkoutType.CROSS_TRAIN || workoutType === WorkoutType.OTHER || workoutType === WorkoutType.REST) {
        return fallback;
    }
    return resolveWorkoutSport(workoutType);
}

function operationSortKey(op: Operation): string {
    if (op.type === 'ADD') {
        return `~ADD|${op.scheduledDate}|${op.workoutType}|${JSON.stringify(sortedJson(op as unknown as Prisma.JsonValue))}`;
    }
    return `${op.workoutId}|${op.type}`;
}

function canonicalOperations(operations: Operation[]) {
    return [...operations].sort((a, b) => {
        const ka = operationSortKey(a);
        const kb = operationSortKey(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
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

function contentSnapshot(workout: Workout): ContentSnapshot {
    return {
        workoutType: workout.workoutType,
        sport: workout.sport,
        customName: workout.customName ?? null,
        description: workout.description,
        notes: workout.notes ?? null,
        phase: workout.phase,
        targetFtpPercent: workout.targetFtpPercent ?? null,
        targetPaceMinSecondsPerKm: workout.targetPaceMinSecondsPerKm ?? null,
        targetPaceMaxSecondsPerKm: workout.targetPaceMaxSecondsPerKm ?? null,
        targetHrZone: workout.targetHrZone ?? null,
    };
}

function weeklyDeltas(changes: Change[]) {
    const weeks = new Map<string, { weekStart: string; distanceMetersDelta: number; durationSecondsDelta: number; distanceIncomplete: boolean }>();
    for (const change of changes) {
        const pairs: Array<readonly [State, -1 | 1]> = [];
        if (change.action !== 'ADD') pairs.push([change.before, -1]);
        if (change.action !== 'DELETE') pairs.push([change.after, 1]);
        for (const [value, sign] of pairs) {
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
    let addIndex = 0;

    for (const operation of operations) {
        if (operation.type === 'ADD') {
            const syntheticId = `new:${addIndex++}`;
            const afterState: State = {
                scheduledDate: operation.scheduledDate,
                targetDuration: operation.targetDuration ?? null,
                targetDistance: operation.targetDistance ?? null,
                structuredSteps: (operation.structuredSteps ?? null) as Prisma.JsonValue,
                plannedTss: null,
            };
            const desc = (operation.description && operation.description.trim())
                || operation.customName
                || operation.workoutType.replace(/_/g, ' ');
            changes.set(syntheticId, {
                workoutId: syntheticId,
                workoutRevision: 0,
                action: 'ADD',
                before: {
                    scheduledDate: operation.scheduledDate,
                    targetDuration: 0,
                    targetDistance: 0,
                    structuredSteps: null,
                    plannedTss: 0,
                },
                after: afterState,
                contentAfter: {
                    workoutType: operation.workoutType,
                    sport: resolveSportForWorkoutType(operation.workoutType),
                    customName: operation.customName ?? null,
                    description: desc,
                    notes: operation.notes ?? null,
                    phase: operation.phase ?? PlanPhase.BASE,
                    targetFtpPercent: operation.targetFtpPercent ?? null,
                    targetPaceMinSecondsPerKm: operation.targetPaceMin ?? null,
                    targetPaceMaxSecondsPerKm: operation.targetPaceMax ?? null,
                    targetHrZone: operation.targetHrZone ?? null,
                },
                addOperation: operation,
            });
            continue;
        }

        const workout = byId.get(operation.workoutId);
        if (!workout) return failure(404, 'WORKOUT_NOT_FOUND');
        if (workout.isCompleted !== false) return failure(422, 'WORKOUT_COMPLETED');
        const before = state(workout);

        if (operation.type === 'DELETE') {
            changes.set(workout.id, {
                workoutId: workout.id,
                workoutRevision: workout.revision,
                action: 'DELETE',
                before,
                after: {
                    scheduledDate: before.scheduledDate,
                    targetDuration: 0,
                    targetDistance: 0,
                    structuredSteps: null,
                    plannedTss: 0,
                },
                contentBefore: contentSnapshot(workout),
            });
            continue;
        }

        const change = changes.get(workout.id) ?? {
            workoutId: workout.id, workoutRevision: workout.revision, before, after: { ...before },
        };

        if (operation.type === 'MOVE') {
            change.after.scheduledDate = operation.scheduledDate;
        } else if (operation.type === 'REDUCE') {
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
        } else if (operation.type === 'MODIFY') {
            change.action = 'MODIFY';
            change.modifyOperation = operation;
            const prevContent = contentSnapshot(workout);
            const nextContent: ContentSnapshot = { ...prevContent };
            if (operation.scheduledDate !== undefined) change.after.scheduledDate = operation.scheduledDate;
            if (operation.targetDistance !== undefined) change.after.targetDistance = operation.targetDistance;
            if (operation.targetDuration !== undefined) change.after.targetDuration = operation.targetDuration;
            if (operation.structuredSteps !== undefined) {
                change.after.structuredSteps = (operation.structuredSteps ?? null) as Prisma.JsonValue;
            }
            if (operation.workoutType !== undefined) {
                nextContent.workoutType = operation.workoutType;
                nextContent.sport = resolveSportForWorkoutType(operation.workoutType, prevContent.sport);
            }
            if (operation.customName !== undefined) nextContent.customName = operation.customName;
            if (operation.description !== undefined && operation.description !== null) {
                nextContent.description = operation.description;
            }
            if (operation.notes !== undefined) nextContent.notes = operation.notes;
            if (operation.phase !== undefined) nextContent.phase = operation.phase;
            if (operation.targetFtpPercent !== undefined) nextContent.targetFtpPercent = operation.targetFtpPercent;
            if (operation.targetPaceMin !== undefined) nextContent.targetPaceMinSecondsPerKm = operation.targetPaceMin;
            if (operation.targetPaceMax !== undefined) nextContent.targetPaceMaxSecondsPerKm = operation.targetPaceMax;
            if (operation.targetHrZone !== undefined) nextContent.targetHrZone = operation.targetHrZone;
            const loadChanged = change.before.targetDuration !== change.after.targetDuration ||
                change.before.targetDistance !== change.after.targetDistance ||
                JSON.stringify(sortedJson(before.structuredSteps)) !== JSON.stringify(sortedJson(change.after.structuredSteps)) ||
                prevContent.workoutType !== nextContent.workoutType ||
                prevContent.targetFtpPercent !== nextContent.targetFtpPercent ||
                prevContent.targetPaceMinSecondsPerKm !== nextContent.targetPaceMinSecondsPerKm ||
                prevContent.targetPaceMaxSecondsPerKm !== nextContent.targetPaceMaxSecondsPerKm ||
                prevContent.targetHrZone !== nextContent.targetHrZone;
            if (loadChanged) change.after.plannedTss = null;
            change.contentBefore = prevContent;
            change.contentAfter = nextContent;
        }
        changes.set(workout.id, change);
    }

    const filtered = [...changes.values()].filter(change => {
        if (change.action === 'ADD' || change.action === 'DELETE') return true;
        if (change.action === 'MODIFY') {
            return (
                change.before.scheduledDate !== change.after.scheduledDate ||
                change.before.targetDuration !== change.after.targetDuration ||
                change.before.targetDistance !== change.after.targetDistance ||
                JSON.stringify(sortedJson(change.before.structuredSteps)) !== JSON.stringify(sortedJson(change.after.structuredSteps)) ||
                JSON.stringify(change.contentBefore) !== JSON.stringify(change.contentAfter)
            );
        }
        return Boolean(
            change.reduction ||
            change.before.scheduledDate !== change.after.scheduledDate ||
            change.before.targetDuration !== change.after.targetDuration,
        );
    });

    return { status: 200 as const, changes: filtered };
}

function proposalHash({ userId, goalId }: Identity, revision: number, operations: Operation[]) {
    return hash([userId, goalId, revision, operations.map(operation => sortedJson(operation as unknown as Prisma.JsonValue))]);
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
        const deletedIds = new Set(result.changes.filter(c => c.action === 'DELETE').map(c => c.workoutId));
        const changesById = new Map(
            result.changes
                .filter(c => c.action !== 'ADD' && c.action !== 'DELETE')
                .map(change => [change.workoutId, change]),
        );
        const existingProposed = goal.workouts
            .filter(w => !deletedIds.has(w.id))
            .map(workout => {
                const change = changesById.get(workout.id);
                const after = change?.after ?? state(workout);
                return {
                    ...workout,
                    ...after,
                    ...(change?.contentAfter ?? {}),
                    scheduledDate: new Date(after.scheduledDate),
                };
            });
        const addedProposed = result.changes
            .filter(c => c.action === 'ADD')
            .map(c => ({
                id: c.workoutId,
                goalId: input.goalId,
                scheduledDate: new Date(c.after.scheduledDate),
                workoutType: c.contentAfter?.workoutType ?? WorkoutType.EASY,
                sport: c.contentAfter?.sport ?? 'RUN',
                description: c.contentAfter?.description ?? '',
                customName: c.contentAfter?.customName ?? null,
                targetDistance: c.after.targetDistance,
                targetDuration: c.after.targetDuration,
                plannedTss: c.after.plannedTss,
                structuredSteps: c.after.structuredSteps,
                isCompleted: false,
            }));
        const proposed = [...existingProposed, ...addedProposed]
            .sort((a, b) => a.scheduledDate.getTime() - b.scheduledDate.getTime());
        const fitness = proposed.length ? await tx.dailyFitness.findFirst({
            where: { userId: input.userId }, orderBy: { date: 'desc' }, select: { ctl: true, atl: true },
        }) : null;
        return {
            ...result, operations, basePlanRevision: goal.planRevision,
            proposalHash: proposalHash(input, goal.planRevision, operations),
            weeklyDeltas: weeklyDeltas(result.changes),
            safetyAdvisories: evaluateWorkoutScheduleSafety(proposed as Parameters<typeof evaluateWorkoutScheduleSafety>[0], fitness),
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

const receiptSchema = z.object({
    status: z.literal(200), receiptId: id, planRevision: int, appliedCount: int, changes: z.array(z.json()),
});

const contentSnapshotSchema = z.object({
    workoutType: z.enum(WorkoutType),
    sport: z.string(),
    customName: z.string().nullable(),
    description: z.string(),
    notes: z.string().nullable(),
    phase: z.enum(PlanPhase),
    targetFtpPercent: int.nullable(),
    targetPaceMinSecondsPerKm: z.number().nullable(),
    targetPaceMaxSecondsPerKm: z.number().nullable(),
    targetHrZone: int.nullable(),
});

// Only restore persisted workout fields. The database supplies a fresh revision and local date.
const deletedFieldsSchema = z.object({
    order: z.number().int(),
    targetPace: z.number().nullable(),
    targetHrZoneLabel: z.string().nullable(),
    targetHrMinBpm: z.number().int().nullable(),
    targetHrMaxBpm: z.number().int().nullable(),
    targetPaceZoneLabel: z.string().nullable(),
    targetPowerWatts: z.number().int().nullable(),
    targetPowerMinWatts: z.number().int().nullable(),
    targetPowerMaxWatts: z.number().int().nullable(),
    targetPowerZone: z.number().int().nullable(),
    targetCadenceRpm: z.number().int().nullable(),
    targetRpe: z.number().int().nullable(),
    completedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    linkedActivityId: z.string().nullable(),
    color: z.string().nullable(),
    intervalProgressionId: z.string().nullable(),
    groupId: z.string().nullable(),
    subGoalId: z.string().nullable(),
    displayDesc: z.string().nullable(),
    intensityZone: z.string().nullable(),
    adaptationType: z.string().nullable(),
}).partial();

const imagesSchema = z.array(z.object({
    kind: z.enum(['MOVE_REDUCE', 'ADD', 'MODIFY', 'DELETE']).optional(),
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
    modifyBefore: z.object({
        scheduledDate: z.iso.datetime().optional(),
        targetDuration: int.nullable(),
        targetDistance: z.number().nullable(),
        plannedTss: z.number().nullable(),
        structuredSteps: z.json(),
        content: contentSnapshotSchema,
    }).optional(),
    deletedWorkout: z.object({
        fields: deletedFieldsSchema.optional(),
        id: id,
        scheduledDate: z.iso.datetime(),
        targetDuration: int.nullable(),
        targetDistance: z.number().nullable(),
        plannedTss: z.number().nullable(),
        structuredSteps: z.json(),
        content: contentSnapshotSchema,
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
            const receipt = receiptSchema.parse(prior.result);
            const edit = prior.editMetadata as Record<string, unknown> | null;
            return edit?.undoResult ? { ...receipt, undone: true } : receipt;
        }
        const { planRevision } = await currentRevision(tx, goalId);
        if (expectedPlanRevision !== planRevision) return {
            ...failure(409, 'REVISION_CONFLICT'), expectedPlanRevision, currentPlanRevision: planRevision,
        };
        if (input.proposalHash !== expectedHash) return failure(409, 'PROPOSAL_HASH_MISMATCH');

        const existingIds = operations
            .filter((op): op is Exclude<Operation, { type: 'ADD' }> => op.type !== 'ADD')
            .map(op => op.workoutId);
        const workouts = existingIds.length > 0
            ? await tx.workout.findMany({ where: { goalId, id: { in: existingIds } } })
            : [];
        const result = computeChanges(workouts, operations);
        if (result.status !== 200) return result;

        const beforeDates = new Map(workouts.map(workout => [workout.id, workout.scheduledDate]));
        const images = [];
        for (const change of result.changes) {
            if (change.action === 'ADD' && change.addOperation && change.contentAfter) {
                const c = change.contentAfter;
                const created = await tx.workout.create({
                    data: {
                        goalId,
                        scheduledDate: new Date(change.after.scheduledDate),
                        workoutType: c.workoutType ?? WorkoutType.EASY,
                        sport: c.sport ?? 'RUN',
                        description: c.description ?? '',
                        customName: c.customName ?? null,
                        notes: c.notes ?? null,
                        phase: c.phase ?? PlanPhase.BASE,
                        targetDistance: change.after.targetDistance,
                        targetDuration: change.after.targetDuration,
                        targetFtpPercent: c.targetFtpPercent ?? null,
                        targetPaceMinSecondsPerKm: c.targetPaceMinSecondsPerKm ?? null,
                        targetPaceMaxSecondsPerKm: c.targetPaceMaxSecondsPerKm ?? null,
                        targetHrZone: c.targetHrZone ?? null,
                        structuredSteps: change.after.structuredSteps ?? Prisma.DbNull,
                    },
                    select: { id: true, revision: true },
                });
                images.push({ kind: 'ADD' as const, workoutId: created.id, postRevision: created.revision });
                continue;
            }

            if (change.action === 'DELETE' && change.contentBefore) {
                const beforeDate = beforeDates.get(change.workoutId)!;
                const c = change.contentBefore as ContentSnapshot;
                const removed = await tx.workout.delete({ where: { id: change.workoutId } });
                images.push({
                    kind: 'DELETE' as const,
                    workoutId: change.workoutId,
                    postRevision: change.workoutRevision,
                    deletedWorkout: {
                        fields: deletedFieldsSchema.parse({
                            ...removed,
                            createdAt: removed.createdAt?.toISOString(),
                            completedAt: removed.completedAt?.toISOString() ?? null,
                        }),
                        id: change.workoutId,
                        scheduledDate: beforeDate.toISOString(),
                        targetDuration: change.before.targetDuration,
                        targetDistance: change.before.targetDistance,
                        plannedTss: change.before.plannedTss,
                        structuredSteps: change.before.structuredSteps,
                        content: c,
                    },
                });
                continue;
            }

            if (change.action === 'MODIFY' && change.modifyOperation && change.contentBefore && change.contentAfter) {
                const { workoutId, before, after } = change;
                const moved = before.scheduledDate !== after.scheduledDate;
                if (moved) await setRevisionedDateWrite(tx, workoutId);
                const cAfter = change.contentAfter as ContentSnapshot;
                const cBefore = change.contentBefore as ContentSnapshot;
                const op = change.modifyOperation;
                const updated = await tx.workout.update({
                    where: { id: workoutId },
                    data: {
                        ...(moved && { scheduledDate: new Date(after.scheduledDate) }),
                        ...(before.plannedTss !== after.plannedTss && { plannedTss: after.plannedTss }),
                        ...(op.workoutType !== undefined && { workoutType: cAfter.workoutType, sport: cAfter.sport }),
                        ...(op.customName !== undefined && { customName: cAfter.customName }),
                        ...(op.description !== undefined && op.description !== null && { description: cAfter.description }),
                        ...(op.notes !== undefined && { notes: cAfter.notes }),
                        ...(op.phase !== undefined && { phase: cAfter.phase }),
                        ...(op.targetDistance !== undefined && { targetDistance: after.targetDistance }),
                        ...(op.targetDuration !== undefined && { targetDuration: after.targetDuration }),
                        ...(op.targetFtpPercent !== undefined && { targetFtpPercent: cAfter.targetFtpPercent }),
                        ...(op.targetPaceMin !== undefined && { targetPaceMinSecondsPerKm: cAfter.targetPaceMinSecondsPerKm }),
                        ...(op.targetPaceMax !== undefined && { targetPaceMaxSecondsPerKm: cAfter.targetPaceMaxSecondsPerKm }),
                        ...(op.targetHrZone !== undefined && { targetHrZone: cAfter.targetHrZone }),
                        ...(op.structuredSteps !== undefined && {
                            structuredSteps: after.structuredSteps ?? Prisma.DbNull,
                        }),
                    },
                    select: { revision: true },
                });
                images.push({
                    kind: 'MODIFY' as const,
                    workoutId,
                    postRevision: updated.revision,
                    ...(moved && { scheduledDate: beforeDates.get(workoutId)!.toISOString(), afterDate: after.scheduledDate }),
                    modifyBefore: {
                        ...(moved && { scheduledDate: beforeDates.get(workoutId)!.toISOString() }),
                        targetDuration: before.targetDuration,
                        targetDistance: before.targetDistance,
                        plannedTss: before.plannedTss,
                        structuredSteps: before.structuredSteps,
                        content: cBefore,
                    },
                });
                continue;
            }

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
                operation: 'apply_plan_change', snapshot: images as unknown as Prisma.InputJsonValue,
                editMetadata: { basePlanRevision: planRevision, proposalHash: expectedHash, operations } as unknown as Prisma.InputJsonValue,
            },
            select: { id: true },
        });
        const revision = await currentRevision(tx, goalId);
        const receipt = {
            status: 200 as const, receiptId, planRevision: revision.planRevision,
            appliedCount: result.changes.length, changes: result.changes,
        };
        await tx.planSnapshot.update({
            where: { id: receiptId },
            data: { result: receipt as unknown as Prisma.InputJsonValue },
        });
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
        const lookupIds = images.map(img => img.workoutId);
        const workouts = lookupIds.length > 0
            ? await tx.workout.findMany({
                where: { goalId, id: { in: lookupIds } },
                select: {
                    id: true, revision: true, isCompleted: true, scheduledDate: true, scheduledDateLocal: true,
                    targetDuration: true, targetDistance: true, plannedTss: true, structuredSteps: true,
                },
            })
            : [];
        const byId = new Map(workouts.map(workout => [workout.id, workout]));
        for (const image of images) {
            const current = byId.get(image.workoutId);
            if (image.kind === 'DELETE') {
                if (current) return {
                    ...failure(409, 'REVISION_CONFLICT'), workoutId: image.workoutId,
                    expectedWorkoutRevision: null, currentWorkoutRevision: current.revision,
                };
                continue;
            }
            const currentWorkoutRevision = current?.revision ?? null;
            if (!current) return {
                ...failure(409, 'REVISION_CONFLICT'), workoutId: image.workoutId,
                expectedWorkoutRevision: image.postRevision, currentWorkoutRevision,
            };
            if (current.isCompleted !== false) return {
                ...failure(409, 'WORKOUT_COMPLETED'), workoutId: image.workoutId,
            };
            if (currentWorkoutRevision !== image.postRevision) {
                if (image.kind === 'ADD' || image.kind === 'MODIFY') {
                    return {
                        ...failure(409, 'REVISION_CONFLICT'), workoutId: image.workoutId,
                        expectedWorkoutRevision: image.postRevision, currentWorkoutRevision,
                    };
                }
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
            if (image.kind === 'ADD') {
                await tx.workout.delete({ where: { id: image.workoutId } });
                continue;
            }
            if (image.kind === 'DELETE' && image.deletedWorkout) {
                const dw = image.deletedWorkout;
                await tx.workout.create({
                    data: {
                        ...dw.fields,
                        id: dw.id,
                        goalId,
                        scheduledDate: new Date(dw.scheduledDate),
                        workoutType: dw.content.workoutType,
                        sport: dw.content.sport,
                        customName: dw.content.customName,
                        description: dw.content.description,
                        notes: dw.content.notes,
                        phase: dw.content.phase,
                        targetDuration: dw.targetDuration,
                        targetDistance: dw.targetDistance,
                        plannedTss: dw.plannedTss,
                        targetFtpPercent: dw.content.targetFtpPercent,
                        targetPaceMinSecondsPerKm: dw.content.targetPaceMinSecondsPerKm,
                        targetPaceMaxSecondsPerKm: dw.content.targetPaceMaxSecondsPerKm,
                        targetHrZone: dw.content.targetHrZone,
                        structuredSteps: dw.structuredSteps ?? Prisma.DbNull,
                    },
                });
                continue;
            }
            if (image.kind === 'MODIFY' && image.modifyBefore) {
                const mb = image.modifyBefore;
                if (mb.scheduledDate) await setRevisionedDateWrite(tx, image.workoutId);
                await tx.workout.update({
                    where: { id: image.workoutId },
                    data: {
                        ...(mb.scheduledDate && { scheduledDate: new Date(mb.scheduledDate) }),
                        workoutType: mb.content.workoutType,
                        sport: mb.content.sport,
                        customName: mb.content.customName,
                        description: mb.content.description,
                        notes: mb.content.notes,
                        phase: mb.content.phase,
                        targetDuration: mb.targetDuration,
                        targetDistance: mb.targetDistance,
                        plannedTss: mb.plannedTss,
                        targetFtpPercent: mb.content.targetFtpPercent,
                        targetPaceMinSecondsPerKm: mb.content.targetPaceMinSecondsPerKm,
                        targetPaceMaxSecondsPerKm: mb.content.targetPaceMaxSecondsPerKm,
                        targetHrZone: mb.content.targetHrZone,
                        structuredSteps: mb.structuredSteps ?? Prisma.DbNull,
                    },
                });
                continue;
            }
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
    }).catch((error: unknown) => {
        // A related activity, progression or subgoal may have disappeared since deletion.
        // Handle this outside the transaction so earlier writes are rolled back.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
            return failure(409, 'REVISION_CONFLICT');
        }
        throw error;
    });
}
