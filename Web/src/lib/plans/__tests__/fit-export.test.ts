import {
    exportWorkoutFit,
    computeFitCrc,
    resolveFitSport,
    buildFitStepDescriptors,
    FIT_DURATION_TYPE,
    FIT_TARGET_TYPE,
    FIT_INTENSITY,
} from '../fit-export';

describe('FIT Workout Exporter (fit-export.ts)', () => {
    it('generates a standards-compliant 14-byte FIT header and valid CRCs for a basic workout', () => {
        const workout = {
            customName: 'Morning Tempo',
            workoutType: 'TEMPO',
            sport: 'RUN',
            targetDurationSec: 3600,
            targetPaceMinSecPerKm: 270, // 4:30/km
            targetPaceMaxSecPerKm: 290,
        };

        const fitBytes = exportWorkoutFit(workout);

        // Header tests
        expect(fitBytes.length).toBeGreaterThan(16);
        expect(fitBytes[0]).toBe(14); // Header size
        expect(fitBytes[1]).toBe(0x20); // Protocol version 2.0
        // Profile version 2132 (0x0854)
        expect(fitBytes[2]).toBe(0x54);
        expect(fitBytes[3]).toBe(0x08);

        // Data size
        const dataSize =
            fitBytes[4] |
            (fitBytes[5] << 8) |
            (fitBytes[6] << 16) |
            (fitBytes[7] << 24);
        expect(fitBytes.length).toBe(14 + dataSize + 2);

        // .FIT signature
        const sig = String.fromCharCode(fitBytes[8], fitBytes[9], fitBytes[10], fitBytes[11]);
        expect(sig).toBe('.FIT');

        // Header CRC verification (bytes 0..11 vs bytes 12..13)
        const expectedHeaderCrc = computeFitCrc(fitBytes, 0, 12);
        const actualHeaderCrc = fitBytes[12] | (fitBytes[13] << 8);
        expect(actualHeaderCrc).toBe(expectedHeaderCrc);

        // File CRC verification (CRC of bytes 0..(14+dataSize-1) vs trailing 2 bytes)
        const expectedFileCrc = computeFitCrc(fitBytes, 0, 14 + dataSize);
        const actualFileCrc = fitBytes[14 + dataSize] | (fitBytes[14 + dataSize + 1] << 8);
        expect(actualFileCrc).toBe(expectedFileCrc);

        // FIT mathematical property: CRC over full file including 2-byte file CRC is 0
        expect(computeFitCrc(fitBytes)).toBe(0);
    });

    it('exports structured workouts with repeat groups correctly', () => {
        const workout = {
            customName: '5x1000m Intervals',
            sport: 'RUN',
            workoutType: 'INTERVALS',
            structuredSteps: {
                version: 2,
                source: 'engine',
                steps: [
                    {
                        kind: 'warmup',
                        label: 'Easy Warmup',
                        duration: { type: 'distance', meters: 2000 },
                        target: { type: 'pace', unit: 'sec_per_km', min: 330, max: 350 },
                    },
                    {
                        kind: 'repeat',
                        times: 5,
                        steps: [
                            {
                                kind: 'work',
                                label: '1km Hard',
                                duration: { type: 'distance', meters: 1000 },
                                target: { type: 'pace', unit: 'sec_per_km', min: 210, max: 220 },
                            },
                            {
                                kind: 'recovery',
                                label: '400m Jog',
                                duration: { type: 'distance', meters: 400 },
                                target: { type: 'hr', zone: 2 },
                            },
                        ],
                    },
                    {
                        kind: 'cooldown',
                        label: 'Cooldown',
                        duration: { type: 'time', seconds: 600 },
                    },
                ],
            },
        };

        const fitBytes = exportWorkoutFit(workout);
        expect(computeFitCrc(fitBytes)).toBe(0);

        const descriptors = buildFitStepDescriptors(workout);
        // Expect: Warmup, 1km Hard, 400m Jog, Repeat step, Cooldown = 5 steps
        expect(descriptors.length).toBe(5);

        // Step 0: Warmup
        expect(descriptors[0].intensity).toBe(FIT_INTENSITY.WARMUP);
        expect(descriptors[0].durationType).toBe(FIT_DURATION_TYPE.DISTANCE);
        expect(descriptors[0].durationValue).toBe(200000); // 2000m in cm
        expect(descriptors[0].targetType).toBe(FIT_TARGET_TYPE.SPEED);

        // Step 1: Work
        expect(descriptors[1].intensity).toBe(FIT_INTENSITY.ACTIVE);
        expect(descriptors[1].durationType).toBe(FIT_DURATION_TYPE.DISTANCE);
        expect(descriptors[1].durationValue).toBe(100000); // 1000m in cm

        // Step 2: Recovery
        expect(descriptors[2].intensity).toBe(FIT_INTENSITY.REST);
        expect(descriptors[2].targetType).toBe(FIT_TARGET_TYPE.HEART_RATE);
        expect(descriptors[2].targetValue).toBe(2); // HR zone 2

        // Step 3: Repeat step
        expect(descriptors[3].durationType).toBe(FIT_DURATION_TYPE.REPEAT_UNTIL_STEPS_CMPLT);
        expect(descriptors[3].durationValue).toBe(1); // loop back to index 1 (Work)
        expect(descriptors[3].targetValue).toBe(5); // 5 repetitions

        // Step 4: Cooldown
        expect(descriptors[4].intensity).toBe(FIT_INTENSITY.COOLDOWN);
        expect(descriptors[4].durationType).toBe(FIT_DURATION_TYPE.TIME);
        expect(descriptors[4].durationValue).toBe(600000); // 600s in ms
    });

    it('correctly applies target offsets for cycling power (+1000) and HR (+100)', () => {
        const cyclingWorkout = {
            customName: 'Threshold Intervals',
            sport: 'BIKE',
            workoutType: 'RIDE_INTERVALS',
            targetPowerMinWatts: 240,
            targetPowerMaxWatts: 260,
            targetDurationSec: 3600,
        };

        const descriptors = buildFitStepDescriptors(cyclingWorkout);
        const mainStep = descriptors.find((d) => d.name === 'Main');
        expect(mainStep).toBeDefined();
        expect(mainStep!.targetType).toBe(FIT_TARGET_TYPE.POWER);
        expect(mainStep!.targetLow).toBe(1240); // 240 + 1000
        expect(mainStep!.targetHigh).toBe(1260); // 260 + 1000

        const hrWorkout = {
            customName: 'HR Zone Run',
            sport: 'RUN',
            workoutType: 'EASY',
            targetHrMinBpm: 135,
            targetHrMaxBpm: 152,
            targetDurationSec: 2400,
        };

        const hrDescriptors = buildFitStepDescriptors(hrWorkout);
        const hrMain = hrDescriptors.find((d) => d.name === 'Main');
        expect(hrMain).toBeDefined();
        expect(hrMain!.targetType).toBe(FIT_TARGET_TYPE.HEART_RATE);
        expect(hrMain!.targetLow).toBe(235); // 135 + 100
        expect(hrMain!.targetHigh).toBe(252); // 152 + 100
    });

    it('correctly maps sport categories', () => {
        expect(resolveFitSport('RUN')).toBe(1);
        expect(resolveFitSport(undefined, 'LONG_RUN')).toBe(1);
        expect(resolveFitSport('BIKE')).toBe(2);
        expect(resolveFitSport(undefined, 'RIDE')).toBe(2);
        expect(resolveFitSport('SWIM')).toBe(5);
        expect(resolveFitSport('STRENGTH')).toBe(10);
    });

    it('uses targetDistance in meters without 1000x inflation and multiplies only targetDistanceKm', () => {
        const metersWorkout = {
            workoutType: 'EASY',
            sport: 'RUN',
            targetDistance: 10000, // 10km in meters
        };
        const mSteps = buildFitStepDescriptors(metersWorkout);
        const totalCmMeters = mSteps.reduce((acc, s) => acc + s.durationValue, 0);
        expect(totalCmMeters).toBe(10000 * 100); // 1,000,000 cm = 10km

        const kmWorkout = {
            workoutType: 'EASY',
            sport: 'RUN',
            targetDistanceKm: 10, // 10km in km
        };
        const kmSteps = buildFitStepDescriptors(kmWorkout);
        const totalCmKm = kmSteps.reduce((acc, s) => acc + s.durationValue, 0);
        expect(totalCmKm).toBe(10000 * 100);
    });

    it('scales swim sec_per_100m pace to mm/s with 100_000 numerator and 30s floor', () => {
        const swimWorkout = {
            sport: 'SWIM',
            workoutType: 'SWIM',
            structuredSteps: {
                version: 2,
                source: 'editor',
                sport: 'SWIM',
                steps: [
                    {
                        kind: 'work',
                        label: '100m Fast',
                        duration: { type: 'distance', meters: 100 },
                        target: { type: 'pace', unit: 'sec_per_100m', min: 45, max: 100 },
                    },
                ],
            },
        };
        const steps = buildFitStepDescriptors(swimWorkout);
        expect(steps).toHaveLength(1);
        expect(steps[0].targetType).toBe(FIT_TARGET_TYPE.SPEED);
        expect(steps[0].targetLow).toBe(1000); // 100_000 / 100
        expect(steps[0].targetHigh).toBe(Math.round(100_000 / 45)); // not clamped to 60s
    });

    it('handles RepeatGroup.setRest accurately for times <= 1, times === 2, times > 2, and lap_press', () => {
        // times === 1 omits setRest
        const single = buildFitStepDescriptors({
            sport: 'RUN',
            workoutType: 'INTERVALS',
            structuredSteps: {
                version: 2,
                source: 'editor',
                steps: [
                    {
                        kind: 'repeat',
                        times: 1,
                        setRest: { type: 'time', seconds: 90 },
                        steps: [{ kind: 'work', label: 'Rep', duration: { type: 'time', seconds: 60 } }],
                    },
                ],
            },
        });
        expect(single).toHaveLength(1);
        expect(single[0].name).toBe('Rep');

        // times === 2 unrolls [work, setRest(OPEN for lap_press), work] with no trailing rest
        const twice = buildFitStepDescriptors({
            sport: 'RUN',
            workoutType: 'INTERVALS',
            structuredSteps: {
                version: 2,
                source: 'editor',
                steps: [
                    {
                        kind: 'repeat',
                        times: 2,
                        setRest: { type: 'lap_press' },
                        steps: [{ kind: 'work', label: 'Rep', duration: { type: 'time', seconds: 60 } }],
                    },
                ],
            },
        });
        expect(twice).toHaveLength(3);
        expect(twice[0].name).toBe('Rep');
        expect(twice[1].name).toBe('Set Rest');
        expect(twice[1].durationType).toBe(FIT_DURATION_TYPE.OPEN);
        expect(twice[1].durationValue).toBe(0);
        expect(twice[2].name).toBe('Rep');

        // times === 4 emits [work, setRest, REPEAT(3), work]
        const fourTimes = buildFitStepDescriptors({
            sport: 'RUN',
            workoutType: 'INTERVALS',
            structuredSteps: {
                version: 2,
                source: 'editor',
                steps: [
                    {
                        kind: 'repeat',
                        times: 4,
                        setRest: { type: 'time', seconds: 120 },
                        steps: [{ kind: 'work', label: 'Rep', duration: { type: 'distance', meters: 400 } }],
                    },
                ],
            },
        });
        expect(fourTimes).toHaveLength(4);
        expect(fourTimes[0].name).toBe('Rep');
        expect(fourTimes[1].name).toBe('Set Rest');
        expect(fourTimes[1].durationType).toBe(FIT_DURATION_TYPE.TIME);
        expect(fourTimes[1].durationValue).toBe(120000);
        expect(fourTimes[2].durationType).toBe(FIT_DURATION_TYPE.REPEAT_UNTIL_STEPS_CMPLT);
        expect(fourTimes[2].durationValue).toBe(0);
        expect(fourTimes[2].targetValue).toBe(3); // times - 1
        expect(fourTimes[3].name).toBe('Rep');
    });

    it('resolves zoneLabel targets using athlete VDOT, FTP, and HR zones options', () => {
        const workout = {
            sport: 'RUN',
            workoutType: 'TEMPO',
            structuredSteps: {
                version: 2,
                source: 'editor',
                steps: [
                    {
                        kind: 'work',
                        label: 'Threshold',
                        duration: { type: 'time', seconds: 1200 },
                        target: { type: 'pace', unit: 'sec_per_km', zoneLabel: 'T' },
                    },
                    {
                        kind: 'work',
                        label: 'Bike Z4',
                        duration: { type: 'time', seconds: 600 },
                        target: { type: 'power', zoneLabel: 'Z4' },
                    },
                    {
                        kind: 'recovery',
                        label: 'HR Z2',
                        duration: { type: 'time', seconds: 300 },
                        target: { type: 'hr', zone: 2 },
                    },
                ],
            },
        };
        const steps = buildFitStepDescriptors(workout, {
            vdot: 55,
            ftpWatts: 300,
            hrZones: { 2: { min: 130, max: 145 } },
        });
        expect(steps).toHaveLength(3);
        // VDOT 55 threshold pace is ~235 s/km (~4255 mm/s), far faster than 5:00/km (3333 mm/s)
        expect(steps[0].targetType).toBe(FIT_TARGET_TYPE.SPEED);
        expect(steps[0].targetHigh).toBeGreaterThan(4000);
        // Bike Z4 at 300W FTP: 271..315W (+1000 offset)
        expect(steps[1].targetType).toBe(FIT_TARGET_TYPE.POWER);
        expect(steps[1].targetLow).toBe(1271);
        expect(steps[1].targetHigh).toBe(1315);
        // HR zone 2 resolved to custom BPM range (+100 offset)
        expect(steps[2].targetType).toBe(FIT_TARGET_TYPE.HEART_RATE);
        expect(steps[2].targetValue).toBe(0);
        expect(steps[2].targetLow).toBe(230);
        expect(steps[2].targetHigh).toBe(245);
    });

    it('uses 100_000 / pace (mm/s from sec/100m) for unstructured swim workouts', () => {
        const swimWorkout = {
            sport: 'SWIM',
            workoutType: 'SWIM',
            targetDuration: 1800,
            targetPaceMinSecPerKm: 95,
            targetPaceMaxSecPerKm: 105,
        };
        const steps = buildFitStepDescriptors(swimWorkout);
        const mainStep = steps.find(s => s.name === 'Main');
        expect(mainStep).toBeDefined();
        expect(mainStep!.targetType).toBe(FIT_TARGET_TYPE.SPEED);
        expect(mainStep!.targetLow).toBe(Math.round(100_000 / 105));
        expect(mainStep!.targetHigh).toBe(Math.round(100_000 / 95));
    });
});
