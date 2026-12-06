/**
 * Strict-plan gate and lock order of regenerateGoalPlan.
 *
 * Regeneration replaces a plan without revision checks, so an enrolled plan
 * (Goal.requireWorkoutRevisions) is refused under the Goal row lock before any
 * workout is read, deleted or re-created. The Goal row is locked first (the
 * revisioned-move lock order) on every path.
 */

jest.mock('@/lib/db', () => ({
    prisma: {
        goal: { update: jest.fn() },
        workout: { findFirst: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
        $queryRaw: jest.fn(),
        $transaction: jest.fn(),
    },
}));

import { prisma } from '@/lib/db';
import { regenerateGoalPlan } from '../plan-creation';
import { WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';

const planConfig = {
    vdot: 40,
    raceType: 'FIVE_K' as const,
    raceDate: new Date('2027-01-31T00:00:00.000Z'),
    startDate: new Date('2027-01-03T00:00:00.000Z'),
    sport: 'RUN' as const,
    runsPerWeek: 3,
    weeklyMileageGoal: 30_000,
    buildWeeks: 1,
    peakWeeks: 1,
    taperWeeks: 1,
    weeksTotal: 4,
    ftpWatts: 220,
    swimCssSecPer100m: 115,
};

beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(callback => callback(prisma));
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: false }]);
    (prisma.workout.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.workout.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
    (prisma.workout.createMany as jest.Mock).mockResolvedValue({ count: 0 });
});

function expectPlanUntouched() {
    expect(prisma.workout.findFirst).not.toHaveBeenCalled();
    expect(prisma.workout.deleteMany).not.toHaveBeenCalled();
    expect(prisma.goal.update).not.toHaveBeenCalled();
    expect(prisma.workout.createMany).not.toHaveBeenCalled();
}

describe('regenerateGoalPlan strict-plan gate', () => {
    it('refuses an enrolled plan under the Goal lock before touching the plan', async () => {
        (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: true }]);

        await expect(regenerateGoalPlan({ goalId: 'goal-1', planConfig })).rejects.toBeInstanceOf(WorkoutRevisionRequiredError);

        expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
        expectPlanUntouched();
    });

    it('still regenerates a plan that has no Goal row to lock', async () => {
        (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);

        const result = await regenerateGoalPlan({ goalId: 'missing', planConfig });

        expect(result.insertedCount).toBe(result.generatedCount);
        expect(prisma.workout.deleteMany).toHaveBeenCalledWith({ where: { goalId: 'missing', isCompleted: false } });
    });
});

describe('regenerateGoalPlan lock order', () => {
    it('locks the Goal row before it reads, deletes and re-creates workouts', async () => {
        const result = await regenerateGoalPlan({ goalId: 'goal-1', planConfig });

        expect(result.generatedCount).toBeGreaterThan(0);
        expect(result.insertedCount).toBe(result.generatedCount);

        // Tagged-template call: (strings, goalId, Prisma.empty, Prisma.sql`AND "deletedAt" IS NULL`)
        const [strings, goalId] = (prisma.$queryRaw as jest.Mock).mock.calls[0];
        expect(strings.join('?')).toContain('FROM "Goal"');
        expect(strings.join('?')).toContain('FOR NO KEY UPDATE');
        expect(goalId).toBe('goal-1');

        const lock = (prisma.$queryRaw as jest.Mock).mock.invocationCallOrder[0];
        const read = (prisma.workout.findFirst as jest.Mock).mock.invocationCallOrder[0];
        const remove = (prisma.workout.deleteMany as jest.Mock).mock.invocationCallOrder[0];
        const goal = (prisma.goal.update as jest.Mock).mock.invocationCallOrder[0];
        const insert = (prisma.workout.createMany as jest.Mock).mock.invocationCallOrder[0];
        expect(lock).toBeLessThan(read);
        expect(read).toBeLessThan(remove);
        expect(remove).toBeLessThan(goal);
        expect(goal).toBeLessThan(insert);
        expect(prisma.workout.deleteMany).toHaveBeenCalledWith({ where: { goalId: 'goal-1', isCompleted: false } });
    });

    it('joins a caller transaction instead of opening its own', async () => {
        const tx = {
            goal: { update: jest.fn() },
            workout: { findFirst: jest.fn().mockResolvedValue(null), deleteMany: jest.fn().mockResolvedValue({ count: 0 }), createMany: jest.fn().mockResolvedValue({ count: 0 }) },
            $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: false }]),
        };

        await regenerateGoalPlan({ goalId: 'goal-1', planConfig, db: tx as never });

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
        expect(tx.workout.deleteMany).toHaveBeenCalledTimes(1);
        expect(tx.workout.createMany).toHaveBeenCalledTimes(1);
    });

    it('refuses an enrolled plan inside a caller transaction too', async () => {
        const tx = {
            goal: { update: jest.fn() },
            workout: { findFirst: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
            $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: true }]),
        };

        await expect(regenerateGoalPlan({ goalId: 'goal-1', planConfig, db: tx as never }))
            .rejects.toBeInstanceOf(WorkoutRevisionRequiredError);
        expect(tx.workout.deleteMany).not.toHaveBeenCalled();
        expect(tx.workout.createMany).not.toHaveBeenCalled();
    });
});
