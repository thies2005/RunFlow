import { resolveTrainingVdot, trainingVdotPatch } from '../trainingVdot';
import { computeCoreMetrics } from '../coreMetrics';
import { DAY_MS } from '@/lib/constants';

const settings = { autoEstimateVdot: false, manualVdot: 51.2, vdotCorrectionFactor: 1.15 };
const run = { type: 'RUN', distance: 5000, movingTime: 1800, startDate: new Date(Date.now() - 70 * DAY_MS), hasHeartrate: true, averageHr: 150 };

it('applies correction only to the 90-day estimate, even while in manual mode', () => {
    expect(resolveTrainingVdot([run], settings, 47)).toMatchObject({
        vdot: 51.2, effectiveVdot: 51.2, vdotSource: 'MANUAL', autoEstimatedVdot: 35.4, rawBestEffortVdot: 30.8,
    });
    expect(resolveTrainingVdot([run], { ...settings, autoEstimateVdot: true }, 47))
        .toMatchObject({ vdotSource: 'AUTO_BEST_EFFORT', vdot: 35.4, manualVdot: 51.2 });
});

it('does not use HR fitness or the correction for a goal fallback during rehab', () => {
    const short = { ...run, distance: 4000, movingTime: 1200, startDate: new Date(Date.now() - DAY_MS) };
    const stats = computeCoreMetrics([short], 190, { vdotCorrectionFactor: 1.1 }, 1.2, 46);
    expect(stats.aerobicVo2max).toBeGreaterThan(0);
    expect(stats.training).toMatchObject({ vdot: 46, effectiveVdot: 46, autoEstimatedVdot: null, vdotSource: 'GOAL_FALLBACK' });
    expect(computeCoreMetrics([short], 190, settings, 1.2, 46).aerobicVo2max).toBe(stats.aerobicVo2max);
    expect(resolveTrainingVdot([], null, null).effectiveVdot).toBe(45);
});

it.each([19.9, 85.1, '49', NaN, Infinity])('rejects invalid overrides %p', manualVdot => {
    expect(trainingVdotPatch.safeParse({ manualVdot }).success).toBe(false);
});
