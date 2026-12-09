import {
    calculateRunningAerobicDecoupling,
    compareTwoActivities,
    computeStreamSplits,
    formatPaceSecPerKm,
} from '../runningAnalytics';

function makeSteadyRunStreams(opts: {
    durationSec: number;
    speedH1: number;
    speedH2: number;
    hrH1: number;
    hrH2: number;
    pauseAtSec?: number;
}) {
    const time: number[] = [];
    const velocity_smooth: number[] = [];
    const heartrate: number[] = [];
    const altitude: number[] = [];
    const half = opts.durationSec / 2;

    for (let t = 0; t <= opts.durationSec; t += 2) {
        time.push(t);
        const isPaused = opts.pauseAtSec !== undefined && t >= opts.pauseAtSec && t < opts.pauseAtSec + 60;
        if (isPaused) {
            velocity_smooth.push(0.1);
            heartrate.push(110);
        } else {
            velocity_smooth.push(t < half ? opts.speedH1 : opts.speedH2);
            heartrate.push(t < half ? opts.hrH1 : opts.hrH2);
        }
        altitude.push(350 + (t % 20) * 0.1);
    }

    return { time, velocity_smooth, heartrate, altitude };
}

describe('runningAnalytics', () => {
    describe('formatPaceSecPerKm', () => {
        it('formats standard running paces and handles 60-second rounding', () => {
            expect(formatPaceSecPerKm(300)).toBe('5:00/km');
            expect(formatPaceSecPerKm(275)).toBe('4:35/km');
            expect(formatPaceSecPerKm(299.8)).toBe('5:00/km');
            expect(formatPaceSecPerKm(null)).toBe('N/A');
        });
    });

    describe('calculateRunningAerobicDecoupling', () => {
        it('returns ~0% decoupling for a steady aerobic run', () => {
            const streams = makeSteadyRunStreams({
                durationSec: 2400, // 40 min
                speedH1: 3.33,
                speedH2: 3.33,
                hrH1: 145,
                hrH2: 145,
            });
            const res = calculateRunningAerobicDecoupling(streams, { totalElevationM: 40, distanceM: 8000 });
            expect(res).not.toBeNull();
            expect(res!.decouplingPct).toBe(0);
            expect(res!.hillyWarning).toBe(false);
            expect(res!.firstHalfHr).toBe(145);
            expect(res!.secondHalfHr).toBe(145);
        });

        it('detects positive cardiac drift (Pa:HR decoupling) when HR rises at constant pace', () => {
            const streams = makeSteadyRunStreams({
                durationSec: 3000, // 50 min
                speedH1: 3.33,
                speedH2: 3.33,
                hrH1: 140,
                hrH2: 154, // +10% HR rise -> ~9.1% decoupling
            });
            const res = calculateRunningAerobicDecoupling(streams, { totalElevationM: 50, distanceM: 10000 });
            expect(res).not.toBeNull();
            expect(res!.decouplingPct).toBeGreaterThan(8.5);
            expect(res!.decouplingPct).toBeLessThan(9.6);
            expect(res!.hrDriftPct).toBeCloseTo(10, 0);
        });

        it('filters out stops/pauses and flags hilly runs (>15 m/km)', () => {
            const streams = makeSteadyRunStreams({
                durationSec: 2400,
                speedH1: 3.2,
                speedH2: 3.2,
                hrH1: 148,
                hrH2: 148,
                pauseAtSec: 600,
            });
            const res = calculateRunningAerobicDecoupling(streams, { totalElevationM: 200, distanceM: 8000 });
            expect(res).not.toBeNull();
            expect(res!.decouplingPct).toBe(0);
            expect(res!.hillyWarning).toBe(true);
        });

        it('returns null for short runs under 20 minutes', () => {
            const streams = makeSteadyRunStreams({
                durationSec: 900, // 15 min
                speedH1: 3.5,
                speedH2: 3.5,
                hrH1: 150,
                hrH2: 155,
            });
            expect(calculateRunningAerobicDecoupling(streams)).toBeNull();
        });
    });

    describe('computeStreamSplits', () => {
        it('computes 1 km splits directly from streams', () => {
            const streams = makeSteadyRunStreams({
                durationSec: 1500, // 5 km at 3.333 m/s (5:00/km)
                speedH1: 3.3333,
                speedH2: 3.3333,
                hrH1: 142,
                hrH2: 152,
            });
            const splits = computeStreamSplits(streams, 1000);
            expect(splits.length).toBeGreaterThanOrEqual(4);
            expect(splits[0].paceSecPerKm).toBeCloseTo(300, -1);
            expect(splits[0].avgHr).toBe(142);
            expect(splits[splits.length - 1].avgHr).toBe(152);
        });
    });

    describe('compareTwoActivities', () => {
        it('computes KPI deltas, efficiency shift, and aligned split diffs', () => {
            const streamsA = makeSteadyRunStreams({
                durationSec: 1800,
                speedH1: 3.5,
                speedH2: 3.5,
                hrH1: 145,
                hrH2: 148,
            });
            const streamsB = makeSteadyRunStreams({
                durationSec: 1800,
                speedH1: 3.2,
                speedH2: 3.2,
                hrH1: 150,
                hrH2: 158,
            });

            const cmp = compareTwoActivities(
                {
                    id: 'act-a',
                    name: 'Cluj Tempo',
                    type: 'RUN',
                    startDate: '2026-12-08T08:00:00Z',
                    distance: 6300,
                    movingTime: 1800,
                    averageSpeed: 3.5,
                    averageHr: 146,
                    maxHr: 162,
                    totalElevation: 45,
                    locationLabel: 'Cluj-Napoca, RO',
                    streams: streamsA,
                },
                {
                    id: 'act-b',
                    name: 'October Base',
                    type: 'RUN',
                    startDate: '2026-10-15T08:00:00Z',
                    distance: 5760,
                    movingTime: 1800,
                    averageSpeed: 3.2,
                    averageHr: 154,
                    maxHr: 170,
                    totalElevation: 40,
                    locationLabel: 'Munich, DE',
                    streams: streamsB,
                }
            );

            expect(cmp.deltas.paceSecPerKm).toBeLessThan(0); // A is faster
            expect(cmp.deltas.avgHrBpm).toBe(-8); // A has 8 bpm lower HR
            expect(cmp.deltas.efficiencyPct).toBeGreaterThan(0); // A is more efficient
            expect(cmp.deltas.decouplingPct).toBeLessThan(0); // A has less drift
            expect(cmp.splitComparisons.length).toBeGreaterThanOrEqual(5);
            expect(cmp.activityA.locationLabel).toBe('Cluj-Napoca, RO');
            expect(cmp.activityB.locationLabel).toBe('Munich, DE');
        });
    });
});
