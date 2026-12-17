/** @jest-environment node */

jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(work => work(prisma)),
        $executeRaw: jest.fn(),
        activity: {
            findUnique: jest.fn(), findMany: jest.fn(async () => []),
            create: jest.fn(async ({ data }) => ({ ...data, id: 'imported' })),
        },
        syncConnection: {
            findUnique: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn(),
        },
        user: {
            findUnique: jest.fn(),
        },
        goal: { findFirst: jest.fn(async () => null) },
        workout: {
            findMany: jest.fn(),
            findFirst: jest.fn(),
        },
    },
}));

jest.mock('@/lib/health/consent-gate', () => ({ healthDataConsentWithdrawn: async () => false }));

jest.mock('@/lib/crypto', () => ({
    decryptToken: jest.fn(() => 'test-api-key'),
    encryptToken: jest.fn((v: string) => `enc:${v}`),
}));

jest.mock('@/lib/ai/safeFetch', () => ({
    safeFetch: jest.fn(),
}));

jest.mock('@/lib/plans/autoPair', () => ({ autoPairActivitiesToWorkouts: jest.fn(async () => ({ pairedCount: 1 })) }));
jest.mock('@/lib/metrics/fitnessCache', () => ({ updateFitnessCache: jest.fn(async () => {}) }));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn(async () => {}) }));

import { autoPairActivitiesToWorkouts } from '@/lib/plans/autoPair';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { prisma } from '@/lib/db';
import { safeFetch } from '@/lib/ai/safeFetch';
import {
    buildIntervalsEventPayload,
    intervalsActivityTiming,
    syncIntervalsForUser,
    ensureIntervalsRunPaceSettings,
    pushUpcomingWorkoutsToIntervals,
    pushWorkoutToIntervals,
    runScheduledIntervalsAutoPush,
    runScheduledIntervalsSync,
    updateIntervalsConnectionSettings,
} from '../intervals';

const mockSyncConnection = prisma.syncConnection as jest.Mocked<typeof prisma.syncConnection>;
const mockUser = prisma.user as jest.Mocked<typeof prisma.user>;
const mockWorkout = prisma.workout as jest.Mocked<typeof prisma.workout>;
const mockSafeFetch = safeFetch as jest.MockedFunction<typeof safeFetch>;

