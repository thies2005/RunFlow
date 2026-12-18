/**
 * @jest-environment node
 */

import { POST } from '../route';
import { NextRequest } from 'next/server';

// Provide the generated enum objects so the route module can build its Zod
// nativeEnum schemas at load time.
jest.mock('@/generated/prisma/client', () => ({
    WorkoutType: {
        EASY: 'EASY',
        LONG_RUN: 'LONG_RUN',
        TEMPO: 'TEMPO',
        INTERVALS: 'INTERVALS',
        FARTLEK: 'FARTLEK',
        REPETITIONS: 'REPETITIONS',
        RECOVERY: 'RECOVERY',
        RACE: 'RACE',
        REST: 'REST',
        CROSS_TRAIN: 'CROSS_TRAIN',
        RIDE: 'RIDE',
        SWIM: 'SWIM',
        STRENGTH: 'STRENGTH',
        OTHER: 'OTHER',
        BRICK: 'BRICK',
        OPEN_WATER_SWIM: 'OPEN_WATER_SWIM',
        LONG_RIDE: 'LONG_RIDE',
        RIDE_INTERVALS: 'RIDE_INTERVALS',
        SWIM_DRILL: 'SWIM_DRILL',
        TRANSITION_PRACTICE: 'TRANSITION_PRACTICE',
        DOUBLE_DAY: 'DOUBLE_DAY',
    },
    PlanPhase: {
        BASE: 'BASE',
        BUILD: 'BUILD',
        PEAK: 'PEAK',
        TAPER: 'TAPER',
        RACE_WEEK: 'RACE_WEEK',
        RECOVERY: 'RECOVERY',
        ENDURANCE: 'ENDURANCE',
        MENTAL_PREP: 'MENTAL_PREP',
        TUNE_UP: 'TUNE_UP',
        MAINTAIN: 'MAINTAIN',
    },
    RaceType: {
        CUSTOM_DISTANCE: 'CUSTOM_DISTANCE',
        FIVE_K: 'FIVE_K',
        TEN_K: 'TEN_K',
        HALF_MARATHON: 'HALF_MARATHON',
        MARATHON: 'MARATHON',
        SPRINT_TRI: 'SPRINT_TRI',
        FULL_IRONMAN: 'FULL_IRONMAN',
    },
    PlanCreationMode: {
        EXPERT_MANUAL: 'EXPERT_MANUAL',
        GUIDED: 'GUIDED',
        AI_ASSISTED: 'AI_ASSISTED',
        STANDARD_BUILDER: 'STANDARD_BUILDER',
        CSV_IMPORT: 'CSV_IMPORT',
    },
}));

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(),
        planImportRequest: { findUnique: jest.fn(), create: jest.fn() },
        goal: {
            create: jest.fn(),
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
        },
        workout: {
            create: jest.fn(),
            createMany: jest.fn(),
        },
    },
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { settings: { limit: 10, windowSeconds: 60, prefix: 'settings' } },
    rateLimitHeaders: jest.fn(() => ({})),
}));

jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));

jest.mock('@/lib/plans/snapshot', () => ({
    createSnapshot: jest.fn(),
}));

import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { checkRateLimitAsync, getClientIdentifier } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';

function buildRequest(body: unknown, key?: string): NextRequest {
    return new NextRequest('http://localhost/api/plans/import', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
    });
}

function validBody(overrides: Record<string, unknown> = {}) {
    return {
        name: 'Berlin Marathon',
        raceType: 'MARATHON',
        raceDate: '2026-09-27',
        planStartDate: '2026-06-01',
        sport: 'RUN',
        planWeeks: 16,
        taperWeeks: 2,
        peakWeeks: 3,
        buildWeeks: 4,
        currentVdot: 47.5,
        weeklyMileageGoal: 58000,
        runsPerWeek: 5,
        creationMode: 'EXPERT_MANUAL',
        workouts: [
            {
                localId: 'local-w1',
                scheduledDate: '2026-06-01',
                workoutType: 'BRICK',
                phase: 'MENTAL_PREP',
                description: 'Bike 40k + run 10k',
                targetDistance: 50000,
                targetPace: 245,
                targetDuration: 6800,
                order: 0,
            },
            {
                localId: 'local-w2',
                scheduledDate: '2026-06-02',
                workoutType: 'TEMPO',
                phase: 'BUILD',
                description: 'Tempo run – 8 km at 4:05/km',
                structuredSteps: { version: 1, source: 'generated-plan', steps: [{ type: 'work', name: '3x1K' }] },
                order: 1,
            },
        ],
        ...overrides,
    };
}

