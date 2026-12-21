import { activityLoad } from '../activityLoad';

const run = { type: 'RUN', movingTime: 1500, distance: 5000 };

it('uses threshold pace without rounding away the fractional running load', () => {
    expect(activityLoad(run, { thresholdPace: 300 })).toEqual({
        trimp: 62.5, runningTss: 41.7, bikeTss: 0, tss: 42, estimated: true,
    });
    expect(activityLoad(run, { thresholdPace: 240 }).runningTss).toBe(26.7);
});

it.each(['RIDE', 'VIRTUAL_RIDE'])('uses available telemetry in priority order for %s', type => {
    const ride = { type, movingTime: 1800, distance: 15000 };
    expect(activityLoad(ride)).toMatchObject({ bikeTss: 75, tss: 75, estimated: true });
    expect(activityLoad({ ...ride, hrZone2Time: 600, hrZone3Time: 1200 }).tss).toBe(80);
    expect(activityLoad({ ...ride, trimp: 36, hrZone2Time: 600 }).tss).toBe(36);
    expect(activityLoad({ ...ride, npWatts: 150, averageWatts: 100 }, { ftpWatts: 250 }).tss).toBe(18);
    expect(activityLoad({ ...ride, bikeTss: 35.6, npWatts: 150 })).toMatchObject({
        tss: 36, bikeTss: 35.6, runningTss: 0, estimated: false,
    });
});

it('preserves stored running scores and ignores irrelevant sport scores', () => {
    expect(activityLoad({ ...run, runningTss: 30, bikeTss: 40, trimp: 50 })).toEqual({
        trimp: 50, runningTss: 30, bikeTss: 0, tss: 30, estimated: false,
    });
    expect(activityLoad({ ...run, type: 'SWIM', trimp: 50 }).tss).toBe(43);
    expect(activityLoad({ type: 'WORKOUT', distance: 0, movingTime: 3600, trimp: 10 }).tss).toBe(36);
});
