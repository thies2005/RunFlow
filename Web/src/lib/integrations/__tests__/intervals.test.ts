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
        expect(text).toContain('- Sprint 25mtr 1:30/100m Pace');
        expect(text).not.toContain('1:30-1:30');
        expect(text).toContain('- Single Power 3m 250w');
        expect(text).toContain('- Single HR 5m 155bpm HR');
        expect(text).toContain('- Single Pace 400mtr 4:30/km Pace');
        // times === 1 must not emit setRest, while times === 3 emits '- Recovery 50mtr'
        expect(text).toContain('- Recovery 50mtr');
        expect(text.match(/- Recovery 50mtr/g)).toHaveLength(1);
        expect(text).not.toMatch(/\b400m\b/);
        expect(text).not.toMatch(/\b25m\b/);
        expect(text).not.toMatch(/\b50m\b/);
    });

    it('formats meter-based run/walk intervals with mtr (never bare m, which Intervals.icu parses as minutes)', () => {
        const text = formatWorkoutForIntervals({
            description: '5 min walk WU + 8x(400m easy Z2 run / 100m walk) flat + 5 min walk CD',
            workoutType: 'INTERVALS',
            sport: 'RUN',
            targetDuration: 2400,
            structuredSteps: {
                version: 2,
                source: 'builder',
                sport: 'RUN',
                steps: [
                    {
                        kind: 'warmup',
                        label: 'Walk WU',
                        duration: { type: 'time', seconds: 300 },
                    },
                    {
                        kind: 'repeat',
                        times: 8,
                        steps: [
                            {
                                kind: 'work',
                                label: 'Easy Z2 Run',
                                duration: { type: 'distance', meters: 400 },
                                target: { type: 'hr', zone: 2 },
                            },
                            {
                                kind: 'recovery',
                                label: 'Walk',
                                duration: { type: 'distance', meters: 100 },
                            },
                        ],
                    },
                    {
                        kind: 'work',
                        label: 'Steady',
                        duration: { type: 'distance', meters: 1000 },
                    },
                    {
                        kind: 'work',
                        label: 'Long Rep',
                        duration: { type: 'distance', meters: 2500 },
                    },
                    {
                        kind: 'cooldown',
                        label: 'Walk CD',
                        duration: { type: 'time', seconds: 300 },
                    },
                ],
            },
        });

        expect(text).toContain('- Walk WU 5m');
        expect(text).toContain('8x');
        expect(text).toContain('- Easy Z2 Run 400mtr Z2 HR');
        expect(text).toContain('- Walk 100mtr');
        expect(text).toContain('- Steady 1km');
        expect(text).toContain('- Long Rep 2.5km');
        expect(text).toContain('- Walk CD 5m');
        expect(text).not.toMatch(/\b400m\b/);
        expect(text).not.toMatch(/\b100m\b/);
    });

    it('sanitizes bare meter/duration tokens from labels & fallback descriptions and orders pace ranges slower-faster', () => {
        const structuredText = formatWorkoutForIntervals({
            description: '6x800m Intervals',
            workoutType: 'INTERVALS',
            sport: 'RUN',
            targetDuration: 2700,
            structuredSteps: {
                version: 2,
                source: 'builder',
                sport: 'RUN',
                steps: [
                    {
                        kind: 'work',
                        label: '800m interval',
                        duration: { type: 'distance', meters: 800 },
                        target: { type: 'pace', unit: 'sec_per_km', min: 300, max: 330 },
                    },
                ],
            },
        });
        expect(structuredText).toContain('- interval 800mtr 5:30-5:00/km Pace');
        expect(structuredText).not.toMatch(/\b800m\b/);

        const fallbackText = formatWorkoutForIntervals({
            description: 'Easy 8km + 4x100m Strides',
            workoutType: 'EASY',
            sport: 'RUN',
            targetDuration: null,
            targetDistance: 8000,
            structuredSteps: null,
        });
        expect(fallbackText).toBe('- Easy Strides 8km');
        expect(fallbackText).not.toMatch(/\b100m\b/);
    });
});
