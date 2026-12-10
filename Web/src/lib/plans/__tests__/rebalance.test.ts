import { buildRebalanceOperations, supportsDurationReduction } from '../rebalance';

const STRUCTURED_EASY_60M = {
    version: 2,
    source: 'engine',
    steps: [
        {
            kind: 'work',
            duration: { type: 'time', seconds: 3600 },
            target: { type: 'free' },
        },
    ],
};

describe('buildRebalanceOperations', () => {
    it('moves workouts out of SICK window and reduces structured return-to-training sessions', () => {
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
                    structuredSteps: STRUCTURED_EASY_60M,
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

    it('never moves or reduces RACE workouts and skips REDUCE on unstructured workouts', () => {
        const proposal = buildRebalanceOperations({
            todayIso: '2026-12-10',
            raceDateIso: '2026-12-20',
            tags: [{ type: 'SICK', startDate: '2026-12-10', endDate: '2026-12-11' }],
            workouts: [
                {
                    id: 'w-race',
                    scheduledDateLocal: '2026-12-11',
                    workoutType: 'RACE',
                    isCompleted: false,
                    targetDuration: 7200,
                },
                {
                    id: 'w-unstructured',
                    scheduledDateLocal: '2026-12-13',
                    workoutType: 'EASY',
                    isCompleted: false,
                    targetDuration: 3600,
                    structuredSteps: null,
                },
            ],
        });

        expect(proposal.operations).toEqual([]);
    });

    it('respects affectedSports when rebalancing around an injury', () => {
        const proposal = buildRebalanceOperations({
            todayIso: '2026-12-10',
            raceDateIso: '2027-01-20',
            tags: [{ type: 'INJURED', startDate: '2026-12-10', endDate: '2026-12-11', affectedSports: ['RUN'] }],
            workouts: [
                {
                    id: 'w-bike',
                    scheduledDateLocal: '2026-12-11',
                    workoutType: 'RIDE',
                    sport: 'BIKE',
                    isCompleted: false,
                    targetDuration: 3600,
                },
                {
                    id: 'w-run',
                    scheduledDateLocal: '2026-12-11',
                    workoutType: 'TEMPO',
                    sport: 'RUN',
                    isCompleted: false,
                    targetDuration: 3600,
                },
            ],
        });

        expect(proposal.operations).toEqual([
            { type: 'MOVE', workoutId: 'w-run', scheduledDate: '2026-12-12' },
        ]);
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

    it('scopes return-to-training recovery reductions to affectedSports only', () => {
        const proposal = buildRebalanceOperations({
            todayIso: '2026-12-10',
            raceDateIso: '2027-01-20',
            tags: [{ type: 'INJURED', startDate: '2026-12-10', endDate: '2026-12-11', affectedSports: ['RUN'] }],
            workouts: [
                {
                    id: 'w-bike-post',
                    scheduledDateLocal: '2026-12-13',
                    workoutType: 'RIDE',
                    sport: 'BIKE',
                    isCompleted: false,
                    targetDuration: 3600,
                    structuredSteps: STRUCTURED_EASY_60M,
                },
                {
                    id: 'w-run-post',
                    scheduledDateLocal: '2026-12-13',
                    workoutType: 'EASY',
                    sport: 'RUN',
                    isCompleted: false,
                    targetDuration: 3600,
                    structuredSteps: STRUCTURED_EASY_60M,
                },
            ],
        });

        expect(proposal.operations).toEqual([
            { type: 'REDUCE', workoutId: 'w-run-post', targetDurationSeconds: 2700 },
        ]);
    });

    it('keeps double-session days occupied when one of two workouts is moved away', () => {
        const proposal = buildRebalanceOperations({
            todayIso: '2026-12-10',
            raceDateIso: '2027-01-20',
            tags: [{ type: 'SICK', startDate: '2026-12-10', endDate: '2026-12-10' }],
            workouts: [
                {
                    id: 'w-sick-move',
                    scheduledDateLocal: '2026-12-10',
                    workoutType: 'TEMPO',
                    isCompleted: false,
                    targetDuration: 3600,
                },
                {
                    id: 'w-double-am',
                    scheduledDateLocal: '2026-12-11',
                    workoutType: 'EASY',
                    isCompleted: false,
                    targetDuration: 1800,
                },
                {
                    id: 'w-double-pm',
                    scheduledDateLocal: '2026-12-11',
                    workoutType: 'STRENGTH',
                    sport: 'STRENGTH',
                    isCompleted: false,
                    targetDuration: 1800,
                },
            ],
        });

        expect(proposal.operations).toEqual([
            { type: 'MOVE', workoutId: 'w-sick-move', scheduledDate: '2026-12-12' },
        ]);
    });

    it('honors explicit volumeReductionPct: 0 on TRAVEL tags by skipping reduction', () => {
        const proposal = buildRebalanceOperations({
            todayIso: '2026-12-10',
            raceDateIso: '2027-01-20',
            tags: [{ type: 'TRAVEL', startDate: '2026-12-10', endDate: '2026-12-12', volumeReductionPct: 0 }],
            workouts: [
                {
                    id: 'w-travel-0',
                    scheduledDateLocal: '2026-12-11',
                    workoutType: 'EASY',
                    isCompleted: false,
                    targetDuration: 3600,
                    structuredSteps: STRUCTURED_EASY_60M,
                },
            ],
        });

        expect(proposal.operations).toEqual([]);
    });

    it('skips REDUCE when structuredSteps omits required source metadata (matches plan-change validation)', () => {
        const missingSourceWorkout = {
            id: 'w-no-source',
            scheduledDateLocal: '2026-12-14',
            workoutType: 'EASY',
            isCompleted: false,
            targetDuration: 3600,
            structuredSteps: {
                version: 2,
                steps: [
                    {
                        kind: 'work',
                        duration: { type: 'time', seconds: 3600 },
                        target: { type: 'free' },
                    },
                ],
            },
        };
        expect(supportsDurationReduction(missingSourceWorkout)).toBe(false);
    });
});
