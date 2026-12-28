/**
 * @jest-environment node
 *
 * POST /api/settings/update-vdot saves the athlete profile and re-derives the
 * active plan from it. Both must commit together: a failed or refused plan
 * rewrite may not leave the saved thresholds behind, and a transient write
 * conflict retries the whole transaction.
 */

import { GET, POST } from '../route';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { settings: {} },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/plans/recalculate-paces', () => ({ recalculateWorkoutPaces: jest.fn() }));
jest.mock('@/lib/services/plan-creation', () => ({ regenerateGoalPlan: jest.fn() }));

jest.mock('@/lib/db', () => {
    const state: {
        activeGoal: unknown;
        committed: Array<{ model: string; args: unknown }>;
        lastTx: any;
    } = { activeGoal: null, committed: [], lastTx: null };

    // Writes made through a transaction are journaled and published to
    // `committed` only when the transaction's callback resolves, like a commit.
    const begin = () => {
        const pending: Array<{ model: string; args: unknown }> = [];
        const write = (model: string) => jest.fn((args: unknown) => {
            pending.push({ model, args });
            return Promise.resolve({});
        });
        const tx = {
            $executeRaw: jest.fn(async () => 1),
            user: { update: write('user.update'), findUnique: jest.fn(async () => ({ healthTrackingEnabled: true })) },
            userConsent: { findFirst: jest.fn(async () => null) },
            goal: { findFirst: jest.fn(async () => state.activeGoal), update: write('goal.update') },
            workout: { findFirst: jest.fn(async () => null) },
        };
        state.lastTx = tx;
        return { pending, tx };
    };

    const prisma: any = {
        __state: state,
        activity: { findMany: async () => [] },
        goal: { findFirst: async () => null },
        __begin: begin,
        // The root client is read-only: a profile write outside the
        // transaction below fails loudly instead of committing on its own.
        user: { findUnique: async () => ({ matchToMyWhoosh: false, hrMax: 185, thresholdHeartRate: 165, healthTrackingEnabled: true }) },
        userConsent: { findFirst: jest.fn(async () => null) },
        $transaction: jest.fn(),
    };
    return { prisma };
});

import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { checkRateLimitAsync } from '@/lib/rateLimit';
import { recalculateWorkoutPaces } from '@/lib/plans/recalculate-paces';
import { regenerateGoalPlan } from '@/lib/services/plan-creation';
import { WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';
import { Prisma } from '@/generated/prisma/client';

const ENGINE = prisma as any;
const mockRecalculate = recalculateWorkoutPaces as jest.Mock;
const mockRegenerate = regenerateGoalPlan as jest.Mock;

const goal = {
    id: 'goal-1',
    userId: 'user-1',
    isActive: true,
    sport: 'RUN',
    raceType: 'FIVE_K',
    raceDate: new Date('2027-01-31T00:00:00.000Z'),
    planStartDate: new Date('2027-01-03T00:00:00.000Z'),
    runsPerWeek: 3,
    ridesPerWeek: 0,
    swimsPerWeek: 0,
    strengthPerWeek: 0,
    weeklyMileageGoal: 30_000,
    buildWeeks: 4,
    peakWeeks: 4,
    taperWeeks: 2,
    longRunDay: 0,
    workoutDay: 3,
    swimDay: null,
    restDays: [1, 5],
};

// A new reference time alone: the plan keeps its shape and only paces are re-derived.
const recalibrate = { timeSeconds: 1200, raceDistance: '5K', maxHeartRate: 190 };

function post(body: unknown) {
    return POST(new Request('http://localhost/api/settings/update-vdot', {
        method: 'POST',
        body: JSON.stringify(body),
    }) as never);
}

function committedModels() {
    return ENGINE.__state.committed.map((entry: { model: string }) => entry.model);
}

beforeEach(() => {
    jest.clearAllMocks();
    ENGINE.__state.activeGoal = goal;
    ENGINE.__state.committed.length = 0;
    (auth as jest.Mock).mockResolvedValue({ user: { id: 'user-1' } });
    (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
    mockRecalculate.mockResolvedValue({ updatedCount: 3, skippedCount: 0, warnings: [] });
    mockRegenerate.mockResolvedValue({ generatedCount: 12, insertedCount: 12 });
    (prisma.$transaction as jest.Mock).mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
        const { pending, tx } = ENGINE.__begin();
        const result = await callback(tx);
        ENGINE.__state.committed.push(...pending);
        return result;
    });
});

