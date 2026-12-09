/**
 * Running & multi-sport stream analytics:
 * - Running Pace:HR aerobic decoupling (Pa:HR) & running efficiency factor (m/min per bpm)
 * - Stream-derived per-km splits (since Prisma Split/Lap tables are unpopulated)
 * - Structured 1-to-1 workout comparison
 */

export interface ActivityStreamsData {
    time: number[];
    heartrate?: number[];
    velocity_smooth?: number[];
    altitude?: number[];
    cadence?: number[];
    watts?: number[];
    latlng?: [number, number][];
}

export interface RunningDecouplingResult {
    decouplingPct: number;
    /** Running Efficiency Factor in (meters/min) / bpm — distinct from cycling W/bpm */
    efficiencyFactor: number;
    firstHalfEf: number;
    secondHalfEf: number;
    firstHalfPaceSecPerKm: number;
    secondHalfPaceSecPerKm: number;
    firstHalfHr: number;
    secondHalfHr: number;
    /** Positive = slowed down in second half */
    paceDriftPct: number;
    /** Positive = HR rose in second half */
    hrDriftPct: number;
    movingDurationSec: number;
    hillyWarning: boolean;
}

export interface StreamSplit {
    km: number;
    distanceM: number;
    durationSec: number;
    paceSecPerKm: number;
    avgHr: number | null;
    maxHr: number | null;
    elevGainM: number;
    elevLossM: number;
    avgWatts: number | null;
    avgCadence: number | null;
}

export interface ActivityComparisonInput {
    id: string;
    name: string;
    type: string;
    startDate: Date | string;
    distance: number;
    movingTime: number;
    averageSpeed: number | null;
    gradeAdjustedSpeed?: number | null;
    averageHr: number | null;
    maxHr?: number | null;
    totalElevation: number | null;
    aerobicDecoupling?: number | null;
    efficiencyFactor?: number | null;
    trimp?: number | null;
    runningTss?: number | null;
    bikeTss?: number | null;
    averageWatts?: number | null;
    npWatts?: number | null;
    locationLabel?: string | null;
    hrZone1Time?: number | null;
    hrZone2Time?: number | null;
    hrZone3Time?: number | null;
    hrZone4Time?: number | null;
    hrZone5Time?: number | null;
    hrZone6Time?: number | null;
    hrZone7Time?: number | null;
    streams?: unknown;
}

export interface ActivityComparisonResult {
    activityA: {
        id: string;
        name: string;
        date: string;
        type: string;
        locationLabel: string | null;
        distanceKm: number;
        durationMin: number;
        avgPaceSecPerKm: number | null;
        avgPaceFormatted: string;
        avgSpeedKmh: number | null;
        avgHr: number | null;
        maxHr: number | null;
        elevGainM: number;
        aerobicDecoupling: number | null;
        efficiencyFactor: number | null;
        tss: number | null;
        hrZonePcts: number[] | null;
    };
    activityB: {
        id: string;
        name: string;
        date: string;
        type: string;
        locationLabel: string | null;
        distanceKm: number;
        durationMin: number;
        avgPaceSecPerKm: number | null;
        avgPaceFormatted: string;
        avgSpeedKmh: number | null;
        avgHr: number | null;
        maxHr: number | null;
        elevGainM: number;
        aerobicDecoupling: number | null;
        efficiencyFactor: number | null;
        tss: number | null;
        hrZonePcts: number[] | null;
    };
    deltas: {
        distanceKm: number;
        durationMin: number;
        /** Negative means A was faster than B */
        paceSecPerKm: number | null;
        /** Positive means A had higher HR than B */
        avgHrBpm: number | null;
        /** Positive means A had worse (higher) decoupling than B */
        decouplingPct: number | null;
        /** Positive means A had higher efficiency (faster/more power per bpm) */
        efficiencyPct: number | null;
        elevGainM: number;
    };
    splitComparisons: Array<{
        km: number;
        paceA: number;
        paceB: number;
        paceDeltaSec: number;
        hrA: number | null;
        hrB: number | null;
        hrDeltaBpm: number | null;
        elevGainA: number;
        elevGainB: number;
    }>;
    halfSplitDrift: {
        activityA: RunningDecouplingResult | null;
        activityB: RunningDecouplingResult | null;
    };
}

