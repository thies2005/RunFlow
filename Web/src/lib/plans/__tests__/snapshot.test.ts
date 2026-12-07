import { createSnapshot, restoreFromSnapshot } from '../snapshot';
import { prisma } from '@/lib/db';

jest.mock('@/lib/db', () => {
    const planSnapshotFindFirst = jest.fn();
    const tx = {
        $queryRaw: jest.fn(),
        adaptedWorkout: { updateMany: jest.fn() },
        activity: { findMany: jest.fn() },
        goal: { findMany: jest.fn() },
        intervalProgression: { findMany: jest.fn() },
        planSnapshot: { create: jest.fn(), count: jest.fn(), findFirst: planSnapshotFindFirst },
        workout: {
            findMany: jest.fn(),
            deleteMany: jest.fn(),
            create: jest.fn(),
        },
    };
    return {
        prisma: {
            workout: {
                findMany: jest.fn(),
                deleteMany: jest.fn(),
                create: jest.fn(),
            },
            planSnapshot: {
                create: jest.fn(),
                count: jest.fn(),
                findMany: jest.fn(),
                findUnique: jest.fn(),
                findFirst: planSnapshotFindFirst,
                deleteMany: jest.fn(),
            },
            $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(tx)),
            _tx: tx,
        },
    };
});

const mockPrisma = prisma as unknown as {
    workout: { findMany: jest.Mock; deleteMany: jest.Mock; create: jest.Mock };
    planSnapshot: {
        create: jest.Mock;
        count: jest.Mock;
        findMany: jest.Mock;
        findUnique: jest.Mock;
        findFirst: jest.Mock;
        deleteMany: jest.Mock;
    };
    $transaction: jest.Mock;
    _tx: {
        $queryRaw: jest.Mock;
        adaptedWorkout: { updateMany: jest.Mock };
        activity: { findMany: jest.Mock };
        goal: { findMany: jest.Mock };
        intervalProgression: { findMany: jest.Mock };
        planSnapshot: { create: jest.Mock; count: jest.Mock; findFirst: jest.Mock };
        workout: { findMany: jest.Mock; deleteMany: jest.Mock; create: jest.Mock };
    };
};

