import { recalculateWorkoutPaces } from '../recalculate-paces';
import { prisma } from '@/lib/db';
import { deriveMissingField, checkFieldConsistency } from '../validate-workout';

jest.mock('@/lib/db', () => ({
    prisma: {
        workout: {
            findMany: jest.fn(),
            updateMany: jest.fn(),
        },
        goal: {
            update: jest.fn(),
        },
        $executeRaw: jest.fn(),
        $queryRaw: jest.fn(),
    },
}));

const mockPrisma = prisma as unknown as {
    workout: { findMany: jest.Mock; updateMany: jest.Mock };
    goal: { update: jest.Mock };
    $executeRaw: jest.Mock;
    $queryRaw: jest.Mock;
};

describe('recalculateWorkoutPaces & Swim Duration Math', () => {
    const GOAL_ID = 'goal-swim-1';

    beforeEach(() => {
        jest.clearAllMocks();
        mockPrisma.workout.findMany.mockResolvedValue([]);
        mockPrisma.workout.updateMany.mockResolvedValue({ count: 1 });
        mockPrisma.goal.update.mockResolvedValue({});
        mockPrisma.$executeRaw.mockResolvedValue(1);
        mockPrisma.$queryRaw.mockResolvedValue([{ requireWorkoutRevisions: false }]);
    });

    it('locks the Goal row before it is written and before any workout is touched', async () => {
        const tx = {
            workout: {
                findMany: jest.fn().mockResolvedValue([{ id: 'future-run', targetHrZone: null }]),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            goal: { update: jest.fn().mockResolvedValue({}) },
            $executeRaw: jest.fn().mockResolvedValue(1),
            $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: false }]),
        };

        await recalculateWorkoutPaces(GOAL_ID, 45, undefined, tx as unknown as typeof prisma);

        // Tagged-template call: (strings, goalId, Prisma.empty, Prisma.empty)
        const [strings, goalId] = tx.$queryRaw.mock.calls[0];
        expect(strings.join('?')).toContain('FROM "Goal"');
        expect(strings.join('?')).toContain('FOR NO KEY UPDATE');
        expect(goalId).toBe(GOAL_ID);

        const lock = tx.$queryRaw.mock.invocationCallOrder[0];
        const goal = tx.goal.update.mock.invocationCallOrder[0];
        const firstWorkout = tx.workout.updateMany.mock.invocationCallOrder[0];
        expect(lock).toBeLessThan(goal);
        expect(goal).toBeLessThan(firstWorkout);
        expect(tx.workout.updateMany).toHaveBeenCalled();
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('refuses enrolled strict plans with WorkoutRevisionRequiredError under the Goal lock', async () => {
        const tx = {
            workout: {
                findMany: jest.fn(),
                updateMany: jest.fn(),
            },
            goal: { update: jest.fn() },
            $executeRaw: jest.fn(),
            $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: true }]),
        };

        await expect(
            recalculateWorkoutPaces(GOAL_ID, 45, undefined, tx as unknown as typeof prisma),
        ).rejects.toThrow('This plan requires revision-checked workout edits');
        expect(tx.goal.update).not.toHaveBeenCalled();
        expect(tx.workout.updateMany).not.toHaveBeenCalled();
    });

    it('retargets engine and legacy runs while completely skipping custom structured RUN workouts', async () => {
        const steps = [{ kind: 'repeat', times: 3, steps: [{
            kind: 'work', duration: { type: 'distance', meters: 800 },
            target: { type: 'pace', unit: 'sec_per_km', min: 400, max: 400 },
        }] }];
        mockPrisma.workout.findMany
            .mockResolvedValueOnce([
                { id: 'run-engine', targetHrZone: 2, structuredSteps: { version: 2, source: 'engine', steps } },
                { id: 'run-mcp', targetHrZone: 2, structuredSteps: { version: 2, source: 'mcp', steps } },
                { id: 'run-editor', targetHrZone: 2, structuredSteps: { version: 2, source: 'editor', steps } },
                { id: 'run-builder', targetHrZone: 2, structuredSteps: { version: 2, source: 'builder', steps } },
                { id: 'run-null', targetHrZone: null, structuredSteps: null },
                { id: 'run-legacy-no-source', targetHrZone: null, structuredSteps: { version: 2, steps } },
            ])
            .mockResolvedValue([]);

        const result = await recalculateWorkoutPaces(GOAL_ID, 52, { hrMax: 190, hrRest: 52 }, prisma);

        expect(result).toEqual({ updatedCount: 3, skippedCount: 3, warnings: [] });
        const updatedCalls = mockPrisma.workout.updateMany.mock.calls.map(([args]) => args);
        expect(updatedCalls.map(c => c.where.id)).toEqual(['run-engine', 'run-null', 'run-legacy-no-source']);
        const [engineCall, nullCall, legacyCall] = updatedCalls;
        expect(engineCall.where.sport).toBe('RUN');
        expect(engineCall.data.structuredSteps.steps[0].steps[0].target.min).toBe(engineCall.data.targetPace);
        expect(nullCall.data.structuredSteps).toBeUndefined();
        expect(legacyCall.data.structuredSteps).toBeUndefined();

        // Secondary HR-zone pass must exclude both updated runs and skipped custom runs
        const hrPassCall = mockPrisma.workout.findMany.mock.calls.find(([q]) => q.where.targetHrZone)?.[0];
        expect(hrPassCall.where.id.notIn).toEqual(expect.arrayContaining([
            'run-engine', 'run-mcp', 'run-editor', 'run-builder', 'run-null', 'run-legacy-no-source',
        ]));

        // Raw SQL targetDuration update must be restricted to only the updated RUN IDs
        expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
        const [sqlParts, , , joinedIds] = mockPrisma.$executeRaw.mock.calls[0];
        expect(sqlParts.join(' ')).toContain('"id" IN (');
        expect(joinedIds.values).toEqual(['run-engine', 'run-null', 'run-legacy-no-source']);
    });

    it('skips raw SQL targetDuration update when all future RUN workouts are custom', async () => {
        const steps = [{ kind: 'steady', duration: { type: 'time', seconds: 1800 } }];
        mockPrisma.workout.findMany
            .mockResolvedValueOnce([
                { id: 'custom-mcp', targetHrZone: 2, structuredSteps: { version: 2, source: 'mcp', steps } },
                { id: 'custom-template', targetHrZone: null, structuredSteps: { version: 2, source: 'template', steps } },
            ])
            .mockResolvedValue([]);

        const result = await recalculateWorkoutPaces(GOAL_ID, 50, undefined, prisma);

        expect(result).toEqual({ updatedCount: 0, skippedCount: 2, warnings: [] });
        expect(mockPrisma.workout.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('limits recalculated durations to updated running workouts', async () => {
        mockPrisma.workout.findMany.mockResolvedValueOnce([{ id: 'run-1', targetHrZone: null, structuredSteps: null }]);

        await recalculateWorkoutPaces(GOAL_ID, 45, undefined, prisma);

        expect(mockPrisma.$executeRaw).toHaveBeenCalled();
        const callArgs = mockPrisma.$executeRaw.mock.calls[0];
        // Prisma $executeRaw tagged template literal has strings array in first arg
        const sqlParts = callArgs[0];
        const rawSql = Array.isArray(sqlParts) ? sqlParts.join(' ') : String(sqlParts);

        expect(rawSql).toContain(`"sport" = 'RUN'`);
        expect(rawSql).not.toContain('SWIM');
        expect(rawSql).toContain('("targetDistance" / 1000.0) * "targetPace"');
        expect(callArgs[3].values).toEqual(['run-1']);
    });

    it('scopes every write to incomplete workouts at or after the cutoff on the transaction client', async () => {
        const cutoff = new Date('2026-12-05T00:00:00Z');
        const pending = { goalId: GOAL_ID, isCompleted: false, scheduledDate: { gte: cutoff } };
        const tx = {
            workout: {
                findMany: jest.fn(),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            goal: { update: jest.fn() },
            $executeRaw: jest.fn(),
            $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: false }]),
        };
        tx.workout.findMany.mockImplementation(async ({ where }) => where.workoutType === 'EASY'
            ? [{ id: 'future-run', targetHrZone: 2 }]
            : where.targetHrZone ? [{ id: 'future-swim', targetHrZone: 2 }] : []
        );

        await recalculateWorkoutPaces(GOAL_ID, 45, { hrMax: 190, hrRest: 52 }, tx as unknown as typeof prisma, cutoff);

        for (const [query] of tx.workout.findMany.mock.calls) {
            expect(query.where).toMatchObject(pending);
        }
        expect(tx.workout.updateMany).toHaveBeenCalledTimes(2);
        for (const [query] of tx.workout.updateMany.mock.calls) {
            expect(query.where).toMatchObject(pending);
        }
        expect(tx.$executeRaw.mock.calls[0].slice(1, 3)).toEqual([GOAL_ID, cutoff]);
        expect(tx.$executeRaw.mock.calls[0][3].values).toEqual(['future-run']);
        expect(tx.$executeRaw.mock.calls[0][0].join(' ')).toContain('"scheduledDate" >=');
        expect(tx.goal.update).toHaveBeenCalledWith({ where: { id: GOAL_ID }, data: { currentVdot: 45 } });
        expect(mockPrisma.workout.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    });

    describe('deriveMissingField swim vs non-swim duration math', () => {
        it('calculates correct duration for SWIM (distance / 100 * pace)', () => {
            // 1500m swim at 120s / 100m (2:00/100m) should be 1800s (30 min), NOT 180s (3 min)
            const swimResult = deriveMissingField({
                targetDistance: 1500,
                targetPace: 120,
                workoutType: 'SWIM',
            });
            expect(swimResult.targetDuration).toBe(1800);

            const swimDrillResult = deriveMissingField({
                targetDistance: 800,
                targetPace: 135,
                workoutType: 'SWIM_DRILL',
            });
            expect(swimDrillResult.targetDuration).toBe(Math.round((800 / 100) * 135));

            const owsResult = deriveMissingField({
                targetDistance: 2000,
                targetPace: 110,
                workoutType: 'OPEN_WATER_SWIM',
            });
            expect(owsResult.targetDuration).toBe(Math.round((2000 / 100) * 110));
        });

        it('calculates correct duration for RUN (distance / 1000 * pace)', () => {
            // 10000m (10k) run at 300s/km (5:00/km) should be 3000s (50 min)
            const runResult = deriveMissingField({
                targetDistance: 10000,
                targetPace: 300,
                workoutType: 'EASY',
            });
            expect(runResult.targetDuration).toBe(3000);
        });

        it('checks field consistency correctly for SWIM without false warnings', () => {
            // 1500m at 120s/100m with 1800s duration is consistent
            const warnings = checkFieldConsistency({
                targetDistance: 1500,
                targetPace: 120,
                targetDuration: 1800,
                workoutType: 'SWIM',
            });
            expect(warnings).toHaveLength(0);

            // Contradictory duration (e.g. 180s instead of 1800s) should trigger a warning
            const badWarnings = checkFieldConsistency({
                targetDistance: 1500,
                targetPace: 120,
                targetDuration: 180,
                workoutType: 'SWIM',
            });
            expect(badWarnings).toHaveLength(1);
            expect(badWarnings[0].field).toBe('targetDuration');
            expect(badWarnings[0].impliedValue).toBe(1800);
        });
    });
});