it('does not present a missing weight or height as a measured value', async () => {
    expect(await (await GET()).json()).toMatchObject({ weight: null, height: null });
});

describe('POST /api/settings/update-vdot', () => {
    it('commits the profile update and the pace recalculation in one transaction, plan first', async () => {
        const response = await post(recalibrate);

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ success: true });
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect((prisma.$transaction as jest.Mock).mock.calls[0][1]).toEqual({ timeout: 30_000 });

        const tx = ENGINE.__state.lastTx;
        expect(recalculateWorkoutPaces).toHaveBeenCalledTimes(1);
        expect(recalculateWorkoutPaces).toHaveBeenCalledWith('goal-1', expect.any(Number), expect.objectContaining({ hrMax: 190 }), tx);

        expect(committedModels()).toEqual(['goal.update', 'user.update']);
        expect(ENGINE.__state.committed[1].args).toEqual({
            where: { id: 'user-1' },
            data: expect.objectContaining({
                hrMax: 190,
                vdotReferenceRaceTime: 1200,
                vdotReferenceRaceType: '5K',
            }),
        });
    });

    it('leaves no saved thresholds behind when the pace recalculation fails', async () => {
        mockRecalculate.mockRejectedValueOnce(new Error('boom'));

        const response = await post(recalibrate);

        expect(response.status).toBe(500);
        expect(ENGINE.__state.committed).toEqual([]);
        expect(ENGINE.__state.lastTx.user.update).not.toHaveBeenCalled();
    });

    it('rolls the profile back with a regeneration refused under the Goal lock', async () => {
        mockRegenerate.mockRejectedValueOnce(new WorkoutRevisionRequiredError());

        const response = await post({ ...recalibrate, runsPerWeek: 4 });

        expect(response.status).toBe(428);
        expect(await response.json()).toEqual({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' });
        expect(mockRegenerate).toHaveBeenCalledWith(expect.objectContaining({ goalId: 'goal-1', db: ENGINE.__state.lastTx }));
        expect(ENGINE.__state.committed).toEqual([]);
    });

    it('regenerates and saves the profile in the same transaction', async () => {
        const response = await post({ ...recalibrate, runsPerWeek: 4 });

        expect(response.status).toBe(200);
        expect(recalculateWorkoutPaces).not.toHaveBeenCalled();
        expect(mockRegenerate).toHaveBeenCalledWith(expect.objectContaining({ db: ENGINE.__state.lastTx }));
        expect(committedModels()).toEqual(['user.update']);
    });

    it('retries the whole transaction on a transient write conflict', async () => {
        mockRecalculate.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError(
            'Transaction failed due to a write conflict or a deadlock. Please retry your transaction',
            { code: 'P2034', clientVersion: '7.5.0' },
        ));

        const response = await post(recalibrate);

        expect(response.status).toBe(200);
        expect(prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(recalculateWorkoutPaces).toHaveBeenCalledTimes(2);
        // Only the retried attempt reached the profile write.
        expect(committedModels()).toEqual(['goal.update', 'user.update']);
    });

    it('does not retry other failures', async () => {
        mockRecalculate.mockRejectedValueOnce(new Error('boom'));

        expect((await post(recalibrate)).status).toBe(500);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(ENGINE.__state.committed).toEqual([]);
    });

    it('still saves the profile when there is no active plan', async () => {
        ENGINE.__state.activeGoal = null;

        const response = await post(recalibrate);

        expect(response.status).toBe(200);
        expect(recalculateWorkoutPaces).not.toHaveBeenCalled();
        expect(committedModels()).toEqual(['user.update']);
    });
});