const MIN_MOVING_SPEED_MPS = 0.5;
const MIN_VALID_HR = 60;
const MAX_DT_SEC = 10;
const MIN_DECOUPLING_DURATION_SEC = 1200; // 20 minutes steady-state floor

export function formatPaceSecPerKm(secPerKm: number | null | undefined): string {
    if (!secPerKm || !Number.isFinite(secPerKm) || secPerKm <= 0) return 'N/A';
    const mins = Math.floor(secPerKm / 60);
    const secs = Math.round(secPerKm % 60);
    if (secs === 60) {
        return `${mins + 1}:00/km`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}/km`;
}

export function parseActivityStreams(raw: unknown): ActivityStreamsData | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.time) || obj.time.length < 2) return null;

    return {
        time: obj.time as number[],
        heartrate: Array.isArray(obj.heartrate) ? (obj.heartrate as number[]) : undefined,
        velocity_smooth: Array.isArray(obj.velocity_smooth) ? (obj.velocity_smooth as number[]) : undefined,
        altitude: Array.isArray(obj.altitude) ? (obj.altitude as number[]) : undefined,
        cadence: Array.isArray(obj.cadence) ? (obj.cadence as number[]) : undefined,
        watts: Array.isArray(obj.watts) ? (obj.watts as number[]) : undefined,
        latlng: Array.isArray(obj.latlng) ? (obj.latlng as [number, number][]) : undefined,
    };
}

/**
 * Calculate running Pace:HR aerobic decoupling (Pa:HR) from streams.
 *
 * Filters out stops/pauses (v < 0.5 m/s, hr < 60, dt > 10s), requires >= 20 min
 * of valid moving samples, splits into equal-duration first and second halves,
 * and computes ((EF1 - EF2) / EF1) * 100 where EF = (speed_m_per_min) / hr.
 */
export function calculateRunningAerobicDecoupling(
    rawStreams: unknown,
    opts?: { totalElevationM?: number | null; distanceM?: number | null; minDurationSec?: number }
): RunningDecouplingResult | null {
    const streams = parseActivityStreams(rawStreams);
    if (!streams?.velocity_smooth || !streams.heartrate) return null;

    const { time, velocity_smooth: vel, heartrate: hr } = streams;
    const len = Math.min(time.length, vel.length, hr.length);
    if (len < 60) return null;

    const validSamples: Array<{ dt: number; speed: number; hr: number }> = [];
    let totalMovingSec = 0;

    for (let i = 1; i < len; i++) {
        const dt = time[i] - time[i - 1];
        const v = vel[i];
        const h = hr[i];
        if (
            !Number.isFinite(dt) ||
            dt <= 0 ||
            dt > MAX_DT_SEC ||
            !Number.isFinite(v) ||
            v < MIN_MOVING_SPEED_MPS ||
            !Number.isFinite(h) ||
            h < MIN_VALID_HR
        ) {
            continue;
        }
        validSamples.push({ dt, speed: v, hr: h });
        totalMovingSec += dt;
    }

    const minDur = opts?.minDurationSec ?? MIN_DECOUPLING_DURATION_SEC;
    if (totalMovingSec < minDur || validSamples.length < 60) {
        return null;
    }

    const halfTargetSec = totalMovingSec / 2;
    let accumSec = 0;

    let h1Time = 0;
    let h1Dist = 0;
    let h1HrSum = 0;

    let h2Time = 0;
    let h2Dist = 0;
    let h2HrSum = 0;

    for (const s of validSamples) {
        if (accumSec + s.dt <= halfTargetSec) {
            h1Time += s.dt;
            h1Dist += s.speed * s.dt;
            h1HrSum += s.hr * s.dt;
        } else if (accumSec >= halfTargetSec) {
            h2Time += s.dt;
            h2Dist += s.speed * s.dt;
            h2HrSum += s.hr * s.dt;
        } else {
            // Split sample straddling the midpoint
            const firstPart = halfTargetSec - accumSec;
            const secondPart = s.dt - firstPart;
            h1Time += firstPart;
            h1Dist += s.speed * firstPart;
            h1HrSum += s.hr * firstPart;
            h2Time += secondPart;
            h2Dist += s.speed * secondPart;
            h2HrSum += s.hr * secondPart;
        }
        accumSec += s.dt;
    }

    if (h1Time <= 0 || h2Time <= 0 || h1Dist <= 0 || h2Dist <= 0) return null;

    const v1 = h1Dist / h1Time; // m/s
    const v2 = h2Dist / h2Time; // m/s
    const hr1 = h1HrSum / h1Time;
    const hr2 = h2HrSum / h2Time;
    const vAll = (h1Dist + h2Dist) / (h1Time + h2Time);
    const hrAll = (h1HrSum + h2HrSum) / (h1Time + h2Time);

    if (hr1 <= 0 || hr2 <= 0 || hrAll <= 0 || v1 <= 0 || v2 <= 0) return null;

    const ef1 = (v1 * 60) / hr1; // (m/min) / bpm
    const ef2 = (v2 * 60) / hr2;
    const efAll = (vAll * 60) / hrAll;

    const decouplingPct = ((ef1 - ef2) / ef1) * 100;
    const pace1 = 1000 / v1;
    const pace2 = 1000 / v2;
    const paceDriftPct = ((pace2 - pace1) / pace1) * 100;
    const hrDriftPct = ((hr2 - hr1) / hr1) * 100;

    const totalDistM = opts?.distanceM ?? h1Dist + h2Dist;
    const elevPerKm =
        opts?.totalElevationM && totalDistM > 0
            ? opts.totalElevationM / (totalDistM / 1000)
            : 0;

    return {
        decouplingPct: Math.round(decouplingPct * 10) / 10,
        efficiencyFactor: Math.round(efAll * 100) / 100,
        firstHalfEf: Math.round(ef1 * 100) / 100,
        secondHalfEf: Math.round(ef2 * 100) / 100,
        firstHalfPaceSecPerKm: Math.round(pace1),
        secondHalfPaceSecPerKm: Math.round(pace2),
        firstHalfHr: Math.round(hr1),
        secondHalfHr: Math.round(hr2),
        paceDriftPct: Math.round(paceDriftPct * 10) / 10,
        hrDriftPct: Math.round(hrDriftPct * 10) / 10,
        movingDurationSec: Math.round(totalMovingSec),
        hillyWarning: elevPerKm > 15,
    };
}

/**
 * Compute per-split (default 1000m) telemetry directly from Activity.streams.
 */
export function computeStreamSplits(
    rawStreams: unknown,
    splitMeters: number = 1000,
    maxSplits: number = 45
): StreamSplit[] {
    const streams = parseActivityStreams(rawStreams);
    if (!streams?.velocity_smooth) return [];

    const { time, velocity_smooth: vel, heartrate: hr, altitude: alt, watts, cadence } = streams;
    const len = Math.min(time.length, vel.length);
    if (len < 2) return [];

    // Estimate total distance so very long rides automatically bucket into 2km/5km splits
    let estTotalDist = 0;
    for (let i = 1; i < len; i++) {
        const dt = time[i] - time[i - 1];
        const v = vel[i];
        if (dt > 0 && dt <= MAX_DT_SEC && Number.isFinite(v) && v > 0) {
            estTotalDist += v * dt;
        }
    }
    let effectiveSplitM = splitMeters;
    if (estTotalDist / effectiveSplitM > maxSplits) {
        const kmStep = Math.ceil(estTotalDist / (maxSplits * 1000));
        effectiveSplitM = kmStep * 1000;
    }

    const splits: StreamSplit[] = [];
    let splitIndex = 1;
    let distAcc = 0;
    let timeAcc = 0;
    let hrSum = 0;
    let hrTime = 0;
    let hrMax = 0;
    let elevGain = 0;
    let elevLoss = 0;
    let wattsSum = 0;
    let wattsTime = 0;
    let cadSum = 0;
    let cadTime = 0;

    const flushSplit = () => {
        if (distAcc < 100 || timeAcc <= 0) return;
        const avgSpeed = distAcc / timeAcc;
        const paceSecPerKm = avgSpeed > 0 ? Math.round(1000 / avgSpeed) : 0;
        splits.push({
            km: Math.round((splitIndex * (effectiveSplitM / 1000)) * 10) / 10,
            distanceM: Math.round(distAcc),
            durationSec: Math.round(timeAcc),
            paceSecPerKm,
            avgHr: hrTime > 0 ? Math.round(hrSum / hrTime) : null,
            maxHr: hrMax > 0 ? Math.round(hrMax) : null,
            elevGainM: Math.round(elevGain),
            elevLossM: Math.round(elevLoss),
            avgWatts: wattsTime > 0 ? Math.round(wattsSum / wattsTime) : null,
            avgCadence: cadTime > 0 ? Math.round(cadSum / cadTime) : null,
        });
        splitIndex++;
        distAcc = 0;
        timeAcc = 0;
        hrSum = 0;
        hrTime = 0;
        hrMax = 0;
        elevGain = 0;
        elevLoss = 0;
        wattsSum = 0;
        wattsTime = 0;
        cadSum = 0;
        cadTime = 0;
    };

    for (let i = 1; i < len; i++) {
        const dt = time[i] - time[i - 1];
        const v = vel[i];
        if (!Number.isFinite(dt) || dt <= 0 || dt > MAX_DT_SEC || !Number.isFinite(v) || v < 0.2) {
            continue;
        }
        const dDist = v * dt;
        distAcc += dDist;
        timeAcc += dt;

        if (hr && i < hr.length && Number.isFinite(hr[i]) && hr[i] >= 40) {
            hrSum += hr[i] * dt;
            hrTime += dt;
            if (hr[i] > hrMax) hrMax = hr[i];
        }
        if (alt && i < alt.length && i - 1 < alt.length && Number.isFinite(alt[i]) && Number.isFinite(alt[i - 1])) {
            const dAlt = alt[i] - alt[i - 1];
            if (dAlt > 0.3) elevGain += dAlt;
            else if (dAlt < -0.3) elevLoss += Math.abs(dAlt);
        }
        if (watts && i < watts.length && Number.isFinite(watts[i]) && watts[i] > 0) {
            wattsSum += watts[i] * dt;
            wattsTime += dt;
        }
        if (cadence && i < cadence.length && Number.isFinite(cadence[i]) && cadence[i] > 0) {
            cadSum += cadence[i] * dt;
            cadTime += dt;
        }

        if (distAcc >= effectiveSplitM) {
            flushSplit();
        }
    }

    if (distAcc >= 250) {
        flushSplit();
    }

    return splits;
}

function computeHrZonePcts(act: ActivityComparisonInput): number[] | null {
    const zones = [
        act.hrZone1Time ?? 0,
        act.hrZone2Time ?? 0,
        act.hrZone3Time ?? 0,
        act.hrZone4Time ?? 0,
        act.hrZone5Time ?? 0,
        act.hrZone6Time ?? 0,
        act.hrZone7Time ?? 0,
    ];
    const total = zones.reduce((a, b) => a + b, 0);
    if (total <= 0) return null;
    return zones.map((z) => Math.round((z / total) * 100));
}

function summarizeActivity(
    act: ActivityComparisonInput,
    decouplingInfo: RunningDecouplingResult | null
) {
    const distKm = Math.round((act.distance / 1000) * 100) / 100;
    const durMin = Math.round((act.movingTime / 60) * 10) / 10;
    const avgSpeedMps =
        act.averageSpeed && act.averageSpeed > 0
            ? act.averageSpeed
            : act.movingTime > 0
                ? act.distance / act.movingTime
                : null;
    const avgPaceSecPerKm = avgSpeedMps && avgSpeedMps > 0 ? Math.round(1000 / avgSpeedMps) : null;
    const avgSpeedKmh = avgSpeedMps ? Math.round(avgSpeedMps * 3.6 * 10) / 10 : null;
    const decoupling = act.aerobicDecoupling ?? decouplingInfo?.decouplingPct ?? null;
    const ef = act.efficiencyFactor ?? decouplingInfo?.efficiencyFactor ?? null;
    const isRide = act.type === 'RIDE' || act.type === 'VIRTUAL_RIDE';
    const tss = isRide ? (act.bikeTss ?? act.trimp ?? null) : (act.runningTss ?? act.trimp ?? null);

    return {
        id: act.id,
        name: act.name,
        date: typeof act.startDate === 'string' ? act.startDate.slice(0, 10) : act.startDate.toISOString().slice(0, 10),
        type: act.type,
        locationLabel: act.locationLabel ?? null,
        distanceKm: distKm,
        durationMin: durMin,
        avgPaceSecPerKm,
        avgPaceFormatted: formatPaceSecPerKm(avgPaceSecPerKm),
        avgSpeedKmh,
        avgHr: act.averageHr ? Math.round(act.averageHr) : null,
        maxHr: act.maxHr ? Math.round(act.maxHr) : null,
        elevGainM: Math.round(act.totalElevation ?? 0),
        aerobicDecoupling: decoupling !== null ? Math.round(decoupling * 10) / 10 : null,
        efficiencyFactor: ef !== null ? Math.round(ef * 100) / 100 : null,
        tss: tss !== null ? Math.round(tss) : null,
        hrZonePcts: computeHrZonePcts(act),
    };
}

/**
 * Structured 1-to-1 workout comparison (KPI deltas, efficiency shift, decoupling delta,
 * HR zone shift, and aligned per-km split diffs).
 */
export function compareTwoActivities(
    actA: ActivityComparisonInput,
    actB: ActivityComparisonInput
): ActivityComparisonResult {
    const isRideA = actA.type === 'RIDE' || actA.type === 'VIRTUAL_RIDE';
    const isRideB = actB.type === 'RIDE' || actB.type === 'VIRTUAL_RIDE';

    const driftA = !isRideA
        ? calculateRunningAerobicDecoupling(actA.streams, {
              totalElevationM: actA.totalElevation,
              distanceM: actA.distance,
          })
        : null;
    const driftB = !isRideB
        ? calculateRunningAerobicDecoupling(actB.streams, {
              totalElevationM: actB.totalElevation,
              distanceM: actB.distance,
          })
        : null;

    const sumA = summarizeActivity(actA, driftA);
    const sumB = summarizeActivity(actB, driftB);

    const maxDistM = Math.max(actA.distance || 0, actB.distance || 0);
    const sharedSplitM = maxDistM > 30000 ? Math.ceil(maxDistM / 30 / 1000) * 1000 : 1000;
    const splitsA = computeStreamSplits(actA.streams, sharedSplitM, 30);
    const splitsB = computeStreamSplits(actB.streams, sharedSplitM, 30);
    const alignedCount = Math.min(splitsA.length, splitsB.length);

    const splitComparisons: ActivityComparisonResult['splitComparisons'] = [];
    for (let i = 0; i < alignedCount; i++) {
        const sA = splitsA[i];
        const sB = splitsB[i];
        splitComparisons.push({
            km: sA.km,
            paceA: sA.paceSecPerKm,
            paceB: sB.paceSecPerKm,
            paceDeltaSec: sA.paceSecPerKm - sB.paceSecPerKm,
            hrA: sA.avgHr,
            hrB: sB.avgHr,
            hrDeltaBpm: sA.avgHr !== null && sB.avgHr !== null ? sA.avgHr - sB.avgHr : null,
            elevGainA: sA.elevGainM,
            elevGainB: sB.elevGainM,
        });
    }

    const sameSportFamily = isRideA === isRideB;

    const efficiencyPct =
        sameSportFamily &&
        sumA.efficiencyFactor !== null &&
        sumB.efficiencyFactor !== null &&
        sumB.efficiencyFactor > 0
            ? Math.round(((sumA.efficiencyFactor - sumB.efficiencyFactor) / sumB.efficiencyFactor) * 1000) / 10
            : null;

    return {
        activityA: sumA,
        activityB: sumB,
        deltas: {
            distanceKm: Math.round((sumA.distanceKm - sumB.distanceKm) * 100) / 100,
            durationMin: Math.round((sumA.durationMin - sumB.durationMin) * 10) / 10,
            paceSecPerKm:
                sumA.avgPaceSecPerKm !== null && sumB.avgPaceSecPerKm !== null
                    ? sumA.avgPaceSecPerKm - sumB.avgPaceSecPerKm
                    : null,
            avgHrBpm:
                sumA.avgHr !== null && sumB.avgHr !== null
                    ? sumA.avgHr - sumB.avgHr
                    : null,
            decouplingPct:
                sumA.aerobicDecoupling !== null && sumB.aerobicDecoupling !== null
                    ? Math.round((sumA.aerobicDecoupling - sumB.aerobicDecoupling) * 10) / 10
                    : null,
            efficiencyPct,
            elevGainM: sumA.elevGainM - sumB.elevGainM,
        },
        splitComparisons,
        halfSplitDrift: {
            activityA: driftA,
            activityB: driftB,
        },
    };
}
