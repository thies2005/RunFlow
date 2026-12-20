import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { applyPlanChange, previewPlanChange, undoPlanChange } from '../plan-change';

function createDbMock() {
    return {
        $transaction: jest.fn<Promise<unknown>, [(tx: unknown) => Promise<unknown>]>(),
        $queryRaw: jest.fn(),
        goal: { findFirst: jest.fn(), findUniqueOrThrow: jest.fn(), update: jest.fn() },
        workout: {
            findMany: jest.fn<Promise<unknown>, [{ where: { id: { in: string[] } } }]>(),
            update: jest.fn<Promise<unknown>, [{ where: { id: string }; data: Partial<ReturnType<typeof originalWorkout>> }]>(),
            create: jest.fn<Promise<unknown>, [{ data: Record<string, unknown> }]>(),
            delete: jest.fn<Promise<unknown>, [{ where: { id: string } }]>(),
        },
        planSnapshot: {
            findUnique: jest.fn(),
            findFirst: jest.fn<Promise<unknown>, [{ where: Record<string, unknown> }]>(),
            create: jest.fn<Promise<unknown>, [{ data: Record<string, unknown> }]>(),
            update: jest.fn<Promise<unknown>, [{ data: Record<string, unknown> }]>(),
        },
        dailyFitness: { findFirst: jest.fn() },
    };
}

jest.mock('@/lib/db', () => ({ prisma: createDbMock() }));

const db = prisma as unknown as ReturnType<typeof createDbMock>;
const identity = { userId: 'owner', goalId: 'goal' };
const time = (seconds: number) => ({ type: 'time', seconds });
const step = (kind: string, seconds: number) => ({ kind, duration: time(seconds), target: { type: 'free' } });
const tree = (warmup: number, work: number, recovery: number, rest: number, cooldown: number) => ({
    version: 2,
    source: 'engine',
    steps: [
        step('warmup', warmup),
        { kind: 'repeat', times: 2, setRest: time(rest), steps: [step('work', work), step('recovery', recovery)] },
        step('cooldown', cooldown),
    ],
});
const originalTree = tree(60, 120, 60, 30, 30);
const reducedTree = tree(45, 90, 45, 23, 22);
const reduce = { type: 'REDUCE', workoutId: 'w1', targetDurationSeconds: 360 };
const move = { type: 'MOVE', workoutId: 'w1', scheduledDate: '2026-12-07' };
const originalDate = new Date('2026-12-06T15:40:00Z');

function originalWorkout() {
    return {
        id: 'w1', revision: 7, isCompleted: false, workoutType: 'INTERVALS', sport: 'RUN',
        description: 'Intervals', customName: null, notes: null, phase: 'BASE',
        targetFtpPercent: null, targetPaceMinSecondsPerKm: null, targetPaceMaxSecondsPerKm: null, targetHrZone: null,
        scheduledDate: originalDate, scheduledDateLocal: new Date('2026-12-06'),
        targetDuration: 480, targetDistance: 1200, plannedTss: 10, structuredSteps: originalTree as Prisma.JsonValue,
    };
}
let workouts: ReturnType<typeof originalWorkout>[];
let revision: number;
let receipt: Record<string, unknown> | undefined;

beforeEach(() => {
    jest.resetAllMocks();
    workouts = [originalWorkout(), { ...originalWorkout(), id: 'unrelated', workoutType: 'EASY' }];
    revision = 14;
    receipt = undefined;
    // Model the database's workout and goal revision triggers.
    db.$transaction.mockImplementation(async callback => callback(db));
    db.$queryRaw.mockResolvedValue([{ requireWorkoutRevisions: true }]);
    db.goal.findFirst.mockImplementation(async () => ({ planRevision: revision, workouts }));
    db.goal.findUniqueOrThrow.mockImplementation(async () => ({ planRevision: revision }));
    db.dailyFitness.findFirst.mockResolvedValue(null);
    db.workout.findMany.mockImplementation(async args => {
        return workouts.filter(workout => args.where.id.in.includes(workout.id));
    });
    db.workout.update.mockImplementation(async ({ where, data }) => {
        const workout = workouts.find(row => row.id === where.id)!;
        Object.assign(workout, data);
        if (data.scheduledDate) workout.scheduledDateLocal = new Date(workout.scheduledDate.toISOString().slice(0, 10));
        workout.revision++;
        revision++;
        return workout;
    });
    db.workout.create.mockImplementation(async ({ data }) => {
        const created = {
            ...originalWorkout(),
            ...data,
            id: (data.id as string) ?? `created-${workouts.length + 1}`,
            revision,
            isCompleted: false,
            scheduledDateLocal: new Date((data.scheduledDate as Date).toISOString().slice(0, 10)),
        };
        workouts.push(created);
        revision++;
        return created;
    });
    db.workout.delete.mockImplementation(async ({ where }) => {
        const idx = workouts.findIndex(row => row.id === where.id);
        const [removed] = workouts.splice(idx, 1);
        revision++;
        return removed;
    });
    db.planSnapshot.findUnique.mockImplementation(async () => receipt ?? null);
    db.planSnapshot.findFirst.mockImplementation(async ({ where }) => (
        receipt && Object.entries(where).every(([key, value]) => receipt?.[key] === value)
            ? receipt : null
    ));
    db.planSnapshot.create.mockImplementation(async ({ data }) => {
        receipt = { ...data, id: 'receipt' };
        return receipt;
    });
    db.planSnapshot.update.mockImplementation(async ({ data }) => Object.assign(receipt!, data));
});

