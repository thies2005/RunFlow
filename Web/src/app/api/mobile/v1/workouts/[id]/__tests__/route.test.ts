/**
 * @jest-environment node
 */

import { PATCH } from '../route';
import { GET as getGoal } from '../../../goals/[id]/route';
import { adaptPlanFromRecentActivities } from '@/lib/plans/adapt';

jest.mock('@/lib/plans/adapt', () => ({ adaptPlanFromRecentActivities: jest.fn() }));
import { NextRequest } from 'next/server';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(),
        $queryRaw: jest.fn(),
        $executeRaw: jest.fn(),
        user: { findUnique: jest.fn() },
        userConsent: { findFirst: jest.fn() },
        adaptedWorkout: { upsert: jest.fn(), updateMany: jest.fn() },
        goal: { findFirst: jest.fn() },
        activity: { findFirst: jest.fn(), findUnique: jest.fn() },
        workout: {
            findUnique: jest.fn(),
            update: jest.fn(),
        },
    },
}));

jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { general: { limit: 100, windowSeconds: 60 } },
    rateLimitHeaders: jest.fn(() => ({})),
}));

import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { checkRateLimitAsync, getClientIdentifier } from '@/lib/rateLimit';

const baseWorkout = {
    id: 'wk-1',
    goalId: 'goal-1',
    goal: { id: 'goal-1', userId: 'user-1' },
    workoutType: 'INTERVALS',
    adaptationType: null,
    description: '400s',
    targetDistance: 8000,
    targetPace: 240,
    targetDuration: 2400,
    scheduledDate: new Date('2026-09-10T00:00:00.000Z'),
    createdAt: new Date('2026-08-01T00:00:00.000Z'),
    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    completedAt: null,
};

