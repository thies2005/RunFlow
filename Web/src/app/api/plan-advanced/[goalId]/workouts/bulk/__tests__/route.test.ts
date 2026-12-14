/**
 * @jest-environment node
 *
 * Bulk plan edits have no revisioned form, so an enrolled plan
 * (Goal.requireWorkoutRevisions) must be refused with 428 before a snapshot
 * is taken or a workout is touched — once from the ownership read, and again
 * under the Goal row lock inside the write transaction.
 */

import { PATCH, POST } from '../route';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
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

jest.mock('@/lib/redis', () => ({
    invalidateUserDashboardCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        goal: { findFirst: jest.fn() },
        planSnapshot: { findUnique: jest.fn(), update: jest.fn() },
        workout: {
            count: jest.fn(),
            create: jest.fn(),
            findFirst: jest.fn(),
            findMany: jest.fn(),
            deleteMany: jest.fn(),
            updateMany: jest.fn(),
            update: jest.fn(),
        },
        $queryRaw: jest.fn(),
        $transaction: jest.fn(),
    },
}));

import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { RATE_LIMITS, checkRateLimitAsync } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';
import { invalidateUserDashboardCache } from '@/lib/redis';

const goal = { id: 'goal-1', userId: 'user-1', requireWorkoutRevisions: false };

// One valid request per supported bulk operation.
const operations = [
    { operation: 'DELETE' },
    { operation: 'MOVE', params: { dayOffset: 1 } },
    { operation: 'CHANGE_TYPE', params: { newType: 'EASY' } },
    { operation: 'SCALE', params: { volumeFactor: 0.8 } },
    { operation: 'SHIFT', params: { days: 1 } },
    { operation: 'CHANGE_INTENSITY', params: { paceAdjustment: 5 } },
];

function request(body: unknown, method = 'PATCH', key?: string) {
    return new Request('http://localhost/api/plan-advanced/goal-1/workouts/bulk', {
        method,
        headers: key ? { 'Idempotency-Key': key } : undefined,
        body: JSON.stringify(body),
    });
}

const ctx = { params: Promise.resolve({ goalId: 'goal-1' }) };

function expectNothingWritten() {
    expect(createSnapshot).not.toHaveBeenCalled();
    expect(prisma.workout.create).not.toHaveBeenCalled();
    expect(prisma.workout.deleteMany).not.toHaveBeenCalled();
    expect(prisma.workout.updateMany).not.toHaveBeenCalled();
    expect(prisma.workout.update).not.toHaveBeenCalled();
}

beforeEach(() => {
    jest.clearAllMocks();
    (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1' });
    (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
    (prisma.goal.findFirst as jest.Mock).mockResolvedValue(goal);
    // The Goal row lock (FOR NO KEY UPDATE) reports a legacy plan by default.
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: false }]);
    (prisma.$transaction as jest.Mock).mockImplementation(callback => callback(prisma));
    (prisma.workout.findMany as jest.Mock).mockResolvedValue([{
        id: 'w-1',
        scheduledDate: new Date('2026-12-07T00:00:00.000Z'),
        targetDistance: 5000,
        targetDuration: 1500,
        targetPace: 300,
    }]);
    (prisma.workout.count as jest.Mock).mockResolvedValue(1);
    (prisma.workout.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.workout.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.workout.update as jest.Mock).mockResolvedValue({ id: 'w-1' });
    (prisma.workout.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-1',
        workoutType: 'LONG_RIDE',
        sport: 'BIKE',
        description: 'Long Ride',
        targetDistance: 60000,
        targetDuration: 5400,
        targetFtpPercent: 75,
        targetPace: null,
        targetHrZone: null,
    });
});

