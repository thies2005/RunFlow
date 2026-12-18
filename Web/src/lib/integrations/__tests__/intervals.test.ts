/** @jest-environment node */
import { validateIntervalsAthleteId, mapIntervalsSport, formatWorkoutForIntervals, resolveIntervalsEventTarget, sanitizeIntervalsLabel } from '../intervalsFormat';
import { calculateTrainingPaces } from '@/lib/metrics/vdot';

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

    it('formats StructuredWorkoutV2 into single-target Intervals.icu syntax and unrolls 1-step repeats', () => {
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
                        setRest: { type: 'time', seconds: 180 },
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
        // 1-step repeat unrolled for Huawei compatibility (3 work steps + 2 between-set recoveries)
        expect(text.match(/- Threshold 10m 98%/g)).toHaveLength(3);
        expect(text.match(/- Recovery 3m 50% intensity=rest/g)).toHaveLength(2);
    });

    it.each([2, 4])('rests only between %i multi-step sets', (times) => {
        const text = formatWorkoutForIntervals({
            description: 'Over-Unders', workoutType: 'RIDE_INTERVALS', sport: 'BIKE',
            structuredSteps: {
                version: 2, source: 'builder', sport: 'BIKE',
                steps: [{
                    kind: 'repeat', times, setRest: { type: 'time', seconds: 180 },
                    steps: [
                        { kind: 'work', label: 'Under', duration: { type: 'time', seconds: 120 }, target: { type: 'power', ftpPercent: 95 } },
                        { kind: 'work', label: 'Over', duration: { type: 'time', seconds: 60 }, target: { type: 'power', ftpPercent: 105 } },
                    ],
                }],
            },
        });
        expect(text.startsWith('3x\n')).toBe(times === 4);
        expect(text).not.toContain('1x');
        expect(text.match(/- Recovery 3m/g)).toHaveLength(1);
        expect(text.endsWith('- Over 1m 105%')).toBe(true);
    });

    it('formats Swim ranges with /100m on both bounds, deduplicates min==max, and locks Swim to pace mode', () => {
        const text = formatWorkoutForIntervals({
            description: 'Swim Parity',
            workoutType: 'SWIM',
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
                        label: 'Steady Swim',
                        duration: { type: 'distance', meters: 200 },
                        target: { type: 'pace', unit: 'sec_per_100m', min: 150, max: 180 },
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
        expect(text).toContain('- Steady Swim 200mtr 3:00/100m-2:30/100m Pace');
        // times === 1 omits setRest; times === 3 unrolls 1-step repeat with 2 between-set recoveries
        expect(text.match(/- Recovery 50mtr Z1 Pace intensity=rest/g)).toHaveLength(2);
        expect(text).not.toMatch(/\b25m\b/);
        expect(text).not.toMatch(/\b50m\b/);
    });

    it('locks Walk-Run 8x(400m/100m) with pace work step to Pace mode, strips Z2 from cue, and uses walk pace', () => {
        const text = formatWorkoutForIntervals({
            description: 'Phase 1 Walk-Run — 8x(400m / 100m)',
            workoutType: 'INTERVALS',
            sport: 'RUN',
            targetDuration: 1920,
            structuredSteps: {
                version: 2,
                source: 'mcp',
                sport: 'RUN',
                steps: [
                    {
                        kind: 'warmup',
                        label: '5-Min Brisk Walk Warmup',
                        duration: { type: 'time', seconds: 300 },
                        target: { type: 'hr', zone: 1 },
                    },
                    {
                        kind: 'repeat',
                        times: 8,
                        steps: [
                            {
                                kind: 'work',
                                label: 'Easy Z2 Run',
                                duration: { type: 'distance', meters: 400 },
                                target: { type: 'pace', unit: 'sec_per_km', min: 320, max: 355 },
                            },
                            {
                                kind: 'recovery',
                                label: 'Easy Walk',
                                duration: { type: 'distance', meters: 100 },
                                target: { type: 'hr', zone: 1 },
                            },
                        ],
                    },
                    {
                        kind: 'cooldown',
                        label: '5-Min Easy Walk Cooldown',
                        duration: { type: 'time', seconds: 300 },
                        target: { type: 'hr', zone: 1 },
                    },
                ],
            },
        });

        expect(text).toContain('- Brisk Walk Warmup 5m 12:00-9:30/km Pace');
        expect(text).toContain('8x\n- Easy Run 400mtr 5:55-5:20/km Pace\n- Easy Walk 100mtr 12:00-9:30/km Pace intensity=rest');
        expect(text).toContain('- Easy Walk Cooldown 5m 12:00-9:30/km Pace');
        expect(text).not.toMatch(/\bZ2\b/);
        expect(text).not.toContain('HR');
        expect(text).not.toMatch(/\b400m\b/);
        expect(text).not.toMatch(/\b100m\b/);
    });

    it('derives jog recovery, warmup, cooldown, and Daniels letters (E/M/T/I/R) from real Analytics TrainingPaces', () => {
        const paces = calculateTrainingPaces(45);
        const text = formatWorkoutForIntervals(
            {
                description: '5x1km Intervals',
                workoutType: 'INTERVALS',
                sport: 'RUN',
                structuredSteps: {
                    version: 2,
                    source: 'engine',
                    sport: 'RUN',
                    steps: [
                        { kind: 'warmup', label: 'Warmup Jog', duration: { type: 'time', seconds: 600 } },
                        {
                            kind: 'repeat',
                            times: 5,
                            steps: [
                                {
                                    kind: 'work',
                                    label: 'Interval',
                                    duration: { type: 'distance', meters: 1000 },
                                    target: { type: 'pace', unit: 'sec_per_km', zoneLabel: 'I' },
                                },
                                {
                                    kind: 'recovery',
                                    label: 'Jog Recovery',
                                    duration: { type: 'time', seconds: 180 },
                                },
                            ],
                        },
                        { kind: 'cooldown', label: 'Cooldown Jog', duration: { type: 'time', seconds: 600 } },
                    ],
                },
            },
            { trainingPaces: paces }
        );

        // Must never emit invalid "I Pace" or targetless steps; all paces derived from VDOT 45
        expect(text).not.toContain('I Pace');
        expect(text).not.toContain('12:00-9:30'); // Jog recovery uses analytics easy*1.12, not walk pace
        expect(text).toContain('intensity=rest');
        expect(text).toContain('/km Pace');
        // Without trainingPaces, Daniels letters still map to valid Z2-Z6 Pace
        const noPacesText = formatWorkoutForIntervals({
            description: 'Daniels fallback',
            workoutType: 'INTERVALS',
            sport: 'RUN',
            structuredSteps: {
                version: 2,
                source: 'engine',
                sport: 'RUN',
                steps: [
                    { kind: 'work', label: 'Rep', duration: { type: 'distance', meters: 400 }, target: { type: 'pace', unit: 'sec_per_km', zoneLabel: 'R' } },
                ],
            },
        });
        expect(noPacesText).toBe('- Rep 400mtr Z6 Pace');
    });

    it('locks HR-only, RPE-only, and targetless runs to HR mode with zero targetless steps', () => {
        const text = formatWorkoutForIntervals({
            description: 'Mixed HR + RPE + Free',
            workoutType: 'EASY',
            sport: 'RUN',
            structuredSteps: {
                version: 2,
                source: 'mcp',
                sport: 'RUN',
                steps: [
                    { kind: 'warmup', label: 'Warmup', duration: { type: 'lap_press' } },
                    { kind: 'work', label: 'Steady Effort', duration: { type: 'time', seconds: 1200 }, target: { type: 'rpe', value: 7 } },
                    { kind: 'steady', label: 'Cruise', duration: { type: 'time', seconds: 600 }, target: { type: 'free' } },
                    { kind: 'cooldown', label: 'Walk CD', duration: { type: 'time', seconds: 300 } },
                ],
            },
        });
        expect(text).toContain('- Warmup press lap 10m Z1 HR');
        expect(text).toContain('- Steady Effort RPE 7 20m Z3 HR');
        expect(text).toContain('- Cruise 10m Z2 HR');
        expect(text).toContain('- Walk CD 5m Z1 HR');
    });

    it('flattens nested repeats, preserves Cycling HR-only mode, and exports Strength as plain-text notes', () => {
        const nestedBike = formatWorkoutForIntervals({
            description: 'Over-Unders',
            workoutType: 'RIDE_INTERVALS',
            sport: 'BIKE',
            structuredSteps: {
                version: 2,
                source: 'engine',
                sport: 'BIKE',
                steps: [
                    {
                        kind: 'repeat',
                        times: 2,
                        setRest: { type: 'time', seconds: 300 },
                        steps: [
                            {
                                kind: 'repeat',
                                times: 3,
                                steps: [
                                    { kind: 'work', label: 'Under (95% FTP)', duration: { type: 'time', seconds: 120 }, target: { type: 'power', ftpPercent: 95 } },
                                    { kind: 'work', label: 'Over (105% FTP)', duration: { type: 'time', seconds: 60 }, target: { type: 'power', ftpPercent: 105 } },
                                ],
                            },
                        ],
                    },
                ],
            },
        });
        expect(nestedBike.match(/^3x$/gm)).toHaveLength(2);
        expect(nestedBike).toContain('- Recovery 5m 50% intensity=rest');
        expect(nestedBike).not.toContain('95% FTP');

        const hrRide = formatWorkoutForIntervals({
            description: 'HR Base Ride',
            workoutType: 'RIDE',
            sport: 'BIKE',
            structuredSteps: {
                version: 2,
                source: 'mcp',
                sport: 'BIKE',
                steps: [
                    { kind: 'steady', label: 'Base Spin', duration: { type: 'time', seconds: 3600 }, target: { type: 'hr', zone: 2 } },
                    { kind: 'recovery', label: 'Easy Spin', duration: { type: 'time', seconds: 300 } },
                ],
            },
        });
        expect(hrRide).toContain('- Base Spin 60m Z2 HR');
        expect(hrRide).toContain('- Easy Spin 5m Z1 HR intensity=rest');
        expect(hrRide).not.toContain('%');

        const strength = formatWorkoutForIntervals({
            description: 'Lower Body Strength',
            workoutType: 'STRENGTH',
            sport: 'STRENGTH',
            structuredSteps: {
                version: 2,
                source: 'mcp',
                sport: 'STRENGTH',
                steps: [
                    { kind: 'work', label: 'Bulgarian Split Squats', duration: { type: 'time', seconds: 600 }, note: '3x8 each leg' },
                ],
            },
        });
        expect(strength).toBe('Bulgarian Split Squats 10m (3x8 each leg)');
        expect(strength.startsWith('- ')).toBe(false);
    });

    it('sanitizes hostile parser tokens and provides safe fallback targets', () => {
        expect(sanitizeIntervalsLabel('Easy Z2 800m 5\'30" 90 rpm 100w LTHR maxeffort free 33^go <!>', 'Run')).toBe('Easy go');
        expect(sanitizeIntervalsLabel('Ramp Warmup 70-80% FTP 140-155 bpm 200-220w 85-95 rpm press lap intensity=rest', 'Warmup')).toBe('Warmup');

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

    it('maps RECOVERY/VO2/REP pace labels without TrainingPaces and preserves Strength repeat circuits', () => {
        const noVdot = formatWorkoutForIntervals({
            description: 'Zone Labels Fallback',
            workoutType: 'INTERVALS',
            sport: 'RUN',
            structuredSteps: {
                version: 2,
                source: 'mcp',
                sport: 'RUN',
                steps: [
                    { kind: 'work', label: 'VO2 Rep', duration: { type: 'distance', meters: 1000 }, target: { type: 'pace', unit: 'sec_per_km', zoneLabel: 'VO2' } },
                    { kind: 'work', label: 'Fast Rep', duration: { type: 'distance', meters: 400 }, target: { type: 'pace', unit: 'sec_per_km', zoneLabel: 'REP' } },
                    { kind: 'work', label: 'Rec Jog', duration: { type: 'distance', meters: 200 }, target: { type: 'pace', unit: 'sec_per_km', zoneLabel: 'REC' } },
                ],
            },
        });
        expect(noVdot).toContain('- VO2 Rep 1km Z5 Pace');
        expect(noVdot).toContain('- Fast Rep 400mtr Z6 Pace');
        expect(noVdot).toContain('- Rec Jog 200mtr Z1 Pace');

        const strengthCircuit = formatWorkoutForIntervals({
            description: 'Core Circuit',
            workoutType: 'STRENGTH',
            sport: 'STRENGTH',
            structuredSteps: {
                version: 2,
                source: 'mcp',
                sport: 'STRENGTH',
                steps: [
                    {
                        kind: 'repeat',
                        times: 3,
                        setRest: { type: 'time', seconds: 90 },
                        steps: [
                            { kind: 'work', label: 'Plank', duration: { type: 'time', seconds: 60 } },
                            { kind: 'work', label: 'Lunges', duration: { type: 'time', seconds: 45 }, note: '10 each leg' },
                        ],
                    },
                ],
            },
        });
        expect(strengthCircuit).toBe('3x: (rest Recovery 1m30s)\n  Plank 1m\n  Lunges 45s (10 each leg)');
    });
});

describe('Intervals scalar fallback', () => {
    const base = { workoutType: 'EASY', description: 'Session', targetDuration: 90, structuredSteps: { version: 1, steps: [{}] } };

    it.each([
        [{ targetPace: 320 }, '5:20/km Pace', 'PACE'],
        [{ targetPaceMinSecondsPerKm: 300, targetPaceMaxSecondsPerKm: 330 }, '5:30-5:00/km Pace', 'PACE'],
        [{ sport: 'SWIM', targetPace: 105 }, '1:45/100m Pace', 'PACE'],
        [{ sport: 'BIKE', targetFtpPercent: 87, targetCadenceRpm: 90 }, '87% 90rpm', 'POWER'],
        [{ sport: 'BIKE', targetPowerMinWatts: 210, targetPowerMaxWatts: 180 }, '180-210w', 'POWER'],
        [{ sport: 'BIKE', targetPowerWatts: 190 }, '190w', 'POWER'],
        [{ sport: 'BIKE', targetPowerZone: 4 }, 'Z4', 'POWER'],
        [{ sport: 'BIKE', targetHrMinBpm: 140, targetHrMaxBpm: 150 }, '140-150bpm HR', 'HR'],
        [{ targetHrZone: 4 }, 'Z4 HR', 'HR'],
    ] as const)('exports %j with matching event mode', (fields, text, mode) => {
        const workout = { ...base, ...fields };
        expect(formatWorkoutForIntervals(workout)).toBe(`- Session 1m30s ${text}`);
        expect(resolveIntervalsEventTarget(workout)).toBe(mode);
    });

    it('prefers usable legacy steps and explicit lap presses over scalar hints', () => {
        const workout = {
            ...base, targetHrZone: 2,
            structuredSteps: { version: 1, steps: [{ type: 'work', durationSeconds: 75, paceSecondsPerKm: 300 }] },
        };
        expect(formatWorkoutForIntervals(workout)).toBe('- Work 1m15s 5:00/km Pace');
        expect(resolveIntervalsEventTarget(workout)).toBe('PACE');
        const lap = { version: 2, source: 'editor', steps: [{ kind: 'work', duration: { type: 'lap_press' } }] };
        expect(formatWorkoutForIntervals({ ...workout, structuredSteps: lap })).toContain('press lap');
    });

    it('keeps effort and distance, and emits notes without invented timing', () => {
        const workout = { ...base, targetDuration: null, targetRpe: 8 };
        expect(formatWorkoutForIntervals({ ...workout, targetDistance: 400 })).toBe('- Session RPE 8 400mtr Z4 HR');
        expect(formatWorkoutForIntervals(workout)).toBe('Session RPE 8 Z4 HR');
        expect(resolveIntervalsEventTarget(workout)).toBeUndefined();
        expect(formatWorkoutForIntervals({ ...base, targetHrZone: 99, targetPace: -2 })).toBe('- Session 1m30s');
    });
});
