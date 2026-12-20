import { renderHook } from '@testing-library/react';
import { calculateFitnessHistory, calculateRunningTss } from '../fitness';
import { calculateProjectedFitness } from '../plannedTss';
import { calculateTrimp, calculateTrimpFromZones } from '../trimp';
import { bestEffortVdot } from '../effectiveVdot';
import { calculateVdot, formatPace } from '../vdot';
import { calculateEffectiveVO2max, calculateWeightedEffectiveVO2max, calculateMarathonShape } from '../runalyze';
import { buildLthrZones } from '../hr-zones';
import {
    calculateBikeTss, calculateCyclingVo2Max, calculateIntensityFactor, calculateNormalizedPower,
    calculatePowerCurve, calculatePowerZoneTimes, calculateVariabilityIndex,
} from '../power';
import { useAnalyticsMetrics } from '@/hooks/useAnalyticsMetrics';
import { useActivityPowerMetrics } from '@/components/activity-details/useActivityPowerMetrics';
import type { Activity, ActivityListItem } from '@/lib/types';

const day = 86400000;
const end = Date.parse('2026-11-03T12:00Z');
const at = (age: number) => new Date(end - age * day);
const tenth = (n: number) => Math.round(n * 10) / 10;

// Direct convolution of impulses, independent of the production recurrence.
function loadAt(n: number, days: number, seed: number, impulses: [number, number][]) {
    return seed * Math.exp(-days / n) + impulses.reduce((sum, [index, load]) =>
        sum - load * Math.expm1(-1 / n) * Math.exp((index - days) / n), 0);
}

beforeEach(() => { jest.useFakeTimers().setSystemTime(end); });
afterEach(() => { jest.useRealTimers(); });

it('advances over every rest day for three weekly 150-TSS rides', () => {
    const curve = calculateProjectedFitness([1, 8, 15].map(i => ({
        date: at(15 - i), plannedTss: 150, actualTss: null,
    })), { initialCtl: 30, initialAtl: 30 });
    expect(curve).toHaveLength(15);
    curve.forEach((point, index) => {
        const d = index + 1;
        const hits: [number, number][] = [1, 8, 15].filter(i => i <= d).map(i => [i, 150]);
        const ctl = loadAt(42, d, 30, hits);
        const atl = loadAt(7, d, 30, hits);
        expect([point.plannedCtl, point.plannedAtl, point.plannedTsb]).toEqual([tenth(ctl), tenth(atl), tenth(ctl - atl)]);
    });
});

it('sums same-day sessions and advances once per UTC date through fall DST', () => {
    const rows = [40, 60].map((trimp, i) => ({
        date: new Date('2026-11-01T0' + (5 + i) + ':30Z'), trimp, runningTss: trimp, activityTypes: ['RUN'],
    }));
    const history = calculateFitnessHistory(rows);
    expect(history).toHaveLength(3);
    expect(history[2].metrics.atl).toBe(tenth(loadAt(7, 3, 0, [[1, 100]])));
    expect(history[2].metrics.ctlRunning).toBe(tenth(loadAt(42, 3, 0, [[1, 100]])));
});

it('uses seconds and metres for pace, minutes for Banister and seconds for zone loads', () => {
    expect(calculateRunningTss(3600, 10000, 300)).toBe(tenth(100 * (300 / 360) ** 2));
    expect(calculateRunningTss(3600, 10000, 0)).toBe(0);
    expect(formatPace(299.8)).toBe('5:00/km');
    expect(calculateTrimp({ durationMinutes: 45, averageHr: 150, hrMax: 180, hrRest: 60, sex: 'MALE' }).trimp)
        .toBe(tenth(45 * 0.75 * 0.64 * Math.exp(1.44)));
    expect(calculateTrimpFromZones(60, 120, 0, null, null, 30, 60)).toBe(15);
    expect(buildLthrZones(160)?.map(z => z.max)).toEqual([120, 139, 150, 160, 168, 176, null]);
});

it('keeps pace VDOT independent of HR, age boundaries, sport and HR correction', () => {
    const run = { type: 'RUN', distance: 5000, movingTime: 1200, startDate: at(89) };
    const cost = -4.6 + 250 * (0.182258 + 250 * 0.000104);
    const vdot = tenth(cost / (0.8 + 0.1894393 / Math.exp(0.25556) + 0.2989558 / Math.exp(3.86521)));
    expect(bestEffortVdot([run, { ...run, movingTime: 900, startDate: at(90) },
        { ...run, type: 'RIDE', movingTime: 600 }, { ...run, movingTime: 900, startDate: at(-1) }], 1.1, at(0)))
        .toBeCloseTo(vdot * 1.1, 8);
    expect(calculateEffectiveVO2max(5000, 1200, 180, 200)).toBe(tenth(cost / 0.855));
    expect(calculateEffectiveVO2max(5000, 1200, 0, 200)).toBe(0);
    expect(calculateVdot({ distance: Infinity, timeSeconds: 100 })).toBe(0);
    expect(calculateEffectiveVO2max(5000, 1200, NaN, 200)).toBe(0);
});

