import { autoPairActivitiesToWorkouts, isConfidentWorkoutMatch } from '../autoPair';
import { prisma } from '@/lib/db';

jest.mock('@/lib/db', () => ({
    prisma: {
        user: { findUnique: jest.fn(async () => ({ trainingTimezone: 'UTC' })) },
        workout: { findMany: jest.fn(), updateMany: jest.fn() },
    },
}));

it('does not complete a workout moved or archived after candidate selection', async () => {
    const startDate = new Date('2026-12-10T07:30:00Z');
    jest.mocked(prisma.workout.findMany).mockResolvedValueOnce([]).mockResolvedValueOnce([{
        id: 'w', revision: 7, scheduledDate: startDate, workoutType: 'EASY', sport: 'RUN',
    }] as never);
    jest.mocked(prisma.workout.updateMany).mockResolvedValueOnce({ count: 0 });
    const result = await autoPairActivitiesToWorkouts('u', [
        { id: 'a', type: 'RUN', startDate, movingTime: 3000, distance: 10000 },
    ]);
    expect(prisma.workout.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'w', revision: 7, goal: { userId: 'u', isActive: true, deletedAt: null },
            linkedActivityId: null, isCompleted: false },
    }));
    expect(result).toEqual({ pairedCount: 0, pairs: [] });
});

describe('isConfidentWorkoutMatch', () => {
    it('matches sole same-sport candidate when activity duration is reasonable', () => {
        const matched = isConfidentWorkoutMatch(
            {
                id: 'a1',
                type: 'RUN',
                startDate: new Date('2026-12-10T07:30:00Z'),
                movingTime: 3000,
                distance: 10000,
            },
            {
                targetDuration: 3200,
                targetDistance: 10000,
            },
            true
        );
        expect(matched).toBe(true);
    });

    it('rejects 3-minute warm-up against a long planned workout', () => {
        const matched = isConfidentWorkoutMatch(
            {
                id: 'a2',
                type: 'RUN',
                startDate: new Date('2026-12-10T07:30:00Z'),
                movingTime: 180,
                distance: 500,
            },
            {
                targetDuration: 3600,
                targetDistance: 12000,
            },
            true
        );
        expect(matched).toBe(false);
    });

    it('matches multi-candidate day when within ±45% tolerance', () => {
        const matched = isConfidentWorkoutMatch(
            {
                id: 'a3',
                type: 'RUN',
                startDate: new Date('2026-12-10T07:30:00Z'),
                movingTime: 3000,
                distance: 9500,
            },
            {
                targetDuration: 3200,
                targetDistance: 10000,
            },
            false
        );
        expect(matched).toBe(true);
    });
});
