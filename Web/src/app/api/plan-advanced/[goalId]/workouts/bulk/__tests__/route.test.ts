/**
 * @jest-environment node
 *
 * Bulk plan edits have no revisioned form, so an enrolled plan
 * (Goal.requireWorkoutRevisions) must be refused with 428 before a snapshot
 * is taken or a workout is touched — once from the ownership read, and again
 * under the Goal row lock inside the write transaction.
 */

import { PATCH } from '../route';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { settings: { limit: 10, windowSeconds: 60, prefix: 'settings' } },
    rateLimitHeaders: jest.fn(() => ({})),
}));

jest.mock('@/lib/plans/snapshot', () => ({
    createSnapshot: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        goal: { findFirst: jest.fn() },
        workout: {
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
import { checkRateLimitAsync } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';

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

function request(body: unknown) {
    return new Request('http://localhost/api/plan-advanced/goal-1/workouts/bulk', {
        method: 'PATCH',
        body: JSON.stringify(body),
    });
}

const ctx = { params: Promise.resolve({ goalId: 'goal-1' }) };

function expectNothingWritten() {
    expect(createSnapshot).not.toHaveBeenCalled();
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
    (prisma.workout.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.workout.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.workout.update as jest.Mock).mockResolvedValue({ id: 'w-1' });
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
        expect(prisma.workout.findMany).toHaveBeenCalledTimes(1);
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