describe('PATCH /api/plan-advanced/[goalId]/workouts/bulk on an enrolled plan', () => {
    it.each(operations)('rejects $operation with 428 before reading or snapshotting workouts', async ({ operation, params }) => {
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue({ ...goal, requireWorkoutRevisions: true });

        const response = await PATCH(request({ operation, workoutIds: ['w-1'], params }), ctx);

        expect(response.status).toBe(428);
        expect(await response.json()).toEqual({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' });
        expect(prisma.workout.findMany).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expectNothingWritten();
    });

    it.each(operations)('rejects $operation under the Goal lock when the plan was enrolled after the ownership read', async ({ operation, params }) => {
        (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: true }]);

        const response = await PATCH(request({ operation, workoutIds: ['w-1'], params }), ctx);

        expect(response.status).toBe(428);
        expect(await response.json()).toEqual({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' });
        // The lock is the only statement of the transaction.
        expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
        expect(prisma.workout.findMany).not.toHaveBeenCalled();
        expectNothingWritten();
    });

    it('answers 404 instead of snapshotting when the goal is gone before the lock', async () => {
        (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);

        const response = await PATCH(request({ operation: 'DELETE', workoutIds: ['w-1'] }), ctx);

        expect(response.status).toBe(404);
        expectNothingWritten();
    });
});

describe('PATCH /api/plan-advanced/[goalId]/workouts/bulk on a legacy plan', () => {
    it('locks the caller\'s goal row before the snapshot and the mutation', async () => {
        const response = await PATCH(request({ operation: 'DELETE', workoutIds: ['w-1'] }), ctx);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ success: true, deleted: 1 });

        // Tagged-template call: (strings, goalId, Prisma.sql`AND "userId" = ${userId}`, Prisma.empty)
        const [strings, goalId, owner] = (prisma.$queryRaw as jest.Mock).mock.calls[0];
        expect(strings.join('?')).toContain('FROM "Goal"');
        expect(strings.join('?')).toContain('FOR NO KEY UPDATE');
        expect(goalId).toBe('goal-1');
        expect(owner.values).toEqual(['user-1']);

        const lock = (prisma.$queryRaw as jest.Mock).mock.invocationCallOrder[0];
        const snapshot = (createSnapshot as jest.Mock).mock.invocationCallOrder[0];
        const mutation = (prisma.workout.deleteMany as jest.Mock).mock.invocationCallOrder[0];
        expect(lock).toBeLessThan(snapshot);
        expect(snapshot).toBeLessThan(mutation);
        expect(createSnapshot).toHaveBeenCalledWith('goal-1', 'Before bulk DELETE', 'bulk_delete', prisma);
        expect(prisma.workout.deleteMany).toHaveBeenCalledTimes(1);
    });
});