describe('POST /api/plans/import', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (getClientIdentifier as jest.Mock).mockReturnValue('test-client');
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1', authMethod: 'jwt' });
        // No previously imported plan with this key by default.
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue(null);
        (prisma.planImportRequest.findUnique as jest.Mock).mockResolvedValue(null);

        // $transaction runs the callback against the same mocked prisma.
        (prisma.$transaction as jest.Mock).mockImplementation(
            async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma),
        );
        let goalSeq = 0;
        (prisma.goal.create as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
            id: `goal-server-${++goalSeq}`,
            ...data,
        }));
        (prisma.workout.createMany as jest.Mock).mockImplementation(async ({ data }: { data: Array<Record<string, unknown>> }) => ({
            count: data.length,
        }));
    });

    function insertedWorkouts(): Array<Record<string, unknown>> {
        return (prisma.workout.createMany as jest.Mock).mock.calls.flatMap(
            ([{ data }]: [{ data: Array<Record<string, unknown>> }]) => data,
        );
    }

    // Capture the actual write payload to model a committed import whose
    // response never reached the device. Further assertions cover retries only.
    async function committedImport(key?: string) {
        const response = await POST(buildRequest(validBody(), key));
        expect(response.status).toBe(201);
        const { goalId, idMap } = await response.json();
        const { payloadHash } = (prisma.planImportRequest.create as jest.Mock).mock.calls[0][0].data;
        const goal = {
            ...(prisma.goal.create as jest.Mock).mock.calls[0][0].data,
            id: goalId, importIdMap: idMap, importRequests: [{ payloadHash }],
            workouts: insertedWorkouts().map((data) => ({
                ...data, structuredSteps: data.structuredSteps ?? null,
            })),
        };
        jest.clearAllMocks();
        return goal;
    }

    it('creates the goal + workouts verbatim and returns the id map', async () => {
        const res = await POST(buildRequest(validBody()));
        expect(res.status).toBe(201);
        expect(invalidateUserDashboardCache).toHaveBeenCalledWith('user-1');

        const json = await res.json();
        const rows = insertedWorkouts();
        expect(rows).toHaveLength(2);
        expect(json.goalId).toBe('goal-server-1');
        expect(json.idMap).toEqual({
            'local-w1': rows[0].id,
            'local-w2': rows[1].id,
        });
        expect(typeof rows[0].id).toBe('string');
        expect(typeof rows[1].id).toBe('string');
        expect(rows[0].id).not.toBe(rows[1].id);

        // goal scalars land in the prisma create data, owned by the caller
        const goalData = (prisma.goal.create as jest.Mock).mock.calls[0][0].data;
        expect(goalData.userId).toBe('user-1');
        expect(goalData.name).toBe('Berlin Marathon');
        expect(goalData.raceType).toBe('MARATHON');
        expect(goalData.sport).toBe('RUN');
        expect(goalData.planWeeks).toBe(16);
        expect(goalData.currentVdot).toBe(47.5);
        expect(goalData.weeklyMileageGoal).toBe(58000);
        expect(goalData.creationMode).toBe('EXPERT_MANUAL');
        expect(goalData.raceDate).toEqual(new Date('2026-09-27'));
        expect(goalData.planStartDate).toEqual(new Date('2026-06-01'));

        // workouts are created with the raw enum values preserved, order kept
        const w1 = rows[0];
        expect(w1.goalId).toBe('goal-server-1');
        expect(w1.workoutType).toBe('BRICK');
        expect(w1.phase).toBe('MENTAL_PREP');
        expect(w1.scheduledDate).toEqual(new Date('2026-06-01'));
        expect(w1.order).toBe(0);
        expect(w1.targetDistance).toBe(50000);
        expect(w1.targetPace).toBe(245);
        expect(w1.targetDuration).toBe(6800);
        const w2 = rows[1];
        expect(w2.workoutType).toBe('TEMPO');
        expect(w2.phase).toBe('BUILD');
        expect(w2.structuredSteps).toEqual({
            version: 1,
            source: 'generated-plan',
            steps: [{ type: 'work', name: '3x1K' }],
        });
        expect(w2.order).toBe(1);

        // initial snapshot mirrors the plan-advanced mutation routes
        expect(createSnapshot).toHaveBeenCalledWith(
            'goal-server-1',
            'Initial snapshot of imported plan',
            'plan_import',
            prisma,
        );
    });

    it('auto-converts a km-shaped weeklyMileageGoal and defaults creationMode', async () => {
        const body = validBody();
        delete (body as Record<string, unknown>).creationMode;
        body.weeklyMileageGoal = 58;
        await POST(buildRequest(body));
        const goalData = (prisma.goal.create as jest.Mock).mock.calls[0][0].data;
        expect(goalData.weeklyMileageGoal).toBe(58000);
        expect(goalData.creationMode).toBe('EXPERT_MANUAL'); // schema default
    });

    it('returns 400 on an unknown workoutType and writes nothing', async () => {
        const body = validBody();
        (body.workouts as Array<Record<string, unknown>>)[0].workoutType = 'POOL_RUN';
        const res = await POST(buildRequest(body));
        expect(res.status).toBe(400);
        expect(prisma.goal.create).not.toHaveBeenCalled();
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
        expect(createSnapshot).not.toHaveBeenCalled();
    });

    it('returns 400 on an unknown phase', async () => {
        const body = validBody();
        (body.workouts as Array<Record<string, unknown>>)[1].phase = 'SUPERCOMPENSATION';
        const res = await POST(buildRequest(body));
        expect(res.status).toBe(400);
        expect(prisma.goal.create).not.toHaveBeenCalled();
    });

    it('returns 400 on duplicate localIds', async () => {
        const body = validBody();
        (body.workouts as Array<Record<string, unknown>>)[1].localId = 'local-w1';
        const res = await POST(buildRequest(body));
        expect(res.status).toBe(400);
        expect(prisma.goal.create).not.toHaveBeenCalled();
    });

    // The legacy importKey joins the sorted localIds with "\n", so an id that
    // carries a line break could produce the digest of a different list (e.g.
    // ["a", "b\nc"] vs ["a\nb", "c"]) and replay another plan's id map.
    it.each(['local-w2\nlocal-w3', 'local-w2\rlocal-w3', 'local-w2\r\nlocal-w3'])(
        'returns 400 for a line-break-bearing localId %j before the importKey is derived',
        async (localId) => {
            const body = validBody();
            (body.workouts as Array<Record<string, unknown>>)[1].localId = localId;

            const res = await POST(buildRequest(body));

            expect(res.status).toBe(400);
            expect(prisma.goal.findFirst).not.toHaveBeenCalled();
            expect(prisma.goal.create).not.toHaveBeenCalled();
            expect(prisma.workout.createMany).not.toHaveBeenCalled();
            expect(createSnapshot).not.toHaveBeenCalled();
        },
    );

    it('rejects both halves of a colliding localId pair instead of replaying the other plan', async () => {
        const withLocalIds = (localIds: string[]) => validBody({
            workouts: (validBody().workouts as Array<Record<string, unknown>>).map((w, i) => ({ ...w, localId: localIds[i] })),
        });
        // ['a', 'b\nc'] and ['a\nb', 'c'] used to hash to the same newline-joined importKey,
        // so the second import replayed the first plan's id map.
        for (const localIds of [['a', 'b\nc'], ['a\nb', 'c']]) {
            expect((await POST(buildRequest(withLocalIds(localIds)))).status).toBe(400);
        }
        expect(prisma.goal.findFirst).not.toHaveBeenCalled();
        expect(prisma.goal.create).not.toHaveBeenCalled();
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
    });

    it('accepts a 501-workout list across two batched createMany calls', async () => {
        const workouts = Array.from({ length: 501 }, (_, i) => ({
            localId: `w-${i}`,
            scheduledDate: '2026-06-01',
            workoutType: 'EASY',
            phase: 'BASE',
            description: 'Easy',
            order: i,
        }));
        const res = await POST(buildRequest(validBody({ workouts })));
        expect(res.status).toBe(201);
        expect(prisma.workout.createMany).toHaveBeenCalledTimes(2);
    });

    it('returns 400 when the workout list is empty', async () => {
        const res = await POST(buildRequest(validBody({ workouts: [] })));
        expect(res.status).toBe(400);
        expect(prisma.goal.create).not.toHaveBeenCalled();
    });

    it('returns 401 for unauthenticated callers', async () => {
        (getAuthenticatedUser as jest.Mock).mockResolvedValue(null);
        const res = await POST(buildRequest(validBody()));
        expect(res.status).toBe(401);
        expect(prisma.goal.create).not.toHaveBeenCalled();
    });

    it('stores the importKey and persists the id map for replay', async () => {
        await POST(buildRequest(validBody()));

        const goalData = (prisma.goal.create as jest.Mock).mock.calls[0][0].data;
        expect(typeof goalData.importKey).toBe('string');
        expect(goalData.importKey).toHaveLength(64); // sha256 hex

        // the id map written back is the one returned to the client
        const updateCall = (prisma.goal.update as jest.Mock).mock.calls[0][0];
        expect(updateCall.where).toEqual({ id: 'goal-server-1' });
        const rows = insertedWorkouts();
        expect(updateCall.data.importIdMap).toEqual({
            'local-w1': rows[0].id,
            'local-w2': rows[1].id,
        });
    });

    it('replays a keyless retry of the same plan instead of duplicating it', async () => {
        const goal = await committedImport();
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue(goal);

        const res = await POST(buildRequest(validBody()));
        expect(res.status).toBe(200);

        const json = await res.json();
        expect(json.goalId).toBe(goal.id);
        expect(json.idMap).toEqual(goal.importIdMap);
        expect(prisma.planImportRequest.create).not.toHaveBeenCalled();
        expect(json.replayed).toBe(true);

        // nothing was created — the whole point of the replay
        expect(prisma.goal.create).not.toHaveBeenCalled();
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
        expect(createSnapshot).not.toHaveBeenCalled();
    });

    it('replays when a concurrent import wins the unique-key race (P2002)', async () => {
        const winner = await committedImport();
        // pre-check sees nothing…
        (prisma.goal.findFirst as jest.Mock).mockResolvedValueOnce(null);
        // …but the insert collides with a concurrent winner…
        (prisma.goal.create as jest.Mock).mockRejectedValueOnce(
            Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
        );
        // …whose row is found in the catch path.
        (prisma.goal.findFirst as jest.Mock).mockResolvedValueOnce({
            ...winner, id: 'goal-winner',
            importIdMap: { 'local-w1': 'workout-x', 'local-w2': 'workout-y' },
        });

        const res = await POST(buildRequest(validBody()));
        expect(res.status).toBe(200);

        const json = await res.json();
        expect(json.goalId).toBe('goal-winner');
        expect(json.replayed).toBe(true);
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
    });

    it('persists custom race distance from offline plans in meters', async () => {
        const res = await POST(buildRequest(validBody({ raceType: 'CUSTOM_DISTANCE', customDistanceM: 60500 })));
        expect(res.status).toBe(201);
        expect(prisma.goal.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ raceType: 'CUSTOM_DISTANCE', customDistanceM: 60500 }),
        });
    });

    it('imports a plan with different workout localIds as a fresh plan', async () => {
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue(null);

        const body = validBody();
        (body.workouts as Array<Record<string, unknown>>)[0].localId = 'local-other';
        const res = await POST(buildRequest(body));

        expect(res.status).toBe(201);
        expect(prisma.goal.create).toHaveBeenCalled();
    });

    it('computes distinct importKey hashes for two different users with identical localIds (RF-21)', async () => {
        (getAuthenticatedUser as jest.Mock).mockResolvedValueOnce({ id: 'user-1', authMethod: 'jwt' });
        await POST(buildRequest(validBody()));
        const key1 = (prisma.goal.create as jest.Mock).mock.calls[0][0].data.importKey;

        (getAuthenticatedUser as jest.Mock).mockResolvedValueOnce({ id: 'user-2', authMethod: 'jwt' });
        await POST(buildRequest(validBody()));
        const key2 = (prisma.goal.create as jest.Mock).mock.calls[1][0].data.importKey;

        expect(key1).not.toBe(key2);
    });

    it('replays a canonical payload despite reordered nested keys and rejects an edited payload', async () => {
        const body = validBody();
        const key = 'import-device-1';
        expect((await POST(buildRequest(body, key))).status).toBe(201);

        const createBinding = (prisma.planImportRequest.create as jest.Mock).mock.calls[0][0].data;
        expect(createBinding).toMatchObject({ userId: 'user-1', key, goalId: 'goal-server-1', payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
        (prisma.planImportRequest.findUnique as jest.Mock).mockResolvedValue({
            payloadHash: createBinding.payloadHash,
            goal: { id: 'goal-server-1', userId: 'user-1', importRequests: [createBinding], importIdMap: { 'local-w1': 'workout-server-1' } },
        });
        const reordered = {
            workouts: body.workouts.map(workout => Object.fromEntries(Object.entries(workout).reverse())),
            ...Object.fromEntries(Object.entries(body).filter(([field]) => field !== 'workouts').reverse()),
        };
        expect(await (await POST(buildRequest(reordered, key))).json()).toMatchObject({
            goalId: 'goal-server-1', replayed: true,
        });

        const edited = await POST(buildRequest({ ...body, name: 'Edited retry' }, key));
        expect(edited.status).toBe(422);
        expect(await edited.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
        expect(prisma.goal.create).toHaveBeenCalledTimes(1);
    });

    it('binds a different explicit key to the existing legacy source-ID mapping', async () => {
        const goal = await committedImport();
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue({ ...goal, importRequests: [] });
        (prisma.goal.findUnique as jest.Mock).mockResolvedValue(goal);
        const replay = await POST(buildRequest(validBody(), 'different-key'));
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual({
            goalId: goal.id, idMap: goal.importIdMap, replayed: true,
        });
        expect(prisma.planImportRequest.create).toHaveBeenCalledWith({
            data: { userId: 'user-1', key: 'different-key', goalId: goal.id, payloadHash: expect.any(String) },
        });
        expect(prisma.goal.create).not.toHaveBeenCalled();
    });

    it.each([
        ['original-key', 'edited-key'],
        ['original-key', undefined],
        [undefined, 'edited-key'],
        [undefined, undefined],
    ])('rejects edited workouts with unchanged IDs after a lost response (%s → %s)', async (before, after) => {
        const goal = await committedImport(before);
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue(goal);
        const edited = validBody();
        edited.workouts[0].targetDuration = 3600;
        const response = await POST(buildRequest(edited, after));

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ code: 'PLAN_IMPORT_CONFLICT', error: expect.any(String) });
        expect(prisma.planImportRequest.create).not.toHaveBeenCalled();
        expect(prisma.goal.create).not.toHaveBeenCalled();
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
        expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
    });

    it('rejects a conflicting source-ID winner on the unique-key retry', async () => {
        const winner = await committedImport('first');
        (prisma.goal.findFirst as jest.Mock).mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
        (prisma.goal.create as jest.Mock).mockRejectedValueOnce(
            Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
        );

        const response = await POST(buildRequest(validBody({ name: 'Edited' }), 'edited'));
        expect(response.status).toBe(409);
        expect(prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(prisma.planImportRequest.create).not.toHaveBeenCalled();
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
    });

    it('replays equivalent data with a different key but rejects a renamed plan', async () => {
        const goal = await committedImport('first');
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue(goal);
        const reordered = Object.fromEntries(Object.entries(validBody()).reverse());
        const response = await POST(buildRequest(reordered, 'equivalent'));
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ replayed: true, idMap: goal.importIdMap });
        expect((await POST(buildRequest(validBody({ name: 'Edited' }), 'edited'))).status).toBe(409);
        expect(prisma.planImportRequest.create).toHaveBeenCalledTimes(1);
    });

    it('rejects edits to legacy imports without a saved hash', async () => {
        const goal = await committedImport();
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue({ ...goal, importRequests: [] });
        (prisma.goal.findUnique as jest.Mock).mockResolvedValue(goal);
        const edited = validBody();
        edited.workouts[1].scheduledDate = '2026-07-14';
        expect((await POST(buildRequest(edited, 'edited'))).status).toBe(409);
        expect(prisma.planImportRequest.create).not.toHaveBeenCalled();
    });

    it('rejects ambiguous historical bindings even when the explicit key matches', async () => {
        const goal = await committedImport('original');
        const { payloadHash } = goal.importRequests[0];
        goal.importRequests.push({ payloadHash: 'different' });
        (prisma.planImportRequest.findUnique as jest.Mock).mockResolvedValue({ goal, payloadHash });
        expect((await POST(buildRequest(validBody(), 'original'))).status).toBe(409);
    });

    it('checks a concurrent explicit-key winner before looking up the source IDs again', async () => {
        (prisma.planImportRequest.create as jest.Mock).mockRejectedValueOnce(
            Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
        );
        (prisma.planImportRequest.findUnique as jest.Mock).mockResolvedValueOnce(null).mockResolvedValueOnce({
            payloadHash: 'hash-of-another-payload',
            goal: { id: 'winner-goal', userId: 'user-1', importIdMap: { 'other-local-id': 'other-workout' } },
        });
        const response = await POST(buildRequest(validBody(), 'concurrent-key'));

        expect(response.status).toBe(422);
        expect(prisma.goal.findFirst).toHaveBeenCalledTimes(1);
        expect(prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
        expect(createSnapshot).not.toHaveBeenCalled();
    });

    it('fails the import transaction if the initial snapshot cannot be created', async () => {
        (createSnapshot as jest.Mock).mockRejectedValueOnce(new Error('Snapshot write failed'));
        const response = await POST(buildRequest(validBody(), 'snapshot-failure'));

        expect(response.status).toBe(500);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(createSnapshot).toHaveBeenCalledWith('goal-server-1', expect.any(String), 'plan_import', prisma);
        expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
    });

    it('preserves Android race calibrations below VDOT 20 and rejects non-positive values', async () => {
        expect((await POST(buildRequest(validBody({ currentVdot: 18.9 })))).status).toBe(201);
        expect((prisma.goal.create as jest.Mock).mock.calls[0][0].data.currentVdot).toBe(18.9);
        expect((await POST(buildRequest(validBody({ currentVdot: 0 })))).status).toBe(400);
    });

    it('accepts Android duration-only workouts and the zero lower bound of heart-rate zone 1', async () => {
        const body = validBody();
        Object.assign(body.workouts[0], { workoutType: 'STRENGTH', targetDistance: 0, targetDuration: 1800 });
        Object.assign(body.workouts[1], { workoutType: 'RECOVERY', targetHrZone: 1, targetHrMinBpm: 0, targetHrMaxBpm: 120 });
        expect((await POST(buildRequest(body))).status).toBe(201);
        const rows = insertedWorkouts();
        expect(rows[0]).toMatchObject({ targetDistance: null, targetDuration: 1800 });
        expect(rows[1]).toMatchObject({ targetHrZone: 1, targetHrMinBpm: 0, targetHrMaxBpm: 120 });
    });

    it.each(['targetDistance', 'targetHrMinBpm'])('rejects a negative %s', async field => {
        const body = validBody();
        Object.assign(body.workouts[0], { [field]: -1 });
        expect((await POST(buildRequest(body))).status).toBe(400);
        expect(prisma.goal.create).not.toHaveBeenCalled();
    });

    it('preserves cycling power, cadence, RPE, TSS fields and accepts weeklyMileageGoal: 0', async () => {
        const body = validBody({
            sport: 'TRIATHLON',
            weeklyMileageGoal: 0,
            workouts: [
                {
                    localId: 'bike-1',
                    scheduledDate: '2026-06-02',
                    workoutType: 'RIDE_INTERVALS',
                    phase: 'BUILD',
                    sport: 'BIKE',
                    targetDuration: 3600,
                    targetPowerWatts: 240,
                    targetPowerMinWatts: 225,
                    targetPowerMaxWatts: 255,
                    targetPowerZone: 4,
                    targetFtpPercent: 95,
                    targetCadenceRpm: 90,
                    targetRpe: 8,
                    plannedTss: 82.5,
                },
            ],
        });

        const response = await POST(buildRequest(body, 'bike-fields-key'));
        expect(response.status).toBe(201);
        expect(prisma.goal.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                weeklyMileageGoal: null,
            }),
        }));
        expect(insertedWorkouts()[0]).toMatchObject({
            targetPowerWatts: 240,
            targetPowerMinWatts: 225,
            targetPowerMaxWatts: 255,
            targetPowerZone: 4,
            targetFtpPercent: 95,
            targetCadenceRpm: 90,
            targetRpe: 8,
            plannedTss: 82.5,
        });
    });

    it('bounds streamed bodies and rejects malformed or deeply nested inputs before opening a transaction', async () => {
        for (const [body, status] of [
            [' '.repeat(16 * 1024 * 1024 + 1), 413],
            ['{', 400],
            ['['.repeat(5000) + ']'.repeat(5000), 400],
        ] as const) {
            const response = await POST(new NextRequest('http://localhost/api/plans/import', { method: 'POST', body }));
            expect(response.status).toBe(status);
        }
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('bounds expanded steps in legacy and versioned repeats', async () => {
        for (const group of [{ times: 30, kind: 'repeat' }, { repeat: 30, type: 'repeat' }]) {
            const structuredSteps = { steps: [{ ...group, steps: [{ ...group, steps: [{}] }] }] };
            const workouts = [{ ...validBody().workouts[0], structuredSteps }];
            expect((await POST(buildRequest(validBody({ workouts })))).status).toBe(400);
        }
        expect(prisma.goal.create).not.toHaveBeenCalled();
    });

    it('imports multi-sport plans exceeding 500 workouts via batched createMany', async () => {
        const workouts = Array.from({ length: 3328 }, (_, i) => ({
            localId: `local-bulk-${i}`,
            scheduledDate: new Date(Date.UTC(2026, 5, 1 + Math.floor(i / 2))).toISOString().slice(0, 10),
            workoutType: i % 2 === 0 ? 'EASY' : 'RIDE_INTERVALS',
            phase: 'BASE',
            sport: i % 2 === 0 ? 'RUN' : 'BIKE',
            order: i,
        }));
        const response = await POST(buildRequest(validBody({ sport: 'TRIATHLON', planWeeks: 52, workouts }), 'bulk-3328-key'));
        expect(response.status).toBe(201);
        const json = await response.json();
        expect(Object.keys(json.idMap)).toHaveLength(3328);
        expect(prisma.workout.createMany).toHaveBeenCalledTimes(7);
        expect((prisma.workout.createMany as jest.Mock).mock.calls[0][0].data).toHaveLength(500);
        expect((prisma.workout.createMany as jest.Mock).mock.calls[6][0].data).toHaveLength(328);
        expect(json.idMap['local-bulk-0']).toBe(insertedWorkouts()[0].id);
        expect(json.idMap['local-bulk-3327']).toBe(insertedWorkouts()[3327].id);
    });

    it('rejects imports exceeding MAX_PERSISTED_WORKOUTS without writing', async () => {
        const workouts = Array.from({ length: 3329 }, (_, i) => ({
            localId: `local-over-${i}`,
            scheduledDate: '2026-06-01',
            workoutType: 'EASY',
            phase: 'BASE',
        }));
        const response = await POST(buildRequest(validBody({ workouts }), 'over-cap-key'));
        expect(response.status).toBe(400);
        expect(prisma.goal.create).not.toHaveBeenCalled();
        expect(prisma.workout.createMany).not.toHaveBeenCalled();
    });

});
