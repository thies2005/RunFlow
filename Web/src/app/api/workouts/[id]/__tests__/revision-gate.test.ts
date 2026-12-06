/** @jest-environment node
 *
 * The generic workout PATCH has no revisioned form, so an enrolled plan
 * (Goal.requireWorkoutRevisions) must be refused with 428 before any field is
 * written — the same contract response the mobile and plan-scoped PATCH
 * routes return.
 */

import { PATCH } from '../route';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { general: {} },
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(async (run) => run(prisma)),
        $queryRaw: jest.fn(),
        workout: { findUnique: jest.fn(), update: jest.fn() },
        goal: { findFirst: jest.fn() },
        activity: { findUnique: jest.fn() },
    },
}));

import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync } from '@/lib/rateLimit';

const workout = {
    id: 'w-1',
    goalId: 'goal-1',
    isCompleted: false,
    completedAt: null,
    goal: { id: 'goal-1', userId: 'user-1', requireWorkoutRevisions: false },
};

function patch(body: unknown) {
    return PATCH(new Request('http://localhost/api/workouts/w-1', {
        method: 'PATCH',
        body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: 'w-1' }) });
}

beforeEach(() => {
    jest.clearAllMocks();
    (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1' });
    (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
    (prisma.workout.findUnique as jest.Mock).mockResolvedValue(workout);
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: false }]);
    (prisma.workout.update as jest.Mock).mockImplementation(async ({ data }) => ({ ...workout, ...data }));
});

describe('PATCH /api/workouts/[id] on an enrolled plan', () => {
    it.each([
        { scheduledDate: '2026-12-08' },
        { notes: 'meet at the bridge' },
        { targetDistance: 6000 },
        { isCompleted: true },
    ])('rejects the revisionless edit %j with 428 before writing', async (body) => {
        (prisma.workout.findUnique as jest.Mock).mockResolvedValue({
            ...workout,
            goal: { ...workout.goal, requireWorkoutRevisions: true },
        });

        const response = await patch(body);

        expect(response.status).toBe(428);
        expect(await response.json()).toEqual({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' });
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it('still applies a revisionless edit on a legacy plan', async () => {
        const response = await patch({ notes: 'meet at the bridge' });

        expect(response.status).toBe(200);
        expect(prisma.workout.update).toHaveBeenCalledTimes(1);
        expect(prisma.workout.update).toHaveBeenCalledWith({
            where: { id: 'w-1' },
            data: { notes: 'meet at the bridge' },
        });
    });

    it('rejects enrollment that happens before the goal lock is acquired', async () => {
        (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: true }]);

        const response = await patch({ notes: 'meet at the bridge' });

        expect(response.status).toBe(428);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it('keeps the ownership check ahead of the enrollment check', async () => {
        (prisma.workout.findUnique as jest.Mock).mockResolvedValue({
            ...workout,
            goal: { ...workout.goal, userId: 'someone-else', requireWorkoutRevisions: true },
        });

        expect((await patch({ notes: 'x' })).status).toBe(403);
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });
});