describe('POST /api/plan-advanced/[goalId]/workouts/bulk', () => {
    const modify = { action: 'modify', workoutId: 'w-1', notes: 'Keep it easy' };

    it('only writes fields supplied for a modification', async () => {
        const response = await POST(request({ actions: [modify] }, 'POST'), ctx);

        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ success: true, added: 0, modified: 1, deleted: 0 });
        expect(prisma.workout.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: { notes: 'Keep it easy' } }),
        );
    });

    it('rejects a stale workout ID instead of reporting batch success', async () => {
        (prisma.workout.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
        const response = await POST(request({
            actions: [modify, { scheduledDate: '2026-12-11', workoutType: 'EASY' }],
        }, 'POST'), ctx);

        expect(response.status).toBe(400);
        expect(prisma.workout.create).not.toHaveBeenCalled();
    });

    it('rejects an invalid calendar date before snapshotting', async () => {
        const response = await POST(request({ actions: [{ scheduledDate: '2026-02-30' }] }, 'POST'), ctx);

        expect(response.status).toBe(400);
        expectNothingWritten();
    });

    it('refuses an enrolled plan under the Goal lock', async () => {
        (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: true }]);
        const response = await POST(request({ actions: [modify] }, 'POST'), ctx);

        expect(response.status).toBe(428);
        expect(await response.json()).toEqual({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' });
        expectNothingWritten();
    });

    it('replays a saved result without applying the edits twice', async () => {
        (createSnapshot as jest.Mock).mockResolvedValue({ id: 'snapshot-1' });
        const body = { actions: [modify] };
        const key = 'ai-edit-1';
        const first = await POST(request(body, 'POST', key), ctx);
        const saved = (prisma.planSnapshot.update as jest.Mock).mock.calls[0][0].data;
        (prisma.planSnapshot.findUnique as jest.Mock).mockResolvedValueOnce(saved);

        const retry = await POST(request(body, 'POST', key), ctx);

        expect(first.status).toBe(201);
        expect(retry.status).toBe(200);
        expect(await retry.json()).toEqual(await first.json());
        expect(prisma.workout.updateMany).toHaveBeenCalledTimes(1);
        expect(createSnapshot).toHaveBeenCalledTimes(1);
    });

    it('creates workouts only after the Goal lock and the undo snapshot', async () => {
        const response = await POST(request({
            actions: [{ scheduledDate: '2026-12-15T00:00:00Z', workoutType: 'Tempo', targetDuration: 3660.6 }],
        }, 'POST'), ctx);

        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ success: true, added: 1, modified: 0, deleted: 0 });
        // Card clicks and manual edits share the plan-edit budget, not the 10/min one of the AI chat.
        expect((checkRateLimitAsync as jest.Mock).mock.calls[0][1]).toEqual(RATE_LIMITS.planEdits);
        const order = (mock: jest.Mock) => mock.mock.invocationCallOrder[0];
        expect(order(prisma.$queryRaw as jest.Mock)).toBeLessThan(order(createSnapshot as jest.Mock));
        expect(order(createSnapshot as jest.Mock)).toBeLessThan(order(prisma.workout.create as jest.Mock));
        expect(createSnapshot).toHaveBeenCalledWith('goal-1', 'Before AI batch apply (1 changes)', 'ai_batch_apply', prisma);
        expect(prisma.workout.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            goalId: 'goal-1',
            scheduledDate: new Date('2026-12-15'),
            workoutType: 'TEMPO',
            phase: 'BASE',
            targetDuration: 3661,
        }) });
    });

    it('rejects more actions than one request may carry', async () => {
        const actions = Array.from({ length: 101 }, () => ({ scheduledDate: '2026-12-15', workoutType: 'EASY' }));

        expect((await POST(request({ actions }, 'POST'), ctx)).status).toBe(400);
        expectNothingWritten();
    });

    it('rejects an oversized body before parsing it', async () => {
        const actions = [{ scheduledDate: '2026-12-15', notes: 'x'.repeat(600 * 1024) }];

        expect((await POST(request({ actions }, 'POST'), ctx)).status).toBe(413);
        expectNothingWritten();
    });

    it('answers 409 when an idempotency key is reused for a different edit', async () => {
        (prisma.planSnapshot.findUnique as jest.Mock).mockResolvedValue({ requestHash: 'another-edit', result: null });

        const response = await POST(request({ actions: [modify] }, 'POST', 'ai-edit-1'), ctx);

        expect(response.status).toBe(409);
        expectNothingWritten();
    });

    it('abandons the whole batch when a later action targets a workout that is gone', async () => {
        (prisma.workout.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
        const add = { scheduledDate: '2026-12-15', workoutType: 'EASY' };

        const response = await POST(request({ actions: [add, modify] }, 'POST'), ctx);

        // The rejection leaves the transaction callback, so Prisma discards the earlier create.
        expect(response.status).toBe(400);
        expect(prisma.workout.create).toHaveBeenCalledTimes(1);
        expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
    });

    it('recomputes plannedTss and structuredSteps when modifying training-load fields and preserves sport for sport-neutral types', async () => {
        const response = await POST(request({
            actions: [{ action: 'modify', workoutId: 'w-1', workoutType: 'RACE', targetDuration: 3600 }],
        }, 'POST'), ctx);

        expect(response.status).toBe(201);
        expect(prisma.workout.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'w-1', goalId: 'goal-1', goal: { userId: 'user-1', deletedAt: null } },
        }));
        expect(prisma.workout.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'w-1' },
            data: expect.objectContaining({
                workoutType: 'RACE',
                sport: 'BIKE',
                targetDuration: 3600,
                plannedTss: expect.any(Number),
            }),
        }));
    });

    it('scopes delete actions to the caller goal and user', async () => {
        const response = await POST(request({
            actions: [{ action: 'delete', workoutId: 'w-1' }],
        }, 'POST'), ctx);

        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ success: true, added: 0, modified: 0, deleted: 1 });
        expect(prisma.workout.deleteMany).toHaveBeenCalledWith({
            where: { id: 'w-1', goalId: 'goal-1', goal: { userId: 'user-1', deletedAt: null } },
        });
    });

    it('returns 409 instead of 500 on a P2002 cross-goal idempotency key race', async () => {
        (prisma.$transaction as jest.Mock).mockRejectedValueOnce({ code: 'P2002' });
        (prisma.planSnapshot.findUnique as jest.Mock).mockResolvedValueOnce({
            requestHash: 'different-goal-hash',
            result: { success: true, added: 1, modified: 0, deleted: 0 },
        });

        const response = await POST(request({ actions: [modify] }, 'POST', 'shared-key'), ctx);

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: 'Idempotency key already used for a different edit' });
    });
});
