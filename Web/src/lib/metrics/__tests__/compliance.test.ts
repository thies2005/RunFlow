import { evaluateIntervalCompliance, evaluateWorkoutCompliance, summarizePlanCompliance } from '../compliance';
import type { StepNode } from '@/lib/plans/structured';

const workout = {
    id: 'run',
    scheduledDate: '2026-12-01',
    sport: 'RUN',
    isCompleted: false,
    targetDuration: 1000,
    targetDistance: 5000,
    plannedTss: 40,
};
const activity = { type: 'RUN', movingTime: 1000, distance: 5000, runningTss: 40 };

describe('evaluateWorkoutCompliance', () => {
    it.each([
        [0.8, 'UNDER', 80],
        [0.85, 'ON_TARGET', 85],
        [1, 'ON_TARGET', 100],
        [1.15, 'ON_TARGET', 85],
        [1.2, 'OVER', 80],
    ])('classifies a %s execution ratio', (fraction, status, score) => {
        const result = evaluateWorkoutCompliance(workout, {
            type: 'RUN',
            movingTime: 1000 * fraction,
            distance: 5000 * fraction,
            runningTss: 40 * fraction,
        });
        expect(result).toMatchObject({ status, dataCoverage: 'COMPLETE', notes: [] });
        expect(result.overallScore).toBeCloseTo(score);
        expect(result.durationPct).toBeCloseTo(fraction * 100);
        expect(result.distancePct).toBeCloseTo(fraction * 100);
        expect(result.tssPct).toBeCloseTo(fraction * 100);
    });

    it('reports substitution and does not score a ride against run targets', () => {
        const result = evaluateWorkoutCompliance(workout, { ...activity, type: 'RIDE', bikeTss: 40 });
        expect(result).toMatchObject({
            status: 'SUBSTITUTED', overallScore: null, durationPct: null, distancePct: null, tssPct: null,
        });
        expect(result.notes.join(' ')).toMatch(/RUN.*RIDE/);
    });

    it('uses bike TSS for an indoor ride on a bike plan', () => {
        expect(evaluateWorkoutCompliance({ ...workout, sport: 'BIKE' }, {
            ...activity, type: 'VIRTUAL_RIDE', bikeTss: 20,
        })).toMatchObject({ tssPct: 50, status: 'UNDER' });
    });

    it.each([undefined, null])('does not score unknown actual load (%s)', runningTss => {
        expect(evaluateWorkoutCompliance(workout, { ...activity, runningTss })).toMatchObject({
            status: 'ON_TARGET', overallScore: 100, tssPct: null, dataCoverage: 'PARTIAL',
        });
        expect(evaluateWorkoutCompliance({ ...workout, plannedTss: null }, activity).tssPct).toBeNull();
    });

    it('scores known zero load and preserves the distinction from unknown load', () => {
        const zeroLoad = { ...activity, runningTss: 0 };
        const result = evaluateWorkoutCompliance(workout, zeroLoad);
        expect(result).toMatchObject({ status: 'UNDER', tssPct: 0, dataCoverage: 'COMPLETE' });
        expect(result.overallScore).toBeCloseTo(200 / 3);
        expect(evaluateWorkoutCompliance({ ...workout, plannedTss: 0 }, zeroLoad).tssPct).toBe(100);
        expect(evaluateWorkoutCompliance({ ...workout, plannedTss: 0 }, activity).tssPct).toBeNull();
    });

    it('reports no comparable measurements', () => {
        expect(evaluateWorkoutCompliance(workout, { type: 'RUN' })).toMatchObject({
            status: 'INCOMPLETE_DATA', overallScore: null, dataCoverage: 'MISSING',
        });
    });

    it('classifies missed, upcoming and manually completed sessions using the supplied day', () => {
        const options = { asOf: '2026-12-03T22:00:00Z' };
        expect(evaluateWorkoutCompliance(workout, null, options).status).toBe('MISSED');
        expect(evaluateWorkoutCompliance({ ...workout, scheduledDateLocal: '2026-12-03' }, null, options).status).toBe('UPCOMING');
        expect(evaluateWorkoutCompliance({ ...workout, scheduledDate: '2026-12-04' }, null, options).status).toBe('UPCOMING');
        expect(evaluateWorkoutCompliance({ ...workout, isCompleted: true }, null, options)).toMatchObject({
            status: 'COMPLETED_UNLINKED', overallScore: null,
        });
    });
});

