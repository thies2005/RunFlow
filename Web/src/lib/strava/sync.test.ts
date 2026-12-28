
import { StravaFitnessRebuildError, syncActivityById, syncUserActivities } from './sync';
import { prisma } from '@/lib/db';
import { StravaTransientFetchError } from './fetch';
import { refreshStravaToken } from './oauth';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';

// Mock dependencies
jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(),
        syncConnection: { findUnique: jest.fn(), upsert: jest.fn() },
        userConsent: { findFirst: jest.fn() },
        lap: { deleteMany: jest.fn(), createMany: jest.fn() },
        $executeRaw: jest.fn(),
        $queryRaw: jest.fn(async () => [{ id: "user-123" }]),
        stravaWebhookJob: { updateMany: jest.fn() },
        user: {
            updateMany: jest.fn(),
            update: jest.fn(),
            findUnique: jest.fn(),
        },
        deletedStravaActivity: {
            findMany: jest.fn(async () => []),
            findUnique: jest.fn(async () => null),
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
const lease = Object.assign(jest.fn(), { token: 'lease' });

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
        await expect(syncUserActivities(userId, undefined, lease)).resolves.toMatchObject({ synced: mockActivitiesCount, errors: 0 });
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

    it('skips Strava activities previously deleted by the user', async () => {
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE' });
        (refreshStravaToken as jest.Mock).mockResolvedValue('mock-token');
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: true,
            json: async () => [{ id: 5555, name: 'Deleted Run', type: 'Run', start_date: '2026-12-14T10:00:00Z', distance: 5000, moving_time: 1500, elapsed_time: 1500, total_elevation_gain: 20, has_heartrate: false }],
        });
        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([]);
        (prisma.deletedStravaActivity.findMany as jest.Mock).mockResolvedValueOnce([{ stravaId: 5555n }]);

        await expect(syncUserActivities('runner', 'SINCE_LAST_ACTIVITY', lease)).resolves.toMatchObject({ synced: 0, skipped: 1, errors: 0 });
        expect(prisma.activity.create).not.toHaveBeenCalled();
    });

    const remoteRun = {
        id: 1000, name: 'Run', type: 'Run', start_date: '2026-11-23T10:00:00Z',
        distance: 5000, moving_time: 1500, elapsed_time: 1500, total_elevation_gain: 50,
        has_heartrate: false, laps: [{ elapsed_time: 90 }],
    };

    function mockRunScan() {
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE' });
        (refreshStravaToken as jest.Mock).mockResolvedValue('mock-token');
        (global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
            ok: true, status: 200, json: async () => url.includes('/athlete/activities') ? [remoteRun] : {},
        }));
    }

    it('propagates a broken history stream without publishing either checkpoint', async () => {
        mockRunScan();
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE', lastSyncAt: new Date() });
        (prisma.syncConnection.findUnique as jest.Mock).mockResolvedValueOnce(null);
        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([]);
        (global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
            ok: true, json: async () => {
                if (url.includes('/streams')) throw new TypeError('connection closed');
                return url.includes('after=') ? [] : [remoteRun];
            },
        }));
        await expect(syncUserActivities('runner', 'SINCE_LAST_ACTIVITY', lease)).rejects.toBeInstanceOf(StravaTransientFetchError);
        expect(prisma.syncConnection.upsert).not.toHaveBeenCalled();
        expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('forwards committed rows for feedback when the next page fails', async () => {
        mockRunScan();
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, lastSyncAt: new Date() });
        (prisma.syncConnection.findUnique as jest.Mock).mockResolvedValueOnce(null);
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([]);
        (prisma.activity.create as jest.Mock).mockResolvedValueOnce({ id: 'committed' });
        (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
            if (url.includes('/athlete/activities') && !url.includes('after=')) throw new TypeError('closed');
            return { ok: true, json: async () => url.includes('/athlete/activities') ? [remoteRun] : {} };
        });
        const queueFeedback = jest.fn();
        await expect(syncUserActivities('runner', 'SINCE_LAST_ACTIVITY', lease, false, queueFeedback))
            .rejects.toBeInstanceOf(StravaTransientFetchError);
        expect(queueFeedback).toHaveBeenCalledWith(['committed']);
        expect(prisma.syncConnection.upsert).not.toHaveBeenCalled();
    });

    it('checkpoints a full history page without fetching a second one', async () => {
        mockRunScan();
        const lastSyncAt = new Date('2026-12-10T00:00:00Z');
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE', lastSyncAt });
        (prisma.syncConnection.findUnique as jest.Mock).mockResolvedValueOnce(null);
        const rows = Array.from({ length: 200 }, (_, id) => ({ ...remoteRun, id: id + 1 }));
        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce(rows.map(rawJson => ({
            source: 'STRAVA', stravaId: BigInt(rawJson.id), type: 'RUN', calories: 500, rawJson,
        })));
        (global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
            ok: true, json: async () => url.includes('after=') ? [] : rows,
        }));
        await expect(syncUserActivities('runner', 'SINCE_LAST_ACTIVITY', lease)).resolves.toMatchObject({ skipped: 200 });
        expect(global.fetch).toHaveBeenCalledTimes(2);
        expect(prisma.syncConnection.upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: { lastSyncAt: expect.any(Date), lastSyncStatus: 'history:1796688001:2' },
        }));
    });

    it('resumes one historical page, imports a delayed run and refreshes an edited complete row', async () => {
        mockRunScan();
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE', lastSyncAt: new Date() });
        (prisma.syncConnection.findUnique as jest.Mock).mockResolvedValue({ lastSyncStatus: 'history:1800000000:3' });
        const row = { id: 'existing', source: 'STRAVA', stravaId: 1000n, type: 'RUN', calories: 500,
            startDate: new Date(remoteRun.start_date), rawJson: { ...remoteRun, name: 'Old', gear_id: 'g1' } };
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([]).mockResolvedValueOnce([row]);
        (prisma.activity.findUnique as jest.Mock).mockResolvedValueOnce(row);
        (prisma.activity.update as jest.Mock).mockResolvedValueOnce(row);
        (prisma.activity.create as jest.Mock).mockResolvedValueOnce({ id: 'delayed' });
        const pages: string[] = [];
        (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
            if (!url.includes('/athlete/activities')) return { ok: true, json: async () => ({}) };
            pages.push(url);
            return { ok: true, json: async () => url.includes('after=') ? [] : [{ ...remoteRun, gear_id: null }, { ...remoteRun, id: 1001 }] };
        });
        await expect(syncUserActivities('runner', 'SINCE_LAST_ACTIVITY', lease)).resolves.toMatchObject({ synced: 2 });
        expect(pages).toHaveLength(2);
        expect(pages[1]).toContain('page=3&per_page=200&before=1800000000');
        expect(prisma.activity.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ name: 'Run', gearId: null }),
        }));
        expect(prisma.syncConnection.upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: { lastSyncAt: expect.any(Date), lastSyncStatus: 'complete' },
        }));
        (prisma.syncConnection.findUnique as jest.Mock).mockResolvedValue({ lastSyncAt: new Date() });
        await syncUserActivities('runner', 'SINCE_LAST_ACTIVITY', lease);
        expect(pages).toHaveLength(3);
    });

    it('imports a separate Strava ID despite an identical fingerprint on a linked original', async () => {
        mockRunScan();
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([])
            .mockResolvedValueOnce([]).mockResolvedValueOnce([{
                id: 'other', source: 'RUNFLOW', stravaId: 999n,
                startDate: new Date(remoteRun.start_date), distance: 5000, movingTime: 1500,
            }]);
        (prisma.activity.create as jest.Mock).mockResolvedValue({ id: 'new' });
        await expect(syncUserActivities('runner', 'ALL', lease)).resolves.toMatchObject({ synced: 1, errors: 0 });
        expect(prisma.activity.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ userId: 'runner', source: 'STRAVA', stravaId: 1000n }),
        });
        expect(prisma.activity.update).not.toHaveBeenCalled();
    });

    it('still refreshes metrics and laps when the same Strava row is confirmed under lock', async () => {
        mockRunScan();
        const row = {
            id: 'existing', userId: 'runner', source: 'STRAVA', stravaId: 1000n, type: 'RUN', calories: null,
            startDate: new Date(remoteRun.start_date),
        };
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([]).mockResolvedValueOnce([row]);
        (prisma.activity.findUnique as jest.Mock).mockResolvedValueOnce(row);
        (prisma.activity.update as jest.Mock).mockResolvedValueOnce(row);
        await expect(syncUserActivities('runner', 'ALL', lease)).resolves.toMatchObject({ synced: 1, errors: 0 });
        expect(prisma.activity.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: row.id } }));
        expect(prisma.lap.createMany).toHaveBeenCalledTimes(1);
    });

    it.each([['FIT_UPLOAD', 1000n], ['RUNFLOW', 1000n], ['STRAVA', 1001n]] as const)(
        'skips a stale scan when the row now belongs to %s with ID %s', async (source, stravaId) => {
            mockRunScan();
            const snapshot = {
                id: 'existing', userId: 'runner', source: 'STRAVA', stravaId: 1000n, type: 'RUN', calories: null,
            };
            const current = { ...snapshot, source, stravaId };
            (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([snapshot]);
            (prisma.activity.findUnique as jest.Mock).mockImplementationOnce(async ({ where }) =>
                where.source === current.source && where.stravaId === current.stravaId ? current : null);
            await expect(syncUserActivities('runner', 'ALL', lease)).resolves.toMatchObject({ skipped: 1, errors: 0 });
            expect(prisma.activity.findUnique).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 'existing', userId: 'runner', source: 'STRAVA', stravaId: 1000n },
            }));
            expect(prisma.activity.update).not.toHaveBeenCalled();
            expect(prisma.activity.create).not.toHaveBeenCalled();
            expect(prisma.lap.deleteMany).not.toHaveBeenCalled();
        },
    );

    it('does not refresh missing metrics on an exported original', async () => {
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE' });
        (refreshStravaToken as jest.Mock).mockResolvedValue('mock-token');
        (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => [{ id: 1000 }] });
        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([{
            id: 'original', stravaId: 1000n, source: 'RUNFLOW', type: 'RUN', calories: null,
        }]);
        await expect(syncUserActivities('runner', 'ALL', lease)).resolves.toMatchObject({ skipped: 1, errors: 0 });
        expect(prisma.activity.update).not.toHaveBeenCalled();
        expect(prisma.lap.deleteMany).not.toHaveBeenCalled();
    });

    it('scans past 10,000 existing activities using a stable upper bound', async () => {
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE' });
        (refreshStravaToken as jest.Mock).mockResolvedValue('mock-token');
        const bounds = new Set<string | null>();
        (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
            const params = new URL(url).searchParams;
            bounds.add(params.get('before'));
            const page = Number(params.get('page'));
            const rows = Array.from({ length: page <= 50 ? 200 : 1 }, (_, i) => ({ id: page * 200 + i }));
            return { ok: true, json: async () => rows };
        });
        (prisma.activity.findMany as jest.Mock).mockImplementation(async ({ where }) =>
            where.stravaId.in.map((stravaId: bigint) => ({ stravaId, type: 'OTHER' })));
        await expect(syncUserActivities('runner', 'ALL', lease)).resolves.toMatchObject({ skipped: 10001, errors: 0 });
        expect(bounds.size).toBe(1);
        expect(bounds.has(null)).toBe(false);
    });

    it('repairs a dirty date from a failed page even if the next scan is empty', async () => {
        const dirty = new Date('2023-01-02T10:00:00Z');
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 190, sex: 'MALE', fitnessDirtyFrom: dirty });
        (refreshStravaToken as jest.Mock).mockResolvedValue('mock-token');
        (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => [] });
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([]);
        await syncUserActivities('runner', 'ALL', lease);
        expect(updateFitnessCache).toHaveBeenCalledWith('runner', [{ startDate: dirty }], true, lease);
        expect(prisma.user.updateMany).toHaveBeenCalledWith({
            where: { id: 'runner', fitnessDirtyFrom: dirty }, data: { fitnessDirtyFrom: null },
        });
        expect((prisma.user.updateMany as jest.Mock).mock.invocationCallOrder[0])
            .toBeLessThan((prisma.user.update as jest.Mock).mock.invocationCallOrder[0]);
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

        await expect(syncUserActivities(userId, undefined, lease)).rejects.toBeInstanceOf(StravaFitnessRebuildError);
        expect(prisma.activity.create).toHaveBeenCalledTimes(1);
        expect(prisma.user.update).not.toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ lastSyncAt: expect.any(Date) }),
        }));

        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([{
            id: 'saved-activity', stravaId: BigInt(activity.id), name: activity.name,
        }]);
        await expect(syncUserActivities(userId, 'ALL', lease, true)).resolves.toMatchObject({ skipped: 1 });
        expect(prisma.activity.create).toHaveBeenCalledTimes(1);
        expect(updateFitnessCache).toHaveBeenLastCalledWith(
            userId, [{ startDate: new Date(activity.start_date) }], true, lease,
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
            id: 'saved-activity', userId, source: 'STRAVA', startDate: originalDate,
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

    it('rejects a withdrawn consent before locking the activity or writing', async () => {
        (prisma.userConsent.findFirst as jest.Mock).mockResolvedValueOnce({ action: 'WITHDRAWN' });
        await expect(syncActivityById(job, lease)).rejects.toThrow('Health consent withdrawn');
        expect(prisma.activity.update).not.toHaveBeenCalled();
        expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    });

    it('rejects a stolen database lease even with a healthy local heartbeat', async () => {
        (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([]);
        await expect(syncActivityById(job, lease)).rejects.toThrow('lease expired');
        expect(prisma.activity.update).not.toHaveBeenCalled();
        expect((prisma.$executeRaw as jest.Mock).mock.calls.map(call => JSON.parse(call[1])[0]))
            .toEqual(['health-data', 'activity-import']);
    });

    it('propagates lap failures to roll back the activity and retry the job', async () => {
        (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: true, json: async () => ({
            id: 1000, name: 'Run', type: 'Run', start_date: changedDate.toISOString(),
            distance: 5000, moving_time: 1500, elapsed_time: 1500, total_elevation_gain: 50,
            has_heartrate: false, laps: [{ elapsed_time: 90 }],
        }) });
        (prisma.lap.createMany as jest.Mock).mockRejectedValueOnce(new Error('lap failure'));
        await expect(syncActivityById(job, lease)).rejects.toThrow('lap failure');
    });

    it.each(['RUNFLOW', 'MANUAL', 'GPX_UPLOAD'])('preserves an exported %s activity and its laps', async source => {
        (prisma.activity.findUnique as jest.Mock).mockResolvedValue({
            id: 'original', userId, source, startDate: originalDate,
        });
        await expect(syncActivityById(job, lease)).resolves.toMatchObject({ id: 'original' });
        expect(prisma.activity.update).not.toHaveBeenCalled();
        expect(prisma.lap.deleteMany).not.toHaveBeenCalled();
        expect(prisma.activity.create).not.toHaveBeenCalled();
    });

    it('creates a separate webhook activity for a different positive ID with the same fingerprint', async () => {
        (prisma.activity.findUnique as jest.Mock).mockResolvedValue(null);
        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([{
            id: 'other', source: 'STRAVA', stravaId: 999n,
            startDate: changedDate, movingTime: 1500, distance: 5000,
        }]);
        (prisma.activity.create as jest.Mock).mockResolvedValueOnce({ id: 'new' });
        await expect(syncActivityById(job, lease)).resolves.toMatchObject({ id: 'new' });
        expect(prisma.activity.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ userId, source: 'STRAVA', stravaId: job.activityId }),
        });
        expect(prisma.activity.update).not.toHaveBeenCalled();
    });

    it('preserves a matching recording when a webhook arrives before the upload response', async () => {
        (prisma.activity.findUnique as jest.Mock).mockResolvedValue(null);
        (prisma.activity.findMany as jest.Mock).mockResolvedValueOnce([{
            id: 'original', source: 'RUNFLOW', stravaId: null,
            startDate: changedDate, movingTime: 1500, distance: 5000,
        }]);
        await expect(syncActivityById(job, lease)).resolves.toMatchObject({ id: 'original' });
        expect(prisma.activity.update).not.toHaveBeenCalled();
        expect(prisma.activity.create).not.toHaveBeenCalled();
    });

    it('records the old date before moving the activity so a rebuild retry can clear the old load', async () => {
        await expect(syncActivityById(job, lease)).resolves.toEqual({
            id: 'saved-activity', startDate: originalDate,
        });
        expect(prisma.stravaWebhookJob.updateMany).toHaveBeenCalledWith({
            where: { userId, activityId: job.activityId, version: job.version },
            data: { fitnessFrom: originalDate },
        });
        expect(prisma.activity.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ startDate: changedDate, streams: undefined }),
        }));
        expect((prisma.stravaWebhookJob.updateMany as jest.Mock).mock.invocationCallOrder[0])
            .toBeLessThan((prisma.activity.update as jest.Mock).mock.invocationCallOrder[0]);
    });

    it('retains the checkpoint when a newer event replaces a failed job', async () => {
        (prisma.activity.findUnique as jest.Mock).mockResolvedValue({
            id: 'saved-activity', userId, source: 'STRAVA', startDate: changedDate,
        });
        await expect(syncActivityById({ ...job, version: 'version-2', fitnessFrom: originalDate }, lease))
            .resolves.toMatchObject({ startDate: originalDate });
    });

    it('does not write an activity for a job that was superseded during fetch', async () => {
        (prisma.stravaWebhookJob.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

        await expect(syncActivityById(job, lease)).resolves.toBeNull();
        expect(prisma.activity.update).not.toHaveBeenCalled();
    });

    it('selects active non-deleted goals when enriching webhook activities', async () => {
        await syncActivityById(job, lease);
        expect(prisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({
                goals: {
                    where: { isActive: true, deletedAt: null },
                    orderBy: { raceDate: 'asc' },
                    select: { currentVdot: true },
                    take: 1,
                },
            }),
        }));
    });
});