function buildRequest(body: unknown): NextRequest {
    return new NextRequest('http://localhost:3000/api/mobile/v1/workouts/wk-1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

describe('PATCH /api/mobile/v1/workouts/[id] builder fields', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (getClientIdentifier as jest.Mock).mockReturnValue('test-client');
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1' });
        (prisma.$transaction as jest.Mock).mockImplementation(callback => callback(prisma));
        ((prisma as unknown as { $queryRaw: jest.Mock }).$queryRaw).mockResolvedValue([{ requireWorkoutRevisions: false }]);
        ((prisma as unknown as { $executeRaw: jest.Mock }).$executeRaw).mockResolvedValue(1);
        ((prisma as unknown as { user: { findUnique: jest.Mock } }).user.findUnique).mockResolvedValue({ healthTrackingEnabled: true });
        ((prisma as unknown as { userConsent: { findFirst: jest.Mock } }).userConsent.findFirst).mockResolvedValue(null);
        (prisma.workout.findUnique as jest.Mock).mockResolvedValue(baseWorkout);
        (prisma.activity.findFirst as jest.Mock).mockResolvedValue({ id: 'act-1', userId: 'user-1' });
        (prisma.activity.findUnique as jest.Mock).mockResolvedValue({ id: 'act-1', userId: 'user-1' });
        (prisma.workout.update as jest.Mock).mockImplementation(({ data }) =>
            Promise.resolve({ ...baseWorkout, ...data }),
        );
    });

    it('invalidates the dashboard after an Android link or unlink is stored', async () => {
        const params = Promise.resolve({ id: 'wk-1' });
        for (const linkedActivityId of ['act-1', null]) {
            (invalidateUserDashboardCache as jest.Mock).mockClear();
            const response = await PATCH(buildRequest({ linkedActivityId }), { params });
            expect(response.status).toBe(200);
            expect(prisma.workout.update).toHaveBeenLastCalledWith(expect.objectContaining({
                data: expect.objectContaining({ linkedActivityId }),
            }));
            expect(invalidateUserDashboardCache).toHaveBeenCalledWith('user-1');
        }
    });

    it('does not invalidate the dashboard for a rejected link', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce(null);
        const response = await PATCH(buildRequest({ linkedActivityId: 'foreign-activity' }), {
            params: Promise.resolve({ id: 'wk-1' }),
        });
        expect(response.status).toBe(404);
        expect(prisma.workout.update).not.toHaveBeenCalled();
        expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
    });

    it('requires the current editing contract for a revisionless legacy request on an enrolled plan', async () => {
        (prisma.workout.findUnique as jest.Mock).mockResolvedValueOnce({
            ...baseWorkout,
            goal: { ...baseWorkout.goal, requireWorkoutRevisions: true },
        });
        const response = await PATCH(buildRequest({ scheduledDate: '2026-09-11' }), {
            params: Promise.resolve({ id: 'wk-1' }),
        });
        expect(response.status).toBe(428);
        expect(await response.json()).toMatchObject({ error: 'REVISION_REQUIRED' });
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it('rejects a partial revisioned request before taking the legacy write path', async () => {
        const response = await PATCH(buildRequest({ scheduledDate: '2026-09-11', expectedPlanRevision: 0 }), {
            params: Promise.resolve({ id: 'wk-1' }),
        });
        expect(response.status).toBe(422);
        expect(prisma.workout.findUnique).not.toHaveBeenCalled();
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it('sets builder field values (structuredSteps, customName, hr and pace ranges)', async () => {
        const structuredSteps = {
            warmup: { distance: 1000, pace: 'E' },
            main: [{ reps: 4, distance: 400, pace: 'I', restSeconds: 90 }],
            cooldown: { distance: 1000, pace: 'E' },
        };
        const response = await PATCH(buildRequest({
            customName: 'Thursday 400s',
            targetHrZone: 4,
            targetHrMinBpm: 150,
            targetHrMaxBpm: 165,
            targetPaceMinSecondsPerKm: 220.5,
            targetPaceMaxSecondsPerKm: 240.0,
            structuredSteps,
        }), { params: Promise.resolve({ id: 'wk-1' }) } as never);

        expect(response.status).toBe(200);
        expect(prisma.workout.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'wk-1', goal: { userId: 'user-1', deletedAt: null } },
                data: expect.objectContaining({
                    customName: 'Thursday 400s',
                    targetHrZone: 4,
                    targetHrMinBpm: 150,
                    targetHrMaxBpm: 165,
                    targetPaceMinSecondsPerKm: 220.5,
                    targetPaceMaxSecondsPerKm: 240.0,
                    structuredSteps,
                }),
            }),
        );
    });

    it('null clears builder fields (undefined would leave them untouched)', async () => {
        const response = await PATCH(buildRequest({
            customName: null,
            targetHrZone: null,
            structuredSteps: null,
        }), { params: Promise.resolve({ id: 'wk-1' }) } as never);

        expect(response.status).toBe(200);
        expect(prisma.workout.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    customName: null,
                    targetHrZone: null,
                    structuredSteps: null,
                }),
            }),
        );
    });

    it('undefined builder fields are not written at all', async () => {
        const response = await PATCH(buildRequest({ description: 'Easy 5k' }), {
            params: Promise.resolve({ id: 'wk-1' }),
        } as never);

        expect(response.status).toBe(200);
        const data = (prisma.workout.update as jest.Mock).mock.calls[0][0].data;
        for (const field of [
            'customName', 'targetHrZone', 'targetHrMinBpm', 'targetHrMaxBpm',
            'targetPaceMinSecondsPerKm', 'targetPaceMaxSecondsPerKm', 'structuredSteps',
        ]) {
            expect(data).not.toHaveProperty(field);
        }
    });

    it('rejects primitive structuredSteps with 400', async () => {
        const response = await PATCH(buildRequest({ structuredSteps: 'warmup+main' }), {
            params: Promise.resolve({ id: 'wk-1' }),
        } as never);

        expect(response.status).toBe(400);
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it('rejects non-integer hr fields and non-number pace fields with 400', async () => {
        const badHr = await PATCH(buildRequest({ targetHrZone: 3.5 }), {
            params: Promise.resolve({ id: 'wk-1' }),
        } as never);
        expect(badHr.status).toBe(400);

        const badPace = await PATCH(buildRequest({ targetPaceMinSecondsPerKm: 'fast' }), {
            params: Promise.resolve({ id: 'wk-1' }),
        } as never);
        expect(badPace.status).toBe(400);

        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it('ignores unknown fields (whitelist only)', async () => {
        const response = await PATCH(buildRequest({
            evil: 'drop me',
            goalId: 'goal-other',
            unknownCol: 'drop me too',
        }), { params: Promise.resolve({ id: 'wk-1' }) } as never);

        expect(response.status).toBe(200);
        const data = (prisma.workout.update as jest.Mock).mock.calls[0][0].data;
        expect(data).not.toHaveProperty('evil');
        expect(data).not.toHaveProperty('goalId');
        expect(data).not.toHaveProperty('unknownCol');
    });

    it('persists unified whitelist fields (linkedActivityId, sport, power)', async () => {
        const response = await PATCH(buildRequest({
            linkedActivityId: 'act-1',
            sport: 'RIDE',
            targetPowerWatts: 250,
        }), { params: Promise.resolve({ id: 'wk-1' }) } as never);

        expect(response.status).toBe(200);
        const data = (prisma.workout.update as jest.Mock).mock.calls[0][0].data;
        expect(data.linkedActivityId).toBe('act-1');
        expect(data.sport).toBe('RIDE');
        expect(data.targetPowerWatts).toBe(250);
    });

    it('returns 404 when the workout belongs to another user', async () => {
        (prisma.workout.findUnique as jest.Mock).mockResolvedValue({
            ...baseWorkout,
            goal: { id: 'goal-1', userId: 'someone-else' },
        });

        const response = await PATCH(buildRequest({ customName: 'x' }), {
            params: Promise.resolve({ id: 'wk-1' }),
        } as never);

        expect(response.status).toBe(404);
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it('returns 401 without authentication', async () => {
        (getAuthenticatedUser as jest.Mock).mockResolvedValue(null);

        const response = await PATCH(buildRequest({ customName: 'x' }), {
            params: Promise.resolve({ id: 'wk-1' }),
        } as never);

        expect(response.status).toBe(401);
    });

    it.each(['REDUCE', 'RESCHEDULE'])('round-trips %s from PATCH to the goal GET', async (adaptationType) => {
        const params = Promise.resolve({ id: baseWorkout.id });
        const patch = await PATCH(buildRequest({ adaptationType, targetDuration: 1800 }), { params });
        expect(patch.status).toBe(200);
        expect(await patch.json()).toMatchObject({ adaptationType });
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.adaptedWorkout.upsert).toHaveBeenCalledWith(expect.objectContaining({
            where: { userId_originalWorkoutId: { userId: 'user-1', originalWorkoutId: baseWorkout.id } },
            create: expect.objectContaining({ adaptationType, originalTargetDuration: 2400, adaptedTargetDuration: 1800 }),
            update: expect.objectContaining({ adaptationType, isAccepted: true }),
        }));

        const persisted = await (prisma.workout.update as jest.Mock).mock.results[0].value;
        (prisma.goal.findFirst as jest.Mock).mockResolvedValue({
            ...baseWorkout.goal, createdAt: baseWorkout.createdAt, updatedAt: baseWorkout.updatedAt, workouts: [persisted],
        });
        const response = await getGoal(new NextRequest('http://localhost/api/mobile/v1/goals/goal-1'), {
            params: Promise.resolve({ id: baseWorkout.goalId }),
        });
        expect(await response.json()).toMatchObject({ goal: { workouts: [{ id: baseWorkout.id, adaptationType }] } });
    });

    it('preserves an omitted adaptation and clears an explicit null', async () => {
        const params = Promise.resolve({ id: baseWorkout.id });
        const before = { ...baseWorkout, adaptationType: 'REDUCE' };
        (prisma.workout.findUnique as jest.Mock).mockResolvedValue(before);
        (prisma.workout.update as jest.Mock).mockImplementation(async ({ data }) => ({ ...before, ...data }));

        const omitted = await PATCH(buildRequest({ isCompleted: true }), { params });
        expect(await omitted.json()).toMatchObject({ isCompleted: true, adaptationType: 'REDUCE' });
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.adaptedWorkout.updateMany).not.toHaveBeenCalled();
        expect(adaptPlanFromRecentActivities).not.toHaveBeenCalled();

        const cleared = await PATCH(buildRequest({ adaptationType: null }), { params });
        expect(await cleared.json()).toMatchObject({ adaptationType: null });
        expect(prisma.adaptedWorkout.updateMany).toHaveBeenCalledWith({
            where: { userId: 'user-1', originalWorkoutId: baseWorkout.id },
            data: { isAccepted: false },
        });
    });

    it('fails the transaction when history fails and skips cache invalidation', async () => {
        (prisma.adaptedWorkout.upsert as jest.Mock).mockRejectedValueOnce(new Error('History write failed'));
        const response = await PATCH(buildRequest({ adaptationType: 'REDUCE' }), {
            params: Promise.resolve({ id: baseWorkout.id }),
        });
        expect(response.status).toBe(500);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
    });

    it('rejects Prisma scalar update objects in linkedActivityId to prevent cross-account linking', async () => {
        const response = await PATCH(buildRequest({ linkedActivityId: { set: 'victim-activity' } }), {
            params: Promise.resolve({ id: baseWorkout.id }),
        });
        expect(response.status).toBe(400);
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

    it.each(['', 'UNKNOWN', 123])('rejects invalid adaptation type %p', async (adaptationType) => {
        const response = await PATCH(buildRequest({ adaptationType }), {
            params: Promise.resolve({ id: baseWorkout.id }),
        });
        expect(response.status).toBe(400);
        expect(prisma.workout.update).not.toHaveBeenCalled();
    });

});
