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

    it('formats sub-1000m distances in meters, deduplicates min==max, preserves single bounds, and guards setRest on times > 1', () => {
        const text = formatWorkoutForIntervals({
            description: 'Swim & Run Parity',
            workoutType: 'INTERVALS',
            sport: 'SWIM',
            structuredSteps: {
                version: 2,
                source: 'editor',
                sport: 'SWIM',
                steps: [
                    {
                        kind: 'work',
                        label: 'Sprint',
                        duration: { type: 'distance', meters: 25 },
                        target: { type: 'pace', unit: 'sec_per_100m', min: 90, max: 90 },
                    },
                    {
                        kind: 'work',
                        label: 'Single Power',
                        duration: { type: 'time', seconds: 180 },
                        target: { type: 'power', maxWatts: 250 },
                    },
                    {
                        kind: 'work',
                        label: 'Single HR',
                        duration: { type: 'time', seconds: 300 },
                        target: { type: 'hr', maxBpm: 155 },
                    },
                    {
                        kind: 'work',
                        label: 'Single Pace',
                        duration: { type: 'distance', meters: 400 },
                        target: { type: 'pace', unit: 'sec_per_km', min: 270 },
                    },
                    {
                        kind: 'repeat',
                        times: 1,
                        setRest: { type: 'distance', meters: 50 },
                        steps: [{ kind: 'work', label: 'Solo', duration: { type: 'distance', meters: 100 } }],
                    },
                    {
                        kind: 'repeat',
                        times: 3,
                        setRest: { type: 'distance', meters: 50 },
                        steps: [{ kind: 'work', label: 'Set', duration: { type: 'distance', meters: 200 } }],
                    },
                ],
            },
        });
        expect(text).toContain('- Sprint 25m 1:30/100m Pace');
        expect(text).not.toContain('1:30-1:30');
        expect(text).toContain('- Single Power 3m 250w');
        expect(text).toContain('- Single HR 5m 155bpm HR');
        expect(text).toContain('- Single Pace 400m 4:30/km Pace');
        // times === 1 must not emit setRest, while times === 3 emits '- Recovery 50m'
        expect(text).toContain('- Recovery 50m');
        expect(text.match(/- Recovery 50m/g)).toHaveLength(1);
    });
});
