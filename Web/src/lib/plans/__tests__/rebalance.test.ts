import { buildRebalanceOperations, supportsDurationReduction } from '../rebalance';

describe('buildRebalanceOperations', () => {
    it('moves workouts out of SICK window and reduces return-to-training sessions', () => {
        const proposal = buildRebalanceOperations({
            todayIso: '2026-12-10',
            raceDateIso: '2027-01-20',
            tags: [{ type: 'SICK', startDate: '2026-12-10', endDate: '2026-12-12' }],
            workouts: [
                {
                    id: 'w-sick-1',
                    scheduledDateLocal: '2026-12-11',
                    workoutType: 'TEMPO',
                    isCompleted: false,
                    targetDuration: 3600,
                },
                {
                    id: 'w-return-1',
                    scheduledDateLocal: '2026-12-14',
                    workoutType: 'EASY',
                    isCompleted: false,
                    targetDuration: 3600,
                },
            ],
        });

        expect(proposal.operations).toEqual(
            expect.arrayContaining([
                { type: 'MOVE', workoutId: 'w-sick-1', scheduledDate: '2026-12-13' },
                { type: 'REDUCE', workoutId: 'w-return-1', targetDurationSeconds: 2700 },
            ])
        );
    });

    it('guards against reducing distance-based structured workouts', () => {
        const distWorkout = {
            id: 'w-dist',
            scheduledDateLocal: '2026-12-14',
            workoutType: 'INTERVALS',
            isCompleted: false,
            targetDuration: 3600,
            structuredSteps: {
                version: 2,
                steps: [
                    {
                        kind: 'step',
                        phase: 'work',
                        duration: { type: 'distance', meters: 1000 },
                        target: { type: 'free' },
                    },
                ],
            },
        };
        expect(supportsDurationReduction(distWorkout)).toBe(false);
    });
});
