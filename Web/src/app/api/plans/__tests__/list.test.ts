/** @jest-environment node */

import { NextRequest } from 'next/server';
import { GET } from '../route';
import { prisma } from '@/lib/db';

jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue(null) }));
jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: jest.fn().mockResolvedValue({ id: 'owner' }) }));
jest.mock('@/lib/services/plan-creation', () => ({}));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn().mockResolvedValue({ allowed: true }),
    getClientIdentifier: jest.fn(),
    RATE_LIMITS: { general: {} },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/db', () => ({ prisma: { goal: { findMany: jest.fn() }, $transaction: jest.fn() } }));

const findGoals = prisma.goal.findMany as jest.Mock;
const transaction = prisma.$transaction as jest.Mock;
const request = () => new NextRequest('http://localhost/api/plans');

describe('GET /api/plans legacy completeness', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        transaction.mockImplementation(callback => callback(prisma));
    });

    it.each([399, 400, 401, 500])('returns all %i workouts including equal-date ties', async count => {
        const workouts = Array.from({ length: count }, (_, index) => ({
            id: String(index).padStart(3, '0'),
            scheduledDate: '2026-12-05T00:00:00.000Z',
            workoutType: 'EASY',
            adaptationType: index === count - 1 ? 'RESCHEDULE' : null,
        }));
        findGoals.mockImplementation(async ({ include }) => [{
            id: 'goal-1',
            workouts: workouts.slice(0, include.workouts.take ?? workouts.length),
            _count: { workouts: count, snapshots: 1 },
        }]);

        const response = await GET(request());
        expect(response.status).toBe(200);
        const { goals: [goal] } = await response.json();
        expect(goal.workouts.map((workout: { id: string }) => workout.id)).toEqual(workouts.map(workout => workout.id));
        expect(goal.workouts.at(-1).adaptationType).toBe('RESCHEDULE');
        expect(goal.workoutCoverage).toEqual({ complete: true, returned: count, total: count });
        expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
        expect(findGoals).toHaveBeenCalledWith(expect.objectContaining({
            where: { userId: 'owner', deletedAt: null },
            include: expect.objectContaining({ workouts: { orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }] } }),
        }));
    });

    it('fails the whole response if the read is interrupted', async () => {
        findGoals.mockRejectedValueOnce(new Error('Read interrupted'));
        const response = await GET(request());
        expect(response.status).toBe(500);
        expect(await response.json()).not.toHaveProperty('goals');
    });
});
