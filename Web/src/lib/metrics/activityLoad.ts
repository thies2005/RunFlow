import { resolveActivityEffectiveTss } from './effectiveTss';
import { calculateRunningTss } from './fitness';
import { calculateTrimpFromZones, FALLBACK_TRIMP_PER_MINUTE } from './trimp';

interface LoadInput {
    type: string;
    movingTime: number;
    distance: number;
    trimp?: number | null;
    runningTss?: number | null;
    bikeTss?: number | null;
    npWatts?: number | null;
    weightedAverageWatts?: number | null;
    averageWatts?: number | null;
    hrZone1Time?: number | null;
    hrZone2Time?: number | null;
    hrZone3Time?: number | null;
    hrZone4Time?: number | null;
    hrZone5Time?: number | null;
    hrZone6Time?: number | null;
    hrZone7Time?: number | null;
}

// Use the same per-session contributions for DailyFitness and recorded totals.
// Keep derived values separate from stored measurements and power-only bike TSS.
export function activityLoad(a: LoadInput, settings?: { thresholdPace?: number | null; ftpWatts?: number | null } | null) {
    const trimp = a.trimp || calculateTrimpFromZones(
        a.hrZone1Time ?? null, a.hrZone2Time ?? null, a.hrZone3Time ?? null, a.hrZone4Time ?? null,
        a.hrZone5Time ?? null, a.hrZone6Time ?? null, a.hrZone7Time ?? null,
    ) || (a.movingTime / 60) * FALLBACK_TRIMP_PER_MINUTE;

    const runningTss = a.type === 'RUN' && a.distance > 0
        ? (a.runningTss && a.runningTss > 0 ? a.runningTss
            : calculateRunningTss(a.movingTime, a.distance, settings?.thresholdPace || 300))
        : 0;
    let bikeTss = 0;
    const ride = a.type === 'RIDE' || a.type === 'VIRTUAL_RIDE';
    if (ride) {
        const power = a.npWatts ?? a.weightedAverageWatts ?? a.averageWatts;
        const ftp = settings?.ftpWatts || 200;
        bikeTss = a.bikeTss && a.bikeTss > 0 ? a.bikeTss
            : power && power > 0 ? Math.round((a.movingTime * power * (power / ftp) / (ftp * 3600)) * 100)
                : trimp;
    }
    // A training tag or a title cannot change the sport recorded by the activity.
    const tss = resolveActivityEffectiveTss({ type: a.type, movingTime: a.movingTime }, runningTss, bikeTss, trimp);
    const estimated = ride ? !(a.bikeTss && a.bikeTss > 0) : !(a.type === 'RUN' && a.runningTss && a.runningTss > 0);
    return { trimp, runningTss, bikeTss, tss, estimated };
}
