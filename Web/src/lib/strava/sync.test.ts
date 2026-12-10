
import { StravaFitnessRebuildError, syncActivityById, syncUserActivities } from './sync';
import { prisma } from '@/lib/db';
import { refreshStravaToken } from './oauth';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';

// Mock dependencies
jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(),
        $executeRaw: jest.fn(),
        stravaWebhookJob: { updateMany: jest.fn() },
        user: {
            update: jest.fn(),
            findUnique: jest.fn(),
        },
        activity: {
            findUnique: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            findMany: jest.fn(),
            findFirst: jest.fn(),
        },
    },
}));

jest.mock('./oauth', () => ({
    refreshStravaToken: jest.fn(),
}));

jest.mock('@/lib/metrics/trimp', () => ({
    calculateTrimp: jest.fn(() => ({ trimp: 100 })),
}));

jest.mock('@/lib/metrics/fitness', () => ({
    calculateRunningTss: jest.fn(() => 50),
    getActivityContribution: jest.fn(() => ({ contributesToRunningTss: true })),
}));

jest.mock('@/lib/metrics/runalyze', () => ({
    calculateEffectiveVO2max: jest.fn(() => 45),
}));

jest.mock('@/lib/metrics/vdot', () => ({
    calculateTrainingPaces: jest.fn(() => ({ threshold: 300 })),
}));

jest.mock('@/lib/utils/bigint', () => ({
    safeBigInt: jest.fn((val) => BigInt(val)),
}));

jest.mock('@/lib/metrics/fitnessCache', () => ({
    updateFitnessCache: jest.fn(),
}));

jest.mock('@/lib/metrics/calories', () => ({
    calculateCalories: jest.fn(() => ({ calories: 500, method: 'MET', confidence: 'HIGH' })),
    calculateAge: jest.fn(() => 30),
}));

jest.mock('@/lib/redis', () => ({
    acquireLock: jest.fn(() => Promise.resolve(true)),
    releaseLock: jest.fn(),
    getRedisClient: jest.fn(() => Promise.resolve({
        get: jest.fn(),
        set: jest.fn(),
        del: jest.fn(),
        incr: jest.fn(() => Promise.resolve(1)),
        expire: jest.fn(),
        ttl: jest.fn(() => Promise.resolve(100)),
    })),
}));

// Mock fetch globally
global.fetch = jest.fn();

describe('syncUserActivities Performance', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (prisma.$transaction as jest.Mock).mockImplementation(work => work(prisma));
        (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
    });

    it('batches existence checks and stops after a partial upstream page', async () => {
        const userId = 'user-123';
        const mockToken = 'mock-token';

        // Mock user
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({
            id: userId,
            hrMax: 190,
            sex: 'MALE',
            lastSyncAt: new Date('2023-01-01'),
        });

        // Mock token
        (refreshStravaToken as jest.Mock).mockResolvedValue(mockToken);

        // Mock Strava API response
        const mockActivitiesCount = 5;
        const mockActivities = Array.from({ length: mockActivitiesCount }, (_, i) => ({
            id: 1000 + i,
            name: `Activity ${i}`,
            type: 'Run',
            start_date: '2023-01-02T10:00:00Z',
            distance: 5000,
            moving_time: 1500,
            elapsed_time: 1500,
            total_elevation_gain: 50,
            has_heartrate: false,
        }));

        (prisma.activity.create as jest.Mock).mockResolvedValue({ id: 'new-activity' });

        // Mock findMany to return empty array (no existing activities)
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([]);

        let activitiesFetched = false;
        (global.fetch as jest.Mock).mockImplementation((url) => {
            if (typeof url === 'string' && url.includes('/athlete/activities')) {
                if (activitiesFetched) {
                    return Promise.resolve({
                        ok: true,
                        status: 200,
                        json: () => Promise.resolve([]),
                    });
                }
                activitiesFetched = true;
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: () => Promise.resolve(mockActivities),
                });
            }
            if (typeof url === 'string' && url.includes('/athlete')) {
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: () => Promise.resolve({}),
                });
            }
            return Promise.resolve({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            });
        });

        // Execute sync
        await expect(syncUserActivities(userId)).resolves.toMatchObject({ synced: mockActivitiesCount, errors: 0 });
        expect((global.fetch as jest.Mock).mock.calls.filter(([url]) => url.includes('/athlete/activities'))).toHaveLength(1);

        // Verify N+1 optimization
        const findUniqueCalls = (prisma.activity.findUnique as jest.Mock).mock.calls.length;
        const findManyCalls = (prisma.activity.findMany as jest.Mock).mock.calls.length;

        console.log(`prisma.activity.findUnique called ${findUniqueCalls} times`);
        console.log(`prisma.activity.findMany called ${findManyCalls} times`);

        // findMany should be called once (per page of activities)
        expect(findManyCalls).toBeGreaterThanOrEqual(1);

        // findUnique should NOT be called for existence checks
        // It might be called for user lookup, but not for each activity
        expect(findUniqueCalls).toBeLessThan(mockActivitiesCount);
    });

    it('keeps the scan timestamp when fitness fails and rebuilds on recovery', async () => {
        const userId = 'user-123';
        const activity = {
            id: 1000, name: 'Run', type: 'Run', start_date: '2023-01-02T10:00:00Z',
            distance: 5000, moving_time: 1500, elapsed_time: 1500, total_elevation_gain: 50,
            has_heartrate: false,
        };
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: userId, hrMax: 190, sex: 'MALE' });
        (refreshStravaToken as jest.Mock).mockResolvedValue('mock-token');
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: true, status: 200, json: async () => [activity],
        });
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([]);
        (prisma.activity.create as jest.Mock).mockResolvedValue({ id: 'saved-activity' });
        (updateFitnessCache as jest.Mock).mockRejectedValueOnce(new Error('fitness write failed'));

        await expect(syncUserActivities(userId)).rejects.toBeInstanceOf(StravaFitnessRebuildError);
        expect(prisma.activity.create).toHaveBeenCalledTimes(1);
        expect(prisma.user.update).not.toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ lastSyncAt: expect.any(Date) }),
        }));

        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([{
            id: 'saved-activity', stravaId: BigInt(activity.id), name: activity.name,
        }]);
        await expect(syncUserActivities(userId, 'ALL', undefined, true)).resolves.toMatchObject({ skipped: 1 });
        expect(prisma.activity.create).toHaveBeenCalledTimes(1);
        expect(updateFitnessCache).toHaveBeenLastCalledWith(
            userId, [{ startDate: new Date(activity.start_date) }], true,
        );
        expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
            data: { lastSyncAt: expect.any(Date) },
        }));
    });
});