describe('evaluateIntervalCompliance', () => {
    const duration = { type: 'time', seconds: 60 } as const;

    it('expands work repeats, sorts laps and compares pace, heart rate and watts', () => {
        const steps: StepNode[] = [
            { kind: 'warmup', duration },
            { kind: 'repeat', times: 2, setRest: duration, steps: [
                { kind: 'work', duration, target: { type: 'pace', unit: 'sec_per_km', min: 300, max: 300 } },
            ] },
            { kind: 'work', duration, target: { type: 'hr', minBpm: 160, maxBpm: 170 } },
            { kind: 'work', duration, target: { type: 'power', minWatts: 200, maxWatts: 200 } },
        ];
        const result = evaluateIntervalCompliance(steps, [
            { index: 6, averageWatts: 211 },
            { index: 1 },
            { index: 3 },
            { index: 2, movingTime: 63, distance: 200 },
            { index: 5, averageHr: 152 },
            { index: 4, movingTime: 57, distance: 200 },
        ]);
        expect(result).toMatchObject({ matchedCount: 4, totalPlannedWorkSteps: 4, inTargetCount: 3, adherencePct: 75 });
        expect(result.intervals.map(interval => [interval.stepIndex, interval.lapIndex, interval.inTarget]))
            .toEqual([[1, 2, true], [3, 4, true], [4, 5, true], [5, 6, false]]);
    });

    it('accepts work-only laps and leaves unsupported or missing measurements unscored', () => {
        const steps: StepNode[] = [
            { kind: 'warmup', duration },
            { kind: 'work', duration, target: { type: 'pace', unit: 'sec_per_100m', min: 100, max: 100 } },
            { kind: 'recovery', duration },
            { kind: 'work', duration, target: { type: 'hr', zone: 4 } },
        ];
        expect(evaluateIntervalCompliance(steps, [{ movingTime: 50, distance: 50 }, { averageHr: 175 }]))
            .toMatchObject({ matchedCount: 2, totalPlannedWorkSteps: 2, inTargetCount: 1, adherencePct: 100 });
        expect(evaluateIntervalCompliance(steps, [])).toMatchObject({
            matchedCount: 0, totalPlannedWorkSteps: 2, inTargetCount: 0, adherencePct: null,
        });
    });
});

describe('summarizePlanCompliance', () => {
    const options = { asOf: '2026-12-07' };

    it('evaluates two same-day sessions independently and credits a shared link only once', () => {
        const first = { ...workout, linkedActivityId: 'act' };
        const second = { ...workout, id: 'run-2', linkedActivityId: 'act-2' };
        const activities = new Map([['act', activity], ['act-2', activity]]);
        expect(summarizePlanCompliance([first, second], activities, options)).toMatchObject({
            plannedCount: 2, completedCount: 2, onTargetCount: 2, coverageStatus: 'COMPLETE',
        });
        const duplicate = summarizePlanCompliance(
            [first, { ...second, linkedActivityId: 'act', isCompleted: true }], activities, options,
        );
        expect(duplicate).toMatchObject({ plannedCount: 2, completedCount: 1, onTargetCount: 1, scoredCount: 1 });
        expect(duplicate.results[1].notes).toContain('Linked activity already credited to another workout.');
    });

    it('rolls up a week without scoring substitutions, missed or unlinked workouts', () => {
        const summary = summarizePlanCompliance([
            { ...workout, linkedActivityId: 'target' },
            { ...workout, id: 'short', scheduledDate: '2026-12-02', linkedActivityId: 'short' },
            { ...workout, id: 'ride', scheduledDate: '2026-12-03', linkedActivityId: 'ride' },
            { ...workout, id: 'manual', scheduledDate: '2026-12-04', isCompleted: true },
            { ...workout, id: 'missed', scheduledDate: '2026-12-05' },
            { ...workout, id: 'rest', scheduledDate: '2026-12-06', workoutType: 'REST' },
            { ...workout, id: 'upcoming', scheduledDate: '2026-12-07' },
        ], {
            target: activity,
            short: { type: 'RUN', movingTime: 800, distance: 4000, runningTss: null },
            ride: { type: 'RIDE' },
        }, options);
        expect(summary).toMatchObject({
            plannedCount: 6, completedCount: 4, onTargetCount: 1, substitutedCount: 1,
            missedCount: 1, unlinkedCount: 1, averageScore: 90, coverageStatus: 'PARTIAL',
            scoredCount: 2, fullyCoveredCount: 1,
        });
        expect(summary.results.map(result => result.status)).toEqual([
            'ON_TARGET', 'UNDER', 'SUBSTITUTED', 'COMPLETED_UNLINKED', 'MISSED', 'UPCOMING',
        ]);
    });

    it('reports missing coverage for an empty plan', () => {
        expect(summarizePlanCompliance([], {}, options)).toMatchObject({
            plannedCount: 0, averageScore: null, coverageStatus: 'MISSING', results: [],
        });
    });
});