describe('Plan Snapshot Service', () => {
    const GOAL_ID = 'goal-123';
    const USER_ID = 'user-123';

    beforeEach(() => {
        jest.clearAllMocks();
        mockPrisma._tx.$queryRaw.mockResolvedValue([{ requireWorkoutRevisions: false }]);
        mockPrisma._tx.workout.findMany.mockResolvedValue([]);
        mockPrisma._tx.workout.create.mockImplementation(async ({ data }) => data);
        mockPrisma._tx.activity.findMany.mockResolvedValue([{ id: 'act-ride-123' }]);
        mockPrisma._tx.goal.findMany.mockResolvedValue([]);
        mockPrisma._tx.intervalProgression.findMany.mockResolvedValue([]);
    });

    describe('createSnapshot', () => {
        it('includes all Workout fields in select and stores serialized snapshot', async () => {
            const mockWorkouts = [
                {
                    id: 'w-1',
                    scheduledDate: new Date('2026-06-01T08:00:00Z'),
                    workoutType: 'RIDE',
                    description: 'Sweet spot intervals',
                    displayDesc: '4x10min SS',
                    phase: 'BUILD',
                    order: 1,
                    notes: 'Cadence 90rpm',
                    targetDistance: 40000,
                    targetDuration: 3600,
                    targetPace: null,
                    targetPaceMinSecondsPerKm: null,
                    targetPaceMaxSecondsPerKm: null,
                    targetPaceZoneLabel: null,
                    targetHrZone: 4,
                    targetHrMinBpm: 155,
                    targetHrMaxBpm: 168,
                    targetHrZoneLabel: 'Threshold',
                    targetPowerWatts: 240,
                    targetPowerMinWatts: 230,
                    targetPowerMaxWatts: 250,
                    targetPowerZone: 4,
                    targetFtpPercent: 90,
                    targetCadenceRpm: 90,
                    targetRpe: 7,
                    intensityZone: 'Z4',
                    adaptationType: 'REDUCE',
                    plannedTss: 65,
                    sport: 'RIDE',
                    isCompleted: true,
                    completedAt: new Date('2026-06-01T09:15:00Z'),
                    linkedActivityId: 'act-99',
                    customName: 'Morning Ride',
                    color: '#3b82f6',
                    structuredSteps: { steps: [] },
                    groupId: 'grp-1',
                    subGoalId: 'sub-1',
                    intervalProgressionId: 'prog-1',
                },
            ];

            mockPrisma.workout.findMany.mockResolvedValue(mockWorkouts);
            mockPrisma.planSnapshot.create.mockImplementation(({ data }) =>
                Promise.resolve({ id: 'snap-1', ...data, createdAt: new Date() }),
            );
            mockPrisma.planSnapshot.count.mockResolvedValue(5);

            const result = await createSnapshot(GOAL_ID, 'Test snapshot', 'manual');

            expect(mockPrisma.workout.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { goalId: GOAL_ID },
                    select: expect.objectContaining({
                        id: true,
                        adaptationType: true,
                        isCompleted: true,
                        completedAt: true,
                        linkedActivityId: true,
                        targetPowerMinWatts: true,
                        targetPowerMaxWatts: true,
                        sport: true,
                        customName: true,
                        color: true,
                    }),
                }),
            );

            expect(mockPrisma.planSnapshot.create).toHaveBeenCalledWith({
                data: {
                    goalId: GOAL_ID,
                    snapshot: mockWorkouts.map(workout => ({
                        ...workout,
                        scheduledDate: workout.scheduledDate.toISOString(),
                        completedAt: workout.completedAt.toISOString(),
                    })),
                    description: 'Test snapshot',
                    operation: 'manual',
                },
            });

            expect(result.id).toBe('snap-1');
        });

        it('only prunes whole-plan undo snapshots over 50', async () => {
            mockPrisma.workout.findMany.mockResolvedValue([]);
            mockPrisma.planSnapshot.create.mockResolvedValue({ id: 'snap-51' });
            mockPrisma.planSnapshot.count.mockResolvedValue(52);
            mockPrisma.planSnapshot.findMany.mockResolvedValue([{ id: 'snap-1' }, { id: 'snap-2' }]);
            mockPrisma.planSnapshot.deleteMany.mockResolvedValue({ count: 2 });

            await createSnapshot(GOAL_ID, 'Pruning test');

            expect(mockPrisma.planSnapshot.count).toHaveBeenCalledWith({
                where: {
                    goalId: GOAL_ID,
                    scope: 'plan',
                    OR: [{ operation: null }, { operation: { not: 'coaching_summary' } }],
                },
            });

            expect(mockPrisma.planSnapshot.findMany).toHaveBeenCalledWith({
                where: {
                    goalId: GOAL_ID,
                    scope: 'plan',
                    OR: [{ operation: null }, { operation: { not: 'coaching_summary' } }],
                },
                orderBy: { createdAt: 'asc' },
                take: 2,
                select: { id: true },
            });

            expect(mockPrisma.planSnapshot.deleteMany).toHaveBeenCalledWith({
                where: { id: { in: ['snap-1', 'snap-2'] } },
            });
        });
    });

    describe('restoreFromSnapshot', () => {
        it('aborts restoration if the requested backup cannot be stored', async () => {
            mockPrisma.planSnapshot.findFirst.mockResolvedValue({ id: 'target', snapshot: [] });
            mockPrisma._tx.planSnapshot.create.mockRejectedValueOnce(new Error('Backup write failed'));

            await expect(restoreFromSnapshot(GOAL_ID, USER_ID, 'target', true)).rejects.toThrow('Backup write failed');

            expect(mockPrisma._tx.planSnapshot.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ operation: 'pre_restore_backup' }),
            });
            expect(mockPrisma._tx.workout.deleteMany).not.toHaveBeenCalled();
        });

        it('queries the latest whole-plan undo snapshot when snapshotId is omitted', async () => {
            mockPrisma.planSnapshot.findFirst.mockResolvedValue({
                id: 'snap-latest',
                snapshot: [],
            });

            await restoreFromSnapshot(GOAL_ID, USER_ID);

            expect(mockPrisma.planSnapshot.findFirst).toHaveBeenCalledWith({
                where: {
                    goalId: GOAL_ID,
                    goal: { userId: USER_ID, deletedAt: null },
                    scope: 'plan',
                    OR: [{ operation: null }, { operation: { not: 'coaching_summary' } }],
                },
                orderBy: { createdAt: 'desc' },
            });
        });

        it('scopes query by goalId when snapshotId is provided to prevent cross-goal IDOR', async () => {
            mockPrisma.planSnapshot.findFirst.mockResolvedValue({
                id: 'snap-specific',
                snapshot: [],
            });

            await restoreFromSnapshot(GOAL_ID, USER_ID, 'snap-specific');

            expect(mockPrisma.planSnapshot.findFirst).toHaveBeenCalledWith({
                where: {
                    goalId: GOAL_ID,
                    goal: { userId: USER_ID, deletedAt: null },
                    id: 'snap-specific',
                    scope: 'plan',
                    OR: [{ operation: null }, { operation: { not: 'coaching_summary' } }],
                },
                orderBy: { createdAt: 'desc' },
            });
        });

        it('throws WorkoutRevisionRequiredError when goal is enrolled under lock', async () => {
            mockPrisma._tx.$queryRaw.mockResolvedValue([{ requireWorkoutRevisions: true }]);

            await expect(restoreFromSnapshot(GOAL_ID, USER_ID)).rejects.toThrow(
                'This plan requires revision-checked workout edits',
            );
            expect(mockPrisma._tx.workout.deleteMany).not.toHaveBeenCalled();
        });

        it('throws when snapshot belongs to another goal or is not found', async () => {
            mockPrisma.planSnapshot.findFirst.mockResolvedValue(null);

            await expect(restoreFromSnapshot(GOAL_ID, USER_ID, 'foreign-snapshot')).rejects.toThrow('No snapshot found');

            expect(mockPrisma.planSnapshot.findFirst).toHaveBeenCalledWith({
                where: {
                    goalId: GOAL_ID,
                    goal: { userId: USER_ID, deletedAt: null },
                    id: 'foreign-snapshot',
                    scope: 'plan',
                    OR: [{ operation: null }, { operation: { not: 'coaching_summary' } }],
                },
                orderBy: { createdAt: 'desc' },
            });
        });

        it('returns false and does NOT wipe workouts when snapshot data is not an array', async () => {
            mockPrisma.planSnapshot.findFirst.mockResolvedValue({
                id: 'snap-corrupt',
                snapshot: 'corrupt non-array data' as any,
            });

            const result = await restoreFromSnapshot(GOAL_ID, USER_ID, 'snap-corrupt');

            expect(result).toBe(false);
            expect(mockPrisma._tx.workout.deleteMany).not.toHaveBeenCalled();
            expect(mockPrisma._tx.workout.create).not.toHaveBeenCalled();
        });

        it('survives round-trip restoring isCompleted, linkedActivityId, targetPowerMinWatts, and sport', async () => {
            const serializedWorkouts = [
                {
                    id: 'w-recovered-1',
                    scheduledDate: '2026-06-01T08:00:00.000Z',
                    workoutType: 'RIDE',
                    description: 'Threshold intervals',
                    displayDesc: '4x10min',
                    phase: 'BUILD',
                    order: 0,
                    targetPowerWatts: 250,
                    targetPowerMinWatts: 240,
                    targetPowerMaxWatts: 260,
                    sport: 'RIDE',
                    isCompleted: true,
                    completedAt: '2026-06-01T09:30:00.000Z',
                    linkedActivityId: 'act-ride-123',
                    customName: 'Tuesday Power',
                    color: '#10b981',
                },
            ];

            mockPrisma.planSnapshot.findFirst.mockResolvedValue({
                id: 'snap-target',
                snapshot: serializedWorkouts,
            });

            const result = await restoreFromSnapshot(GOAL_ID, USER_ID, 'snap-target');

            expect(result).toEqual(expect.objectContaining({ id: 'snap-target' }));
            expect(mockPrisma.planSnapshot.findFirst).toHaveBeenCalledWith({
                where: {
                    goalId: GOAL_ID,
                    goal: { userId: USER_ID, deletedAt: null },
                    id: 'snap-target',
                    scope: 'plan',
                    OR: [{ operation: null }, { operation: { not: 'coaching_summary' } }],
                },
                orderBy: { createdAt: 'desc' },
            });
            expect(mockPrisma._tx.workout.deleteMany).toHaveBeenCalledWith({
                where: { goalId: GOAL_ID },
            });

            expect(mockPrisma._tx.workout.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    id: 'w-recovered-1',
                    goalId: GOAL_ID,
                    workoutType: 'RIDE',
                    sport: 'RIDE',
                    isCompleted: true,
                    completedAt: new Date('2026-06-01T09:30:00.000Z'),
                    linkedActivityId: 'act-ride-123',
                    targetPowerMinWatts: 240,
                    targetPowerMaxWatts: 260,
                    customName: 'Tuesday Power',
                    color: '#10b981',
                }),
            });
        });

        it('omits links from the snapshot that no longer belong to the owner or plan', async () => {
            mockPrisma.planSnapshot.findFirst.mockResolvedValue({
                id: 'snap-stale-links',
                snapshot: [{
                    id: 'w-restore', scheduledDate: '2026-12-05', workoutType: 'EASY',
                    linkedActivityId: 'foreign-activity', subGoalId: 'foreign-goal', intervalProgressionId: 'foreign-progression',
                }],
            });
            mockPrisma._tx.activity.findMany.mockResolvedValueOnce([]);

            await restoreFromSnapshot(GOAL_ID, USER_ID, 'snap-stale-links');

            expect(mockPrisma._tx.activity.findMany).toHaveBeenCalledWith({
                where: { userId: USER_ID, id: { in: ['foreign-activity'] } }, select: { id: true },
            });
            expect(mockPrisma._tx.goal.findMany).toHaveBeenCalledWith({
                where: { userId: USER_ID, parentGoalId: GOAL_ID, deletedAt: null, id: { in: ['foreign-goal'] } },
                select: { id: true },
            });
            expect(mockPrisma._tx.intervalProgression.findMany).toHaveBeenCalledWith({
                where: { goalId: GOAL_ID, id: { in: ['foreign-progression'] } }, select: { id: true },
            });
            expect(mockPrisma._tx.workout.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ linkedActivityId: undefined, subGoalId: undefined, intervalProgressionId: undefined }),
            });
        });

        it('restores persisted adaptation and clears history for edits absent from the snapshot', async () => {
            mockPrisma.planSnapshot.findFirst.mockResolvedValue({
                id: 'snap-adaptation',
                snapshot: [
                    { id: 'restored', scheduledDate: '2026-12-05', workoutType: 'EASY', adaptationType: 'RESCHEDULE' },
                    { id: 'older', scheduledDate: '2026-12-05', workoutType: 'EASY' },
                ],
            });
            mockPrisma._tx.workout.findMany.mockResolvedValue([{ id: 'older' }, { id: 'removed' }]);

            await restoreFromSnapshot(GOAL_ID, USER_ID, 'snap-adaptation');

            expect(mockPrisma._tx.workout.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ id: 'restored', adaptationType: 'RESCHEDULE' }),
            });
            expect(mockPrisma._tx.workout.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ id: 'older', adaptationType: null }),
            });
            expect(mockPrisma._tx.adaptedWorkout.updateMany).toHaveBeenCalledWith({
                where: { userId: USER_ID, originalWorkoutId: { in: ['older', 'removed'] } },
                data: { isAccepted: false },
            });
            expect(mockPrisma._tx.adaptedWorkout.updateMany).toHaveBeenCalledWith({
                where: { userId: USER_ID, originalWorkoutId: 'restored' },
                data: expect.objectContaining({ isAccepted: true, adaptationType: 'RESCHEDULE' }),
            });
        });
    });
});