async function preview(operations: unknown = [reduce, move]) {
    const result = await previewPlanChange({ ...identity, operations });
    if (result.status !== 200) throw new Error(JSON.stringify(result));
    return result;
}

async function applyInput(operations: unknown = [reduce, move]) {
    const result = await preview(operations);
    return {
        ...identity, operations, expectedPlanRevision: result.basePlanRevision,
        proposalHash: result.proposalHash, idempotencyKey: 'key-1',
    };
}

test('previews exact changes and weekly deltas with a canonical hash and zero writes', async () => {
    workouts[1].workoutType = 'INTERVALS';
    workouts[1].plannedTss = 70;
    const result = await preview();
    expect(result.proposalHash).toMatch(/^[a-f0-9]{64}$/);
    expect((await preview([move, {
        targetDurationSeconds: 360, workoutId: 'w1', type: 'REDUCE',
    }])).proposalHash).toBe(result.proposalHash);
    expect(result.changes).toEqual([expect.objectContaining({
        workoutId: 'w1', workoutRevision: 7,
        before: {
            scheduledDate: '2026-12-06', targetDuration: 480, targetDistance: 1200,
            plannedTss: 10, structuredSteps: originalTree,
        },
        after: {
            scheduledDate: '2026-12-07', targetDuration: 360, targetDistance: null,
            plannedTss: null, structuredSteps: reducedTree,
        },
        reduction: expect.objectContaining({
            loadReason: 'missing_authoritative_intensity',
            originalStructuredHash: 'b225fce8e1e6420a5552a38784251233a1491333ba5be21a610a1f4f83df1007',
        }),
    })]);
    expect(result.weeklyDeltas).toEqual([
        { weekStart: '2026-11-30', distanceMetersDelta: -1200, durationSecondsDelta: -480, distanceIncomplete: false },
        { weekStart: '2026-12-07', distanceMetersDelta: 0, durationSecondsDelta: 360, distanceIncomplete: true },
    ]);
    expect(result.safetyAdvisories).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: 'consecutive_hard_days' }),
    ]));
    expect(db.goal.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'goal', userId: 'owner', deletedAt: null },
    }));
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.goal.update).not.toHaveBeenCalled();
    expect(db.workout.update).not.toHaveBeenCalled();
    expect(db.planSnapshot.create).not.toHaveBeenCalled();
    expect(db.planSnapshot.update).not.toHaveBeenCalled();
});

test('rejects stale revisions and mismatched hashes without mutating state', async () => {
    const input = await applyInput();
    expect(await applyPlanChange({ ...input, proposalHash: '0'.repeat(64) })).toMatchObject({
        status: 409, error: 'PROPOSAL_HASH_MISMATCH',
    });
    revision++;
    expect(await applyPlanChange(input)).toMatchObject({
        status: 409, error: 'REVISION_CONFLICT', expectedPlanRevision: 14, currentPlanRevision: 15,
    });
    expect(db.workout.update).not.toHaveBeenCalled();
    expect(db.planSnapshot.create).not.toHaveBeenCalled();
});

