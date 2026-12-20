/** @jest-environment node */

import { POST as completeWorkout } from '../complete/route';
import { PATCH as patchWorkout } from '../route';
import { PATCH as patchPlannedWorkout } from '@/app/api/plan-advanced/[goalId]/workouts/[workoutId]/route';
import { prisma } from '@/lib/db';
import { adaptPlanFromRecentActivities } from '@/lib/plans/adapt';

jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { id: 'owner' } }) }));
jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: jest.fn().mockResolvedValue({ id: 'owner' }) }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn().mockResolvedValue({ allowed: true }),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { general: {}, settings: {} },
}));
jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(async (run) => run(prisma)),
        $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: false }]),
        goal: { findFirst: jest.fn() },
        workout: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    },
}));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));
jest.mock('@/lib/plans/snapshot', () => ({ createSnapshot: jest.fn() }));
jest.mock('@/lib/plans/adapt', () => ({ adaptPlanFromRecentActivities: jest.fn() }));

const goal = { id: 'goal-1', userId: 'owner' };
const workout = {
    id: 'w-1', revision: 3, goalId: goal.id, goal, workoutType: 'EASY',
    isCompleted: false, completedAt: null, targetDistance: 5000, targetPace: 300, targetDuration: 1500,
};
const params = Promise.resolve({ id: workout.id, goalId: goal.id, workoutId: workout.id });

beforeEach(() => {
    jest.clearAllMocks();
    (prisma.goal.findFirst as jest.Mock).mockResolvedValue(goal);
    (prisma.workout.findFirst as jest.Mock).mockResolvedValue(workout);
    (prisma.workout.findUnique as jest.Mock).mockResolvedValue(workout);
    (prisma.workout.update as jest.Mock).mockImplementation(async ({ data }) => ({ ...workout, ...data }));
});

it.each([
    { name: 'completion POST', method: 'POST', handler: completeWorkout },
    { name: 'workout PATCH', method: 'PATCH', handler: patchWorkout },
    { name: 'plan workout PATCH', method: 'PATCH', handler: patchPlannedWorkout },
])('$name saves completion without recalculating the plan', async ({ method, handler }) => {
    const response = await handler(new Request('http://localhost/api/workouts/w-1', {
        method, body: JSON.stringify({ isCompleted: true }),
    }), { params });

    expect(response.status).toBe(200);
    expect(prisma.workout.update).toHaveBeenCalledTimes(1);
    expect(prisma.workout.update).toHaveBeenCalledWith({
        where: handler === patchPlannedWorkout ? { id: workout.id, goalId: goal.id, revision: 3 } : { id: workout.id },
        data: expect.objectContaining({ isCompleted: true, completedAt: expect.any(Date) }),
    });
    expect(adaptPlanFromRecentActivities).not.toHaveBeenCalled();
});
