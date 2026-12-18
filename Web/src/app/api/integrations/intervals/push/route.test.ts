/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { pushUpcomingWorkoutsToIntervals, pushWorkoutToIntervals } from '@/lib/integrations/intervals';
import { POST } from './route';

jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: async () => ({ allowed: true }), getClientIdentifier: () => 'client', RATE_LIMITS: {},
}));
jest.mock('@/lib/integrations/intervals', () => ({
    pushUpcomingWorkoutsToIntervals: jest.fn(async () => ({})),
    pushWorkoutToIntervals: jest.fn(async () => ({})),
}));

function push(body: object, authMethod = 'jwt') {
    (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'runner', authMethod });
    return POST(new NextRequest('http://localhost/api/integrations/intervals/push', {
        method: 'POST', body: JSON.stringify(body),
    }));
}

it('rejects missing and incompatible mobile revisions before any export', async () => {
    for (const body of [
        { mode: 'upcoming' }, { workoutId: 'w' },
        { mode: 'upcoming', goalId: 'g', expectedPlanRevision: 1, expectedWorkoutRevision: 1 },
        { mode: 'upcoming', expectedPlanRevision: 1 },
        { workoutId: 'w', expectedWorkoutRevision: 1, goalId: 'g', expectedPlanRevision: 1 },
        { workoutId: 'w', expectedWorkoutRevision: -1 },
    ]) expect((await push(body)).status).toBe(400);
    expect(pushUpcomingWorkoutsToIntervals).not.toHaveBeenCalled();
    expect(pushWorkoutToIntervals).not.toHaveBeenCalled();
});

it('passes valid revisions through and retains browser session requests', async () => {
    expect((await push({ mode: 'upcoming', goalId: 'g', expectedPlanRevision: 0 })).status).toBe(200);
    expect(pushUpcomingWorkoutsToIntervals).toHaveBeenCalledWith('runner', 14, { goalId: 'g', expectedPlanRevision: 0 });
    expect((await push({ workoutId: 'w', expectedWorkoutRevision: 2 })).status).toBe(200);
    expect(pushWorkoutToIntervals).toHaveBeenCalledWith('runner', 'w', 2);
    expect((await push({ workoutId: 'w' }, 'session')).status).toBe(200);
    expect((await push({ mode: 'upcoming' }, 'session')).status).toBe(200);
});
