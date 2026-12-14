/**
 * @jest-environment node
 */

import { GET, POST } from '../route';

jest.mock('@/generated/prisma/client', () => ({
    WorkoutType: { EASY: 'EASY', LONG_RUN: 'LONG_RUN', TEMPO: 'TEMPO' },
    PlanPhase: { BASE: 'BASE', BUILD: 'BUILD' },
    Prisma: {
        sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
        empty: '',
    },
}));

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        goal: {
            findFirst: jest.fn(),
        },
        workout: {
            count: jest.fn(),
            findMany: jest.fn(),
            findFirst: jest.fn(),
            create: jest.fn(),
        },
        $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: false }]),
        $transaction: jest.fn(),
    },
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: {
        settings: { limit: 10, windowSeconds: 60, prefix: 'settings' },
        planEdits: { limit: 60, windowSeconds: 60, prefix: 'plan-edits' },
    },
    rateLimitHeaders: jest.fn(() => ({})),
}));

jest.mock('@/lib/plans/snapshot', () => ({
    createSnapshot: jest.fn(),
}));

import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { RATE_LIMITS, checkRateLimitAsync } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';

function buildRequest(goalId = 'goal-1'): Request {
    return new Request(`http://localhost/api/plan-advanced/${goalId}/workouts`, {
        method: 'GET',
    });
}

// Route params arrive as a resolved Promise in Next 15 route handlers.
function routeContext(goalId: string) {
    return { params: Promise.resolve({ goalId }) };
}

describe('GET /api/plan-advanced/[goalId]/workouts', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1', authMethod: 'session' });
    });

    it('returns 401 for unauthenticated callers', async () => {
        (getAuthenticatedUser as jest.Mock).mockResolvedValue(null);
        const res = await GET(buildRequest(), routeContext('goal-1'));
        expect(res.status).toBe(401);
        expect(prisma.workout.findMany).not.toHaveBeenCalled();
    });

    it("returns 404 when the goal belongs to another user (IDOR guard)", async () => {
        // Ownership lookup scoped to the caller finds nothing.
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue(null);

        const res = await GET(buildRequest('someone-elses-goal'), routeContext('someone-elses-goal'));
        expect(res.status).toBe(404);

        // the workout query must never run for a goal the caller doesn't own
        expect(prisma.goal.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'someone-elses-goal', userId: 'user-1' },
            }),
        );
        expect(prisma.workout.findMany).not.toHaveBeenCalled();
    });

    it('returns the workouts of an owned goal', async () => {
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue({ id: 'goal-1' });
        (prisma.workout.findMany as jest.Mock).mockResolvedValue([
            {
                id: 'w-1',
                goalId: 'goal-1',
                workoutType: 'EASY',
                linkedActivity: null,
            },
        ]);

        const res = await GET(buildRequest(), routeContext('goal-1'));
        expect(res.status).toBe(200);

        const json = await res.json();
        expect(json.workouts).toHaveLength(1);
        expect(json.workouts[0].id).toBe('w-1');

        const findManyArgs = (prisma.workout.findMany as jest.Mock).mock.calls[0][0];
        expect(findManyArgs.where.goalId).toBe('goal-1');
    });

    it('authenticates mobile JWT callers too (dual auth)', async () => {
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-2', authMethod: 'jwt' });
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue(null);

        const res = await GET(buildRequest('goal-x'), routeContext('goal-x'));
        expect(res.status).toBe(404); // authenticated, but not the owner
    });
});

describe('POST /api/plan-advanced/[goalId]/workouts', () => {
    function createRequest(goalId: string, key?: string) {
        return new Request(`http://localhost/api/plan-advanced/${goalId}/workouts`, {
            method: 'POST',
            headers: key ? { 'Idempotency-Key': key } : undefined,
            body: JSON.stringify({
                scheduledDate: '2026-11-25',
                workoutType: 'EASY',
                description: 'Easy run',
                structuredSteps: {},
                plannedTss: 30,
            }),
        });
    }

    beforeEach(() => {
        jest.clearAllMocks();
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1', authMethod: 'jwt' });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (prisma.goal.findFirst as jest.Mock).mockImplementation(async ({ where }) => ({ id: where.id }));
        const rows = new Map();
        (prisma.workout.count as jest.Mock).mockImplementation(async () => rows.size);
        (prisma.workout.findFirst as jest.Mock).mockImplementation(async ({ where }) => {
            const row = rows.get(where.id);
            return row?.goalId === where.goalId ? row : null;
        });
        (prisma.workout.create as jest.Mock).mockImplementation(async ({ data }) => {
            const row = { ...data, id: data.id ?? `generated-${rows.size}` };
            if (rows.has(row.id)) throw Object.assign(new Error('Duplicate workout ID'), { code: 'P2002' });
            rows.set(row.id, row);
            return row;
        });
        (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: false }]);
        (prisma.$transaction as jest.Mock).mockImplementation(async work => work(prisma));
    });

    it('replays a committed create after the response is lost and scopes the key to the goal', async () => {
        const original = await POST(createRequest('goal-1', 'offline-workout'), routeContext('goal-1'));
        const retry = await POST(createRequest('goal-1', 'offline-workout'), routeContext('goal-1'));
        const anotherGoal = await POST(createRequest('goal-2', 'offline-workout'), routeContext('goal-2'));

        expect(original.status).toBe(201);
        expect(retry.status).toBe(200);
        expect(await retry.json()).toEqual(await original.clone().json());
        expect((await anotherGoal.json()).workout.id).not.toBe((await original.json()).workout.id);
        expect(prisma.workout.create).toHaveBeenCalledTimes(2);
        expect(createSnapshot).toHaveBeenCalledTimes(2);
    });

    it('returns the winning workout when two deliveries race', async () => {
        const responses = await Promise.all([
            POST(createRequest('goal-1', 'same-workout'), routeContext('goal-1')),
            POST(createRequest('goal-1', 'same-workout'), routeContext('goal-1')),
        ]);

        expect(responses.map(response => response.status).sort()).toEqual([200, 201]);
        expect(await responses[0].json()).toEqual(await responses[1].json());
    });

    it('creates separate workouts for legacy requests without a key', async () => {
        const first = await POST(createRequest('goal-1'), routeContext('goal-1'));
        const second = await POST(createRequest('goal-1'), routeContext('goal-1'));

        expect(first.status).toBe(201);
        expect(second.status).toBe(201);
        expect((await first.json()).workout.id).not.toBe((await second.json()).workout.id);
    });

    it('budgets a create as a plan edit, so an editing session is not cut off after ten', async () => {
        const response = await POST(createRequest('goal-1'), routeContext('goal-1'));

        expect(response.status).toBe(201);
        expect((checkRateLimitAsync as jest.Mock).mock.calls[0][1]).toEqual(RATE_LIMITS.planEdits);
    });
});