describe('Intervals.icu upcoming batch push & auto-push', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockUser.findUnique.mockResolvedValue({ trainingTimezone: 'Europe/Bucharest' } as never);
    });

    it('resolves elapsed-only local starts in the athlete zone and respects explicit offsets', () => {
        const raw = { start_date: 'invalid', start_date_local: '2026-07-01T00:15:00', elapsed_time: 300 };
        expect(intervalsActivityTiming(raw, 'Europe/Bucharest')).toEqual({
            startDate: new Date('2026-06-30T21:15:00Z'), movingTime: 300, elapsedTime: 300,
        });
        expect(intervalsActivityTiming({ ...raw, start_date: '2026-07-01T00:15:00-03:00' }, 'UTC')?.startDate)
            .toEqual(new Date('2026-07-01T03:15:00Z'));
        expect(intervalsActivityTiming({ ...raw, start_date_local: '2026-03-08T02:30:00' }, 'America/New_York')?.startDate)
            .toEqual(new Date('2026-03-08T07:30:00Z'));
    });

    it('checks the mobile revisions before pushing a stale workout or another active goal', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({ id: 'c', externalAthleteId: 'i1', encryptedApiKey: 'key' } as never);
        mockWorkout.findFirst.mockResolvedValueOnce(null);
        await expect(pushWorkoutToIntervals('u', 'w', 3)).rejects.toThrow('schedule changed');
        expect(mockWorkout.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'w', revision: 3, goal: { userId: 'u', deletedAt: null } }),
        }));
        mockWorkout.findMany.mockResolvedValueOnce([]);
        await expect(pushUpcomingWorkoutsToIntervals('u', 14, { goalId: 'g', expectedPlanRevision: 7 }))
            .rejects.toThrow('schedule changed');
        expect(mockWorkout.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ goal: { id: 'g', planRevision: 7, userId: 'u', isActive: true, deletedAt: null } }),
        }));
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('cleans up stale runflow-* events while preserving active and non-RunFlow events', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({ id: 'c', externalAthleteId: 'i1', encryptedApiKey: 'key' } as never);
        mockSyncConnection.update.mockResolvedValue({} as never);
        mockWorkout.findMany.mockResolvedValueOnce([{
            id: 'w-active',
            description: 'Easy Ride',
            customName: null,
            workoutType: 'RIDE',
            sport: 'BIKE',
            scheduledDate: new Date('2026-12-18T10:00:00Z'),
            scheduledDateLocal: new Date('2026-12-18T00:00:00Z'),
            targetDuration: 2400,
            targetDistance: null,
            structuredSteps: null,
        }] as never);
        mockWorkout.findMany.mockResolvedValueOnce([{ id: 'w-old-plan' }] as never);
        mockSafeFetch
            // 1. Bulk push
            .mockResolvedValueOnce(Response.json([{ id: 101, external_id: 'runflow-w-active' }]))
            // 2. List events for stale cleanup
            .mockResolvedValueOnce(Response.json([
                { id: 101, external_id: 'runflow-w-active' },
                { id: 202, external_id: 'runflow-w-old-plan' },
                { id: 203, external_id: 'runflow-direct' },
                { id: 303, external_id: 'garmin-123' },
                { id: 404 },
            ]))
            // 3. Delete stale event 202
            .mockResolvedValueOnce(new Response(null, { status: 204 }));

        const res = await pushUpcomingWorkoutsToIntervals('u', 14);
        expect(res).toMatchObject({ pushed: 1, failed: 0, total: 1, cleanedUp: 1 });
        expect(mockSafeFetch).toHaveBeenCalledTimes(3);
        expect(mockSafeFetch.mock.calls[2][0]).toContain('/api/v1/athlete/i1/events/202');
        expect(mockSafeFetch.mock.calls[2][1]).toMatchObject({ method: 'DELETE' });
    });

    it('preserves other goals and DIRECT events on an empty scoped push', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({ id: 'c', externalAthleteId: 'i1', encryptedApiKey: 'key' } as never);
        jest.mocked(prisma.goal.findFirst).mockResolvedValueOnce({ id: 'g' } as never);
        mockWorkout.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        mockSafeFetch.mockResolvedValueOnce(Response.json([
            { id: 1, external_id: 'runflow-other-goal' }, { id: 2, external_id: 'runflow-direct' },
        ]));
        await expect(pushUpcomingWorkoutsToIntervals('u', 14, { goalId: 'g', expectedPlanRevision: 7 }))
            .resolves.toMatchObject({ cleanedUp: 0 });
        expect(mockWorkout.findMany.mock.calls[1][0]?.where).toEqual({
            id: { in: ['other-goal', 'direct'] }, goal: { userId: 'u', id: 'g' },
            OR: [
                { isCompleted: true }, { workoutType: 'REST' },
                { goal: { isActive: false } }, { goal: { deletedAt: { not: null } } },
            ],
        });
        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    });

    it('pushes all workouts in bounded batches and protects the last event from cleanup', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({ id: 'c', externalAthleteId: 'i1', encryptedApiKey: 'key' } as never);
        const rows = Array.from({ length: 61 }, (_, i) => ({
            id: String(i), description: 'Ride', workoutType: 'RIDE', sport: 'BIKE', scheduledDate: new Date(),
        }));
        mockWorkout.findMany.mockResolvedValueOnce(rows as never);
        const events = rows.map(row => ({ id: row.id, external_id: 'runflow-' + row.id }));
        mockSafeFetch.mockResolvedValueOnce(Response.json(events.slice(0, 60)))
            .mockResolvedValueOnce(Response.json(events.slice(60)))
            .mockResolvedValueOnce(Response.json(events));
        await expect(pushUpcomingWorkoutsToIntervals('u', 60))
            .resolves.toMatchObject({ total: 61, pushed: 61, failed: 0, cleanedUp: 0 });
        expect(mockWorkout.findMany.mock.calls[0][0]?.take).toBeUndefined();
        expect(mockSafeFetch.mock.calls.slice(0, 2).map(call => JSON.parse(String(call[1]?.body)).length)).toEqual([60, 1]);
        expect(mockSafeFetch).toHaveBeenCalledTimes(3);
    });

    it('finalizes imported activities even when the wellness request throws', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({ id: 'c', externalAthleteId: 'i1', encryptedApiKey: 'key', autoPullActivities: true } as never);
        mockSyncConnection.update.mockResolvedValue({} as never);
        mockSafeFetch.mockResolvedValueOnce(Response.json([{
            id: 'i99', type: 'Run', start_date: '2026-12-10T07:00:00Z', moving_time: 3000, distance: 10000,
        }])).mockRejectedValueOnce(new Error('timeout'));
        await expect(syncIntervalsForUser('u')).rejects.toThrow('timeout');
        expect(autoPairActivitiesToWorkouts).toHaveBeenCalledWith('u', [expect.objectContaining({ id: 'imported' })]);
        expect(updateFitnessCache).toHaveBeenCalledTimes(1);
    });

    it('recovers older Android repeat and pace defaults before proxy export', () => {
        const payload = buildIntervalsEventPayload({
            id: 'w1', description: 'Repeats', workoutType: 'INTERVALS', sport: 'RUN', scheduledDate: new Date(),
            scheduledDateLocal: null, targetDuration: null,
            structuredSteps: { steps: [{ times: 3, steps: [
                { kind: 'work', label: 'Rep', duration: { type: 'distance', meters: 400 }, target: { type: 'pace', zoneLabel: 'R' } },
            ] }] },
        });
        expect(payload.target).toBe('PACE');
        expect(payload.description.match(/400mtr Z6 Pace/g)).toHaveLength(3);
    });

    it('keeps a zone-only anaerobic ride in power mode', () => {
        const payload = buildIntervalsEventPayload({
            id: 'w2', description: 'Ride', workoutType: 'RIDE', sport: 'BIKE', scheduledDate: new Date(),
            scheduledDateLocal: null, targetDuration: null,
            structuredSteps: { version: 2, source: 'builder', steps: [
                { kind: 'work', duration: { type: 'time', seconds: 120 }, target: { type: 'power', zoneLabel: 'Anaerobic' } },
            ] },
        });
        expect(payload.target).toBe('POWER');
        expect(payload.description).toContain('2m Z6');
    });

    it('builds a Ride event payload with %FTP description and runflow external_id', () => {
        const payload = buildIntervalsEventPayload({
            id: 'w_123',
            description: 'Easy Z2 Spin',
            workoutType: 'RIDE',
            sport: 'BIKE',
            scheduledDate: new Date('2026-12-12T10:00:00Z'),
            scheduledDateLocal: new Date('2026-12-12T00:00:00Z'),
            targetDuration: 2400,
            structuredSteps: {
                version: 2,
                source: 'builder',
                sport: 'BIKE',
                steps: [
                    {
                        kind: 'work',
                        label: 'Z2 Spin',
                        duration: { type: 'time', seconds: 2400 },
                        target: { type: 'power', ftpPercent: 60 },
                    },
                ],
            },
        });

        expect(payload).toEqual({
            category: 'WORKOUT',
            start_date_local: '2026-12-12T07:00:00',
            type: 'Ride',
            name: 'Easy Z2 Spin',
            description: '- Spin 40m 60%',
            target: 'POWER',
            external_id: 'runflow-w_123',
        });

        const paceRunPayload = buildIntervalsEventPayload({
            id: 'w_run_pace',
            description: 'Walk-Run',
            workoutType: 'INTERVALS',
            sport: 'RUN',
            scheduledDate: new Date('2026-12-19T00:00:00Z'),
            scheduledDateLocal: new Date('2026-12-19T00:00:00Z'),
            targetDuration: 1920,
            targetDistance: 4000,
            structuredSteps: {
                version: 2,
                source: 'mcp',
                sport: 'RUN',
                steps: [
                    { kind: 'work', label: 'Easy Run', duration: { type: 'distance', meters: 400 }, target: { type: 'pace', unit: 'sec_per_km', min: 320, max: 355 } },
                    { kind: 'recovery', label: 'Walk', duration: { type: 'distance', meters: 100 }, target: { type: 'hr', zone: 1 } },
                ],
            },
        });
        expect(paceRunPayload.target).toBe('PACE');

        const hrRunPayload = buildIntervalsEventPayload({
            id: 'w_run_hr', targetHrZone: 2,
            description: 'Easy HR Run',
            workoutType: 'EASY',
            sport: 'RUN',
            scheduledDate: new Date('2026-12-20T00:00:00Z'),
            scheduledDateLocal: new Date('2026-12-20T00:00:00Z'),
            targetDuration: 1800,
            targetDistance: null,
            structuredSteps: null,
        });
        expect(hrRunPayload.target).toBe('HR');

        const strengthPayload = buildIntervalsEventPayload({
            id: 'w_str',
            description: 'Core',
            workoutType: 'STRENGTH',
            sport: 'STRENGTH',
            scheduledDate: new Date('2026-12-21T00:00:00Z'),
            scheduledDateLocal: new Date('2026-12-21T00:00:00Z'),
            targetDuration: 1800,
            targetDistance: null,
            structuredSteps: null,
        });
        expect('target' in strengthPayload).toBe(false);
    });

    it('pushes upcoming non-REST workouts via single bulk upsert request within exact 14-day window', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({
            id: 'conn_1',
            userId: 'u_1',
            provider: 'INTERVALS_ICU',
            externalAthleteId: 'i12345',
            encryptedApiKey: 'enc:key',
            autoPushWorkouts: true,
            autoPullActivities: true,
        } as never);
        mockWorkout.findMany.mockResolvedValue([
            {
                id: 'w_1',
                description: 'Z2 Ride',
                workoutType: 'RIDE',
                sport: 'BIKE',
                scheduledDate: new Date('2026-12-12T00:00:00Z'),
                scheduledDateLocal: new Date('2026-12-12T00:00:00Z'),
                targetDuration: 3600,
                structuredSteps: null,
            },
            {
                id: 'w_2',
                description: 'Easy Run',
                workoutType: 'EASY',
                sport: 'RUN',
                scheduledDate: new Date('2026-12-13T00:00:00Z'),
                scheduledDateLocal: new Date('2026-12-13T00:00:00Z'),
                targetDuration: 1800,
                structuredSteps: null,
            },
        ] as never);
        mockSafeFetch.mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => [{ external_id: 'runflow-w_2' }, { external_id: 'runflow-w_1' }],
        } as Response);
        mockSyncConnection.update.mockResolvedValue({} as never);

        const res = await pushUpcomingWorkoutsToIntervals('u_1', 14);

        expect(res).toEqual({
            pushed: 2,
            failed: 0,
            total: 2,
            daysAhead: 14,
            pushedWorkoutIds: ['w_1', 'w_2'],
            cleanedUp: 0,
        });
        expect(mockSafeFetch).toHaveBeenCalledTimes(2);
        expect(mockSafeFetch.mock.calls[0][0]).toBe('https://intervals.icu/api/v1/athlete/i12345/events/bulk?upsert=true');
        expect(mockSafeFetch.mock.calls[1][0]).toContain('https://intervals.icu/api/v1/athlete/i12345/events?oldest=');
        const sentBody = JSON.parse(String(mockSafeFetch.mock.calls[0][1]?.body));
        expect(Array.isArray(sentBody)).toBe(true);
        expect(sentBody).toHaveLength(2);
        expect(sentBody[0].external_id).toBe('runflow-w_1');
        expect(sentBody[1].external_id).toBe('runflow-w_2');

        // Verify exact 14-day window (not 15 days)
        const whereArg = mockWorkout.findMany.mock.calls[0][0]?.where as { OR: Array<{ scheduledDateLocal?: { gte: Date; lte: Date } }> };
        const range = whereArg.OR[0].scheduledDateLocal!;
        expect(range.lte.getTime() - range.gte.getTime()).toBe(14 * 86_400_000 - 1);
    });

    it('counts only unique requested external IDs and leaves partial batches retryable', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({
            id: 'conn', externalAthleteId: 'i123', encryptedApiKey: 'enc:key',
        } as never);
        mockWorkout.findMany.mockResolvedValue(['a', 'b'].map(id => ({
            id, description: 'Ride', workoutType: 'RIDE', sport: 'BIKE', scheduledDate: new Date(),
        })) as never);
        mockSyncConnection.update.mockResolvedValue({} as never);
        mockSafeFetch.mockResolvedValueOnce(Response.json([
            { external_id: 'runflow-b' }, { external_id: 'runflow-b' }, { external_id: 'runflow-other' }, { id: 1 },
        ])).mockResolvedValueOnce(Response.json({ unknown: true }));
        await expect(pushUpcomingWorkoutsToIntervals('u')).resolves.toMatchObject({
            pushed: 1, failed: 1, pushedWorkoutIds: ['b'],
        });
        expect(mockSyncConnection.update).toHaveBeenCalledWith(expect.objectContaining({
            data: { lastSyncAt: expect.any(Date), lastSyncStatus: expect.stringContaining('1/2') },
        }));
        await expect(pushUpcomingWorkoutsToIntervals('u')).resolves.toMatchObject({
            pushed: 0, failed: 2, pushedWorkoutIds: [],
        });
    });

    it('does not count a user as processed when scheduled push confirms zero workouts', async () => {
        const conn = { id: 'conn', userId: 'u', externalAthleteId: 'i123', encryptedApiKey: 'key',
            autoPullActivities: false, autoPushWorkouts: true };
        mockSyncConnection.findMany.mockResolvedValue([conn] as never);
        mockSyncConnection.findUnique.mockResolvedValue(conn as never);
        mockSyncConnection.update.mockResolvedValue({} as never);
        mockWorkout.findMany.mockResolvedValue([{
            id: 'a', description: 'Ride', workoutType: 'RIDE', sport: 'BIKE', scheduledDate: new Date(),
        }] as never);
        mockSafeFetch.mockResolvedValueOnce(Response.json([]));
        const res = await runScheduledIntervalsSync();
        expect(res).toMatchObject({ processed: 0, failedPushes: 1, failedUsers: 1, pushedWorkouts: 0 });
    });

    it('retains wellness HTTP errors after an empty scheduled push', async () => {
        const conn = { id: 'conn', userId: 'u', externalAthleteId: 'i123', encryptedApiKey: 'key',
            autoPullActivities: true, autoPushWorkouts: true };
        mockSyncConnection.findMany.mockResolvedValue([conn] as never);
        mockSyncConnection.findUnique.mockResolvedValue(conn as never);
        mockSyncConnection.update.mockResolvedValue({} as never);
        mockWorkout.findMany.mockResolvedValue([] as never);
        mockSafeFetch.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(new Response(null, { status: 503 }));
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect((await runScheduledIntervalsSync()).failedPulls).toBe(1);
            expect(mockSyncConnection.update).toHaveBeenLastCalledWith(expect.objectContaining({
                data: expect.objectContaining({ lastSyncStatus: expect.stringMatching(/ERROR: .*wellness.*503/) }),
            }));
        } finally {
            spy.mockRestore();
        }
    });

    it('surfaces Run settings rate limits and leaves custom zones untouched', async () => {
        mockSafeFetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
        await expect(ensureIntervalsRunPaceSettings('i123', 'Basic test')).rejects.toThrow(/HTTP 429/);
        mockSafeFetch.mockResolvedValueOnce(Response.json({
            pace_zones: [80, 100, 999], threshold_pace: 3.8, pace_units: 'MINS_KM', workout_order: 'POWER_HR_PACE',
        }));
        expect(await ensureIntervalsRunPaceSettings('i123', 'Basic test')).toBe(false);
        expect(mockSafeFetch).toHaveBeenCalledTimes(2);
    });

    it('updates lastSyncAt on upstream failure to back off broken credentials', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({
            id: 'conn_1',
            userId: 'u_1',
            provider: 'INTERVALS_ICU',
            externalAthleteId: 'i12345',
            encryptedApiKey: 'enc:key',
            autoPushWorkouts: true,
            autoPullActivities: true,
        } as never);
        mockWorkout.findMany.mockResolvedValue([
            {
                id: 'w_1',
                description: 'Z2 Ride',
                workoutType: 'RIDE',
                sport: 'BIKE',
                scheduledDate: new Date('2026-12-12T00:00:00Z'),
                scheduledDateLocal: new Date('2026-12-12T00:00:00Z'),
                targetDuration: 3600,
                structuredSteps: null,
            },
        ] as never);
        mockSafeFetch.mockResolvedValue({
            ok: false,
            status: 401,
            body: { cancel: jest.fn().mockResolvedValue(undefined) },
        } as unknown as Response);
        mockSyncConnection.update.mockResolvedValue({} as never);

        await expect(pushUpcomingWorkoutsToIntervals('u_1', 14)).rejects.toThrow(/HTTP 401/);
        expect(mockSyncConnection.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'conn_1' },
                data: expect.objectContaining({
                    lastSyncAt: expect.any(Date),
                    lastSyncStatus: expect.stringContaining('HTTP 401'),
                }),
            })
        );
    });

    it('throws when requireAutoPush is true and autoPushWorkouts is disabled', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({
            id: 'conn_1',
            userId: 'u_1',
            provider: 'INTERVALS_ICU',
            externalAthleteId: 'i12345',
            encryptedApiKey: 'enc:key',
            autoPushWorkouts: false,
            autoPullActivities: true,
        } as never);

        await expect(
            pushUpcomingWorkoutsToIntervals('u_1', 14, { requireAutoPush: true })
        ).rejects.toThrow(/not configured/i);
    });

    it('requires credentials before allowing updateIntervalsConnectionSettings', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({
            id: 'conn_1',
            encryptedApiKey: null,
            externalAthleteId: 'i12345',
        } as never);

        await expect(
            updateIntervalsConnectionSettings('u_1', { autoPushWorkouts: false })
        ).rejects.toThrow(/not configured/i);
    });

    it('updates autoPushWorkouts setting via updateIntervalsConnectionSettings', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({
            id: 'conn_1',
            encryptedApiKey: 'enc:key',
            externalAthleteId: 'i12345',
        } as never);
        mockSyncConnection.update.mockResolvedValue({
            id: 'conn_1',
            provider: 'INTERVALS_ICU',
            externalAthleteId: 'i12345',
            autoPullActivities: true,
            autoPushWorkouts: false,
            lastSyncAt: null,
            lastSyncStatus: 'OK',
        } as never);

        const updated = await updateIntervalsConnectionSettings('u_1', { autoPushWorkouts: false });
        expect(updated.autoPushWorkouts).toBe(false);
    });

    it('isolates per-user failures and orders oldest-first in runScheduledIntervalsAutoPush', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        mockSyncConnection.findMany.mockResolvedValue([
            { userId: 'u_fail' },
            { userId: 'u_ok' },
        ] as never);
        mockSyncConnection.findUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
                id: 'conn_ok',
                userId: 'u_ok',
                provider: 'INTERVALS_ICU',
                externalAthleteId: 'i999',
                encryptedApiKey: 'enc:key',
                autoPushWorkouts: true,
                autoPullActivities: true,
            } as never);
        mockWorkout.findMany.mockResolvedValue([] as never);
        mockSyncConnection.update.mockResolvedValue({} as never);

        const result = await runScheduledIntervalsAutoPush({ daysAhead: 14 });
        expect(result).toEqual({ processed: 1, pushedWorkouts: 0, failedUsers: 1 });
        expect(mockSyncConnection.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                take: 10,
                orderBy: [{ lastSyncAt: { sort: 'asc', nulls: 'first' } }],
            })
        );
        errorSpy.mockRestore();
    });

    it('runs pull and push in a single pass with independent error isolation in runScheduledIntervalsSync', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        mockSyncConnection.findMany.mockResolvedValue([
            { userId: 'u_both', autoPullActivities: true, autoPushWorkouts: true },
        ] as never);
        // Pull fails (findUnique returns null), push succeeds (0 upcoming workouts)
        mockSyncConnection.findUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
                id: 'conn_both',
                userId: 'u_both',
                provider: 'INTERVALS_ICU',
                externalAthleteId: 'i123',
                encryptedApiKey: 'enc:key',
                autoPushWorkouts: true,
                autoPullActivities: true,
            } as never);
        mockWorkout.findMany.mockResolvedValue([] as never);
        mockSyncConnection.update.mockResolvedValue({} as never);

        const result = await runScheduledIntervalsSync({ daysBack: 14, daysAhead: 14 });
        expect(result.failedPulls).toBe(1);
        expect(result.failedPushes).toBe(0);
        expect(result.processed).toBe(1);
        expect(mockSyncConnection.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    provider: 'INTERVALS_ICU',
                    AND: expect.arrayContaining([
                        expect.objectContaining({
                            OR: [
                                { autoPullActivities: true },
                                { autoPushWorkouts: true },
                            ],
                        }),
                    ]),
                }),
            })
        );
        errorSpy.mockRestore();
    });

    it('reports alreadyPushed=false for a fresh single-workout push and alreadyPushed=true when updating an existing event', async () => {
        mockSyncConnection.findUnique.mockResolvedValue({
            id: 'conn_1',
            userId: 'u_1',
            provider: 'INTERVALS_ICU',
            externalAthleteId: 'i12345',
            encryptedApiKey: 'enc:key',
            autoPushWorkouts: true,
            autoPullActivities: true,
        } as never);
        mockWorkout.findFirst.mockResolvedValue({
            id: 'w_42',
            description: '8x400m Run/Walk',
            workoutType: 'INTERVALS',
            sport: 'RUN',
            scheduledDate: new Date('2026-12-19T00:00:00Z'),
            scheduledDateLocal: new Date('2026-12-19T00:00:00Z'),
            targetDuration: 2400,
            structuredSteps: null,
        } as never);

        // 1st push: GET events returns empty -> fresh push
        mockSafeFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => [],
            } as Response)
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ id: 'ev_42' }),
            } as Response);

        const fresh = await pushWorkoutToIntervals('u_1', 'w_42');
        expect(fresh).toEqual({
            externalEventId: 'ev_42',
            pushed: 1,
            updated: 0,
            alreadyPushed: false,
            failed: 0,
            total: 1,
            daysAhead: 1,
        });

        // 2nd push: GET events returns matching external_id -> alreadyPushed=true, updated=1
        mockSafeFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => [{ id: 'ev_42', external_id: 'runflow-w_42' }],
            } as Response)
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ id: 'ev_42' }),
            } as Response);

        const repeat = await pushWorkoutToIntervals('u_1', 'w_42');
        expect(repeat).toEqual({
            externalEventId: 'ev_42',
            pushed: 1,
            updated: 1,
            alreadyPushed: true,
            failed: 0,
            total: 1,
            daysAhead: 1,
        });
        for (const invalid of [null, {}, { id: 33, external_id: 'runflow-other' }]) {
            mockSafeFetch.mockResolvedValueOnce({ ok: true, json: async () => [] } as Response)
                .mockResolvedValueOnce({ ok: true, json: async () => invalid } as Response);
            await expect(pushWorkoutToIntervals('u_1', 'w_42')).rejects.toThrow('did not confirm');
        }
    });

    it('auto-provisions missing Intervals.icu Run pace zones and workout_order without overwriting configured zones', async () => {
        mockSafeFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    threshold_pace: null,
                    pace_units: 'NONE',
                    pace_zones: [],
                    ftp: null,
                    workout_order: 'POWER_HR_PACE',
                }),
            } as Response)
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                body: { cancel: async () => {} },
            } as unknown as Response);

        const patched = await ensureIntervalsRunPaceSettings('i12345', 'Basic test', {
            easy: { min: 320, max: 355 },
            marathon: 295,
            threshold: 270,
            interval: 245,
            repetition: 230,
        });
        expect(patched).toBe(true);
        expect(mockSafeFetch).toHaveBeenCalledTimes(2);
        const [putUrl, putInit] = mockSafeFetch.mock.calls[1];
        expect(putUrl).toBe('https://intervals.icu/api/v1/athlete/i12345/sport-settings/Run?recalcHrZones=false');
        expect(putInit?.method).toBe('PUT');
        const patchBody = JSON.parse(String(putInit?.body));
        expect(patchBody.threshold_pace).toBeCloseTo(1000 / 270, 3);
        expect(patchBody.pace_units).toBe('MINS_KM');
        expect(patchBody.pace_zones).toHaveLength(7);
        expect(patchBody.workout_order).toBeUndefined();

        // When Run pace settings are already configured, no PUT should be issued
        mockSafeFetch.mockReset();
        mockSafeFetch.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                threshold_pace: 3.8,
                pace_units: 'MINS_KM',
                pace_zones: [77.5, 87.7, 94.3, 100, 103.4, 111.5, 999],
                ftp: null,
                workout_order: 'PACE_HR_POWER',
            }),
        } as Response);

        const skipped = await ensureIntervalsRunPaceSettings('i12345', 'Basic test', null);
        expect(skipped).toBe(false);
        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    });
});
