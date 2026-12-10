/**
 * @jest-environment node
 *
 * Workout edits made in the advanced editor (drag-and-drop, quick edit, delete)
 * arrive in bursts. They get their own rate-limit budget: the shared 10/min
 * `settings` bucket also covers the AI chat that proposes the workouts, which
 * cut editors off with "Too many requests" after ten changes.
 */

import { DELETE, PATCH } from '../route';

jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(() => 'client-1'),
    RATE_LIMITS: {
        settings: { limit: 10, windowSeconds: 60, prefix: 'settings' },
        planEdits: { limit: 60, windowSeconds: 60, prefix: 'plan-edits' },
    },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/db', () => ({
    prisma: {
        goal: { findFirst: jest.fn() },
        workout: { findFirst: jest.fn(), update: jest.fn(), delete: jest.fn() },
        $transaction: jest.fn(),
    },
}));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));
jest.mock('@/lib/plans/snapshot', () => ({ createSnapshot: jest.fn() }));
jest.mock('@/lib/plans/revisioned-move', () => ({
    applyRevisionedWorkoutEdit: jest.fn(),
    isRevisionedWorkoutEdit: jest.fn(() => false),
    lockGoalForWorkoutWrite: jest.fn(),
    revisionRequired: { error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' },
}));
jest.mock('@/lib/plans/validate-workout', () => ({
    checkFieldConsistency: jest.fn(() => []),
    deriveMissingField: jest.fn(() => ({})),
}));

import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { RATE_LIMITS, checkRateLimitAsync } from '@/lib/rateLimit';
import { lockGoalForWorkoutWrite } from '@/lib/plans/revisioned-move';

const ctx = { params: Promise.resolve({ goalId: 'goal-1', workoutId: 'w-1' }) };
const url = 'http://localhost/api/plan-advanced/goal-1/workouts/w-1';

const edits: Array<[string, typeof PATCH | typeof DELETE, () => Request]> = [
    ['PATCH', PATCH, () => new Request(url, { method: 'PATCH', body: JSON.stringify({ scheduledDate: '2026-12-15' }) })],
    ['DELETE', DELETE, () => new Request(url, { method: 'DELETE' })],
];

describe.each(edits)('%s /api/plan-advanced/[goalId]/workouts/[workoutId]', (_method, handler, request) => {
    beforeEach(() => {
        jest.clearAllMocks();
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1' });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue({ id: 'goal-1', requireWorkoutRevisions: false });
        (prisma.workout.findFirst as jest.Mock).mockResolvedValue({
            id: 'w-1', goalId: 'goal-1', workoutType: 'EASY', targetDistance: null, targetPace: null, targetDuration: null,
        });
        (prisma.workout.update as jest.Mock).mockResolvedValue({ id: 'w-1' });
        (prisma.workout.delete as jest.Mock).mockResolvedValue({ id: 'w-1' });
        (lockGoalForWorkoutWrite as jest.Mock).mockResolvedValue({ requireWorkoutRevisions: false });
        (prisma.$transaction as jest.Mock).mockImplementation(work => work(prisma));
    });

    it('budgets the edit as a plan edit rather than against the 10/min settings bucket', async () => {
        const response = await handler(request(), ctx);

        expect(response.status).toBe(200);
        expect(checkRateLimitAsync).toHaveBeenCalledWith('client-1', RATE_LIMITS.planEdits);
    });

    it('still answers 428 without writing for a plan enrolled in revision-checked edits', async () => {
        (lockGoalForWorkoutWrite as jest.Mock).mockResolvedValue({ requireWorkoutRevisions: true });

        const response = await handler(request(), ctx);

        expect(response.status).toBe(428);
        expect(await response.json()).toEqual({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' });
        expect(prisma.workout.update).not.toHaveBeenCalled();
        expect(prisma.workout.delete).not.toHaveBeenCalled();
    });
});
