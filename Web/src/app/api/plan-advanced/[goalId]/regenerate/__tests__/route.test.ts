/**
 * @jest-environment node
 *
 * Engine regeneration of an enrolled plan (Goal.requireWorkoutRevisions) must
 * answer 428 before anything is snapshotted or replaced. The snapshot shares
 * the replacement's transaction, so a refusal found under the Goal lock
 * leaves neither behind.
 */

import { POST } from '../route';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { settings: {} },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/db', () => ({
    prisma: {
        goal: { findFirst: jest.fn() },
        $transaction: jest.fn(),
    },
}));
jest.mock('@/lib/plans/snapshot', () => ({ createSnapshot: jest.fn() }));
jest.mock('@/lib/services/plan-creation', () => ({ regenerateGoalPlan: jest.fn() }));

import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';
import { regenerateGoalPlan } from '@/lib/services/plan-creation';
import { WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';

const goal = {
    id: 'goal-1',
    userId: 'user-1',
    sport: 'RUN',
    raceType: 'FIVE_K',
    raceDate: new Date('2027-01-31T00:00:00.000Z'),
    planStartDate: new Date('2027-01-03T00:00:00.000Z'),
    currentVdot: 40,
    subGoals: [],
    requireWorkoutRevisions: false,
};

function regenerate(body: unknown) {
    return POST(new Request('http://localhost/api/plan-advanced/goal-1/regenerate', {
        method: 'POST',
        body: JSON.stringify(body),
    }), { params: Promise.resolve({ goalId: 'goal-1' }) });
}

beforeEach(() => {
    jest.clearAllMocks();
    (auth as jest.Mock).mockResolvedValue({ user: { id: 'user-1' } });
    (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
    (prisma.goal.findFirst as jest.Mock).mockResolvedValue(goal);
    (prisma.$transaction as jest.Mock).mockImplementation(callback => callback(prisma));
    (regenerateGoalPlan as jest.Mock).mockResolvedValue({ generatedCount: 12, insertedCount: 12 });
});

describe('POST /api/plan-advanced/[goalId]/regenerate on an enrolled plan', () => {
    it('refuses with 428 before the snapshot or the replacement', async () => {
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue({ ...goal, requireWorkoutRevisions: true });

        const response = await regenerate({ sport: 'RUN' });

        expect(response.status).toBe(428);
        expect(await response.json()).toEqual({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' });
        expect(createSnapshot).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(regenerateGoalPlan).not.toHaveBeenCalled();
    });

    it('maps a refusal found under the Goal lock to 428 as well', async () => {
        (regenerateGoalPlan as jest.Mock).mockRejectedValueOnce(new WorkoutRevisionRequiredError());

        const response = await regenerate({ sport: 'RUN' });

        expect(response.status).toBe(428);
        expect(await response.json()).toMatchObject({ error: 'REVISION_REQUIRED' });
    });

    it('surfaces other replacement failures as 500', async () => {
        (regenerateGoalPlan as jest.Mock).mockRejectedValueOnce(new Error('boom'));

        expect((await regenerate({ sport: 'RUN' })).status).toBe(500);
    });
});

describe('POST /api/plan-advanced/[goalId]/regenerate on a legacy plan', () => {
    it('snapshots and replaces the plan in one transaction', async () => {
        const response = await regenerate({ sport: 'RUN' });

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ success: true, regeneratedWorkouts: 12 });

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect((prisma.$transaction as jest.Mock).mock.calls[0][1]).toEqual({ timeout: 30_000 });
        expect(createSnapshot).toHaveBeenCalledWith('goal-1', 'Before plan regeneration', 'engine_regenerate', prisma);
        expect(regenerateGoalPlan).toHaveBeenCalledWith(expect.objectContaining({ goalId: 'goal-1', db: prisma }));

        const snapshot = (createSnapshot as jest.Mock).mock.invocationCallOrder[0];
        const replacement = (regenerateGoalPlan as jest.Mock).mock.invocationCallOrder[0];
        expect(snapshot).toBeLessThan(replacement);
    });
});