test('replays the same receipt and preserves the exact 360-second reduction', async () => {
    const input = await applyInput();
    const applied = await applyPlanChange(input);
    expect(applied).toMatchObject({ status: 200, receiptId: 'receipt', planRevision: 15, appliedCount: 1 });
    expect(workouts[0]).toMatchObject({ revision: 8, targetDuration: 360, structuredSteps: reducedTree });
    expect(await applyPlanChange({ ...input, operations: [move, reduce] })).toEqual(applied);
    expect((await preview([reduce])).changes).toEqual([]);
    expect(await applyPlanChange({ ...input, operations: [move] })).toMatchObject({
        status: 422, error: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(db.workout.update).toHaveBeenCalledTimes(1);
    expect(db.planSnapshot.create).toHaveBeenCalledTimes(1);
});

test('expands a repeat when rounding makes its iterations unequal and preserves source paths', async () => {
    const steps = [{ kind: 'repeat', times: 2, setRest: time(2), steps: [step('work', 2)] }];
    workouts[0].structuredSteps = { version: 2, source: 'engine', steps };
    const result = await preview([{ ...reduce, targetDurationSeconds: 5 }]);
    expect(result.changes[0].after.structuredSteps).toMatchObject({
        steps: [step('work', 2), { kind: 'recovery', label: 'Set Rest', duration: time(2) }, step('work', 1)],
    });
    expect(result.changes[0].reduction?.occurrencePaths).toEqual([
        '/steps/0/steps/0/duration', '/steps/0/setRest', '/steps/0/steps/0/duration',
    ]);
});

test('rejects unowned, completed, mixed-dimension and subminimum targets', async () => {
    db.goal.findFirst.mockResolvedValueOnce(null);
    expect(await previewPlanChange({ ...identity, operations: [reduce] })).toMatchObject({ status: 404 });
    expect(await previewPlanChange({ ...identity, operations: [{ ...reduce, workoutId: 'foreign' }] })).toMatchObject({
        status: 404, error: 'WORKOUT_NOT_FOUND',
    });
    workouts[0].isCompleted = true;
    expect(await previewPlanChange({ ...identity, operations: [reduce] })).toMatchObject({
        status: 422, error: 'WORKOUT_COMPLETED',
    });
    workouts[0].isCompleted = false;
    expect(await previewPlanChange({
        ...identity, operations: [{ ...reduce, targetDurationSeconds: 1 }],
    })).toMatchObject({ status: 422, error: 'UNSUPPORTED_REDUCTION' });
    workouts[0].structuredSteps = {
        ...originalTree, steps: [...originalTree.steps, { ...step('steady', 1), duration: {
            type: 'distance', meters: 200,
        } }],
    };
    expect(await previewPlanChange({ ...identity, operations: [reduce] })).toMatchObject({
        status: 422, error: 'UNSUPPORTED_REDUCTION',
    });
});

test('undo restores the exact timestamp and reduction before-image while preserving unrelated edits', async () => {
    const request = await applyInput();
    await applyPlanChange(request);
    const unrelated = workouts[1] = { ...workouts[1], revision: 8, description: 'Edited separately' };
    revision++;
    const input = { ...identity, receiptId: 'receipt' };
    expect(await undoPlanChange(input)).toEqual({ status: 200, receiptId: 'receipt', undoneCount: 1, planRevision: 17 });
    expect(workouts[0]).toEqual({ ...originalWorkout(), revision: 9 });
    expect(workouts[1]).toBe(unrelated);
    expect(await applyPlanChange(request)).toMatchObject({ receiptId: 'receipt', undone: true });
    // Replaying an already-undone receipt returns the recorded undo result without touching the workout,
    // even if a later edit moves or modifies the workout again.
    workouts[0] = { ...workouts[0], revision: 10, description: 'Later independent edit' };
    expect(await undoPlanChange(input)).toEqual({ status: 200, receiptId: 'receipt', undoneCount: 1, planRevision: 17 });
    expect(workouts[0]).toMatchObject({ revision: 10, description: 'Later independent edit' });
});

test('undo checks every post-apply modified field before restoring any workout', async () => {
    const otherMove = { ...move, workoutId: 'unrelated' };
    await applyPlanChange(await applyInput([reduce, move, otherMove]));
    // Changing an intersecting field (scheduledDate) rejects undo with 409 before any update.
    workouts[1].scheduledDate = new Date('2026-12-20T00:00:00.000Z');
    workouts[1].scheduledDateLocal = new Date('2026-12-20T00:00:00.000Z');
    workouts[1].revision++;
    revision++;
    expect(await undoPlanChange({ ...identity, receiptId: 'receipt' })).toMatchObject({
        status: 409, workoutId: 'unrelated', expectedWorkoutRevision: 8, currentWorkoutRevision: 9,
    });
    expect(workouts[0].structuredSteps).toEqual(reducedTree);
    expect(db.workout.update).toHaveBeenCalledTimes(2);
});

test('undo preserves an unrelated field edit on the same workout', async () => {
    await applyPlanChange(await applyInput([move]));
    workouts[0] = { ...workouts[0], revision: workouts[0].revision + 1, description: 'Added athlete notes' };
    revision++;
    expect(await undoPlanChange({ ...identity, receiptId: 'receipt' })).toEqual({
        status: 200, receiptId: 'receipt', undoneCount: 1, planRevision: 17,
    });
    expect(workouts[0].scheduledDate).toEqual(originalWorkout().scheduledDate);
    expect(workouts[0].description).toBe('Added athlete notes');
});

test('supports ADD, MODIFY content, and DELETE with clean undo rollback', async () => {
    const ops = [
        {
            type: 'ADD' as const,
            scheduledDate: '2026-12-08',
            workoutType: 'TEMPO' as const,
            customName: 'Threshold Cruise',
            description: '3x10m @ LT',
            targetDuration: 3600,
            targetDistance: 12000,
            targetHrZone: 4,
        },
        {
            type: 'MODIFY' as const,
            workoutId: 'w1',
            customName: '5x1000m VO2',
            description: '5x1000m @ 3:55/km',
            targetHrZone: 5,
        },
        {
            type: 'DELETE' as const,
            workoutId: 'unrelated',
        },
    ];
    const applied = await applyPlanChange(await applyInput(ops));
    expect(applied).toMatchObject({ status: 200, appliedCount: 3 });
    expect(workouts.find(w => w.customName === 'Threshold Cruise')).toBeTruthy();
    expect(workouts.find(w => w.id === 'w1')).toMatchObject({ customName: '5x1000m VO2', targetHrZone: 5 });
    expect(workouts.find(w => w.id === 'unrelated')).toBeUndefined();

    const undone = await undoPlanChange({ ...identity, receiptId: 'receipt' });
    expect(undone).toMatchObject({ status: 200, undoneCount: 3 });
    expect(workouts.find(w => w.customName === 'Threshold Cruise')).toBeUndefined();
    expect(workouts.find(w => w.id === 'w1')).toMatchObject({ customName: null, description: 'Intervals', targetHrZone: null });
    expect(workouts.find(w => w.id === 'unrelated')).toBeTruthy();
});

test('undo restores deleted workout metadata with a fresh trigger revision', async () => {
    const fields = { order: 4, targetPowerWatts: 210, groupId: 'group', color: 'blue' };
    Object.assign(workouts[0], fields);
    await applyPlanChange(await applyInput([{ type: 'DELETE', workoutId: 'w1' }]));
    const restoreRevision = revision;
    expect(await undoPlanChange({ ...identity, receiptId: 'receipt' })).toMatchObject({ status: 200 });
    expect(workouts.find(w => w.id === 'w1')).toMatchObject({ ...fields, revision: restoreRevision });
});

test('undo rejects a reused workout ID before reversing any writes', async () => {
    await applyPlanChange(await applyInput([{ type: 'DELETE', workoutId: 'w1' }]));
    workouts.push(originalWorkout());
    expect(await undoPlanChange({ ...identity, receiptId: 'receipt' })).toMatchObject({
        status: 409, error: 'REVISION_CONFLICT',
    });
    expect(db.workout.create).not.toHaveBeenCalled();
});

test.each([move, reduce])('rejects ambiguous MODIFY paired with $type', async operation => {
    const operations = [operation, { type: 'MODIFY', workoutId: 'w1', notes: 'new notes' }];
    expect(await previewPlanChange({ ...identity, operations })).toMatchObject({ status: 422 });
});

test('moves and clears structured steps on MODIFY and restores both on undo', async () => {
    const operation = { ...move, type: 'MODIFY', workoutType: 'SWIM_DRILL', structuredSteps: null };
    await applyPlanChange(await applyInput([operation]));
    expect(workouts[0]).toMatchObject({ sport: 'SWIM', plannedTss: null, scheduledDate: new Date(move.scheduledDate) });
    expect(db.workout.update.mock.calls[0][0].data.structuredSteps).toBe(Prisma.DbNull);
    await undoPlanChange({ ...identity, receiptId: 'receipt' });
    expect(workouts[0]).toMatchObject({ sport: 'RUN', plannedTss: 10, scheduledDate: originalDate, structuredSteps: originalTree });
    expect(db.$queryRaw.mock.calls.filter(([sql]) => String(sql).includes('set_config'))).toHaveLength(2);
});

test('undo returns a conflict if a deleted workout reference disappeared', async () => {
    await applyPlanChange(await applyInput([{ type: 'DELETE', workoutId: 'w1' }]));
    db.workout.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError(
        'Missing progression', { code: 'P2003', clientVersion: 'test' },
    ));
    expect(await undoPlanChange({ ...identity, receiptId: 'receipt' })).toMatchObject({
        status: 409, error: 'REVISION_CONFLICT',
    });
});