describe('single-activity webhook import', () => {
    const userId = 'user-123';
    const job = { userId, activityId: 1000n, version: 'version-1', fitnessFrom: null };
    const originalDate = new Date('2026-11-20T10:00:00Z');
    const changedDate = new Date('2026-11-23T10:00:00Z');

    beforeEach(() => {
        jest.clearAllMocks();
        (prisma.$transaction as jest.Mock).mockImplementation(work => work(prisma));
        (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
        (prisma.stravaWebhookJob.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: userId, hrMax: 190, sex: 'MALE' });
        (prisma.activity.findUnique as jest.Mock).mockResolvedValue({
            id: 'saved-activity', userId, startDate: originalDate,
        });
        (prisma.activity.update as jest.Mock).mockResolvedValue({ id: 'saved-activity' });
        (refreshStravaToken as jest.Mock).mockResolvedValue('mock-token');
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: true, status: 200, json: async () => ({
                id: 1000, name: 'Run', type: 'Run', start_date: changedDate.toISOString(),
                distance: 5000, moving_time: 1500, elapsed_time: 1500, total_elevation_gain: 50,
                has_heartrate: false,
            }),
        });
    });

    it('records the old date before moving the activity so a rebuild retry can clear the old load', async () => {
        await expect(syncActivityById(job, jest.fn())).resolves.toEqual({
            id: 'saved-activity', startDate: originalDate,
        });
        expect(prisma.stravaWebhookJob.updateMany).toHaveBeenCalledWith({
            where: { userId, activityId: job.activityId, version: job.version },
            data: { fitnessFrom: originalDate },
        });
        expect(prisma.activity.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ startDate: changedDate }),
        }));
        expect((prisma.stravaWebhookJob.updateMany as jest.Mock).mock.invocationCallOrder[0])
            .toBeLessThan((prisma.activity.update as jest.Mock).mock.invocationCallOrder[0]);
    });

    it('retains the checkpoint when a newer event replaces a failed job', async () => {
        (prisma.activity.findUnique as jest.Mock).mockResolvedValue({
            id: 'saved-activity', userId, startDate: changedDate,
        });
        await expect(syncActivityById({ ...job, version: 'version-2', fitnessFrom: originalDate }, jest.fn()))
            .resolves.toMatchObject({ startDate: originalDate });
    });

    it('does not write an activity for a job that was superseded during fetch', async () => {
        (prisma.stravaWebhookJob.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

        await expect(syncActivityById(job, jest.fn())).resolves.toBeNull();
        expect(prisma.activity.update).not.toHaveBeenCalled();
    });
});
