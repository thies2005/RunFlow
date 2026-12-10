/** @jest-environment node */
import { validateIntervalsAthleteId, mapIntervalsSport, formatWorkoutForIntervals } from '../intervalsFormat';

describe('Intervals.icu integration helpers', () => {
    it('validates athleteId strictly against path traversal and injection', () => {
        expect(validateIntervalsAthleteId('0')).toBe('0');
        expect(validateIntervalsAthleteId('i12345')).toBe('i12345');
        expect(validateIntervalsAthleteId('987654')).toBe('987654');
        expect(() => validateIntervalsAthleteId('../admin')).toThrow(/Invalid Intervals\.icu athlete ID/i);
        expect(() => validateIntervalsAthleteId('i123/events')).toThrow(/Invalid Intervals\.icu athlete ID/i);
        expect(() => validateIntervalsAthleteId('abc')).toThrow(/Invalid Intervals\.icu athlete ID/i);
    });

    it('maps Intervals.icu sport types accurately', () => {
        expect(mapIntervalsSport('VirtualRide').type).toBe('VIRTUAL_RIDE');
        expect(mapIntervalsSport('Virtual Ride').type).toBe('VIRTUAL_RIDE');
        expect(mapIntervalsSport('Ride').type).toBe('RIDE');
        expect(mapIntervalsSport('Run').type).toBe('RUN');
        expect(mapIntervalsSport('Run Workout').type).toBe('RUN');
        expect(mapIntervalsSport('EBikeRide').type).toBe('OTHER');
        expect(mapIntervalsSport('Swim').type).toBe('SWIM');
        expect(mapIntervalsSport('Hiking').type).toBe('HIKE');
    });

    it('formats StructuredWorkoutV2 into Intervals.icu workout builder syntax', () => {
        const text = formatWorkoutForIntervals({
            description: 'Threshold 3x10m',
            workoutType: 'TEMPO',
            sport: 'BIKE',
            targetDuration: 3600,
            structuredSteps: {
                version: 2,
                source: 'builder',
                sport: 'BIKE',
                steps: [
                    {
                        kind: 'warmup',
                        label: 'Warmup',
                        duration: { type: 'time', seconds: 600 },
                        target: { type: 'power', ftpPercent: 60 },
                    },
                    {
                        kind: 'repeat',
                        times: 3,
                        steps: [
                            {
                                kind: 'work',
                                label: 'Threshold',
                                duration: { type: 'time', seconds: 600 },
                                target: { type: 'power', ftpPercent: 98 },
                            },
                        ],
                    },
                ],
            },
        });
        expect(text).toContain('- Warmup 10m 60%');
        expect(text).toContain('3x');
        expect(text).toContain('- Threshold 10m 98%');
    });
});