it('evaluates a past week against its own 120/182/70/90-day cutoffs', () => {
    const run = { startDate: at(150), distance: 5000, movingTime: 1500, hasHeartrate: true, averageHr: 180 };
    const long = { ...run, startDate: at(77), distance: 24000, movingTime: 7200 };
    const future = { ...run, startDate: at(0), distance: 35000 };
    expect(calculateWeightedEffectiveVO2max([run, future], 200, 1, at(77))).toBe(42.1);
    const shape = calculateMarathonShape([long, future, { ...run, startDate: at(259) }], 50,
        [{ ...run, type: 'RIDE', movingTime: 3600 }], 0.5, at(77));
    expect(shape.details).toMatchObject({ avgWeeklyKm: 1.1, longRunPoints: 1.1, crossTrainingMinutes: 60 });
});

it('keeps seven UTC days including today, running km and all-sport minutes across DST', () => {
    const activities = [7, 6, 2, 0].map(age => ({
        startDate: at(age), type: age === 2 ? 'RIDE' : 'RUN', distance: 5000, movingTime: 1500,
    }));
    const { result } = renderHook(() => useAnalyticsMetrics({ activities }, {}, {}, {}, {}));
    expect(result.current.combinedData.at(-1)).toMatchObject({ volumeRolling: 10, trainingTimeRolling: 75 });
});

it('matches brute-force 30-second NP and maximal moving means', () => {
    const watts = Array.from({ length: 122 }, (_, i) => 70 + (i * 71) % 310);
    const means = (n: number) => watts.slice(n - 1).map((_, i) =>
        watts.slice(i, i + n).reduce((a, b) => a + b) / n);
    const rolling = means(30);
    const np = Math.round((rolling.reduce((a, b) => a + b ** 4, 0) / rolling.length) ** 0.25);
    expect(calculateNormalizedPower(watts)).toBe(np);
    for (const point of calculatePowerCurve(watts)) {
        expect(point.peakWatts).toBe(Math.round(Math.max(...means(point.durationSec))));
    }
    expect(calculateIntensityFactor(200, 250)).toBe(0.8);
    expect(calculateVariabilityIndex(200, 160)).toBe(1.25);
    expect(calculateBikeTss(5400, 200, 0.8, 250)).toBe(96);
    expect(calculateCyclingVo2Max({ peak5MinWatts: 300, weightKg: 72 })).toBe(52);
    expect(calculateCyclingVo2Max({ ftpWatts: 250 })).toBeNull();
    expect(calculateNormalizedPower([100, 200], [0, 1e9], 110)).toBe(110);
    expect(calculateNormalizedPower(Array(32).fill(NaN), null, 120)).toBe(120);
});

it('counts whole-watt zone endpoints, ignores invalid samples and caps gap holds', () => {
    expect(calculatePowerZoneTimes([138, 139, 188, 189, 225, 263, 300, 375, 376, NaN, -1], undefined, 250))
        .toEqual([1, 2, 2, 1, 1, 1, 1]);
    expect(calculatePowerZoneTimes([0, 111, 350], [0, 40, 42], 200)).toEqual([30, 2, 0, 0, 0, 0, 1]);
});

it('uses elapsed timestamps in activity power and withholds unsupported FTP-derived results', () => {
    const activity = { type: 'RIDE', movingTime: 3600 } as ActivityListItem;
    const detailedActivity = { streams: { time: [0, 15, 30], watts: [200, 200, 200] } } as unknown as Activity;
    const { result } = renderHook(() => useActivityPowerMetrics({ activity, detailedActivity, cyclingSettings: null, name: 'Ride' }));
    expect(result.current.powerMetrics).toMatchObject({ npWatts: 200, ftp: null, intensityFactor: null, bikeTss: null, cyclingVo2max: null });
});

it('includes the preceding six UTC days in the first visible rolling point without displaying them', () => {
    const { result } = renderHook(() => useAnalyticsMetrics(undefined, undefined, undefined, {
        rangeStart: '2026-11-02',
        daily: [
            { date: '2026-10-26', volume: 99, trainingTime: 480 },
            { date: '2026-10-27', volume: 7, trainingTime: 42 },
            { date: '2026-11-02', volume: 5, trainingTime: 30 },
        ],
    }, undefined));
    expect(result.current.combinedData).toHaveLength(2);
    expect(result.current.combinedData[0]).toMatchObject({
        date: '2026-11-02', volume: 5, volumeRolling: 12, trainingTimeRolling: 72,
    });
    expect(result.current.combinedData[1].volumeRolling).toBe(5);
});
