/**
 * Fitness Tracking using Banister's Impulse-Response Model
 * 
 * CTL (Chronic Training Load) - 42-day exponentially weighted average
 * ATL (Acute Training Load) - 7-day exponentially weighted average
 * TSB (Training Stress Balance) = CTL - ATL (Form/Freshness)
 * 
 * Cross-Training Logic:
 * - VirtualRide/Ride: Contributes to CTL (aerobic base) via TRIMP
 * - Running Stress Score (rTSS): Only from Run activities
 */

export interface DailyLoad {
    date: Date;
    trimp: number;          // Total TRIMP (all activities)
    runningTss: number;     // Running-specific TSS
    activityTypes: string[];
}

export interface FitnessMetrics {
    ctl: number;        // Chronic Training Load (fitness)
    atl: number;        // Acute Training Load (fatigue)
    tsb: number;        // Training Stress Balance (form)
    ctlRunning: number; // Running-only CTL
}

export interface FitnessHistory {
    date: Date;
    metrics: FitnessMetrics;
}

// Time constants (in days)
export const CTL_TIME_CONSTANT = 42;
export const ATL_TIME_CONSTANT = 7;

/**
 * Calculate exponential decay factor
 * decay = e^(-1/timeConstant)
 */
export function calculateDecayFactor(timeConstant: number): number {
    return Math.exp(-1 / timeConstant);
}

/**
 * Advance an exponentially weighted moving average (EWMA) by one day.
 */
export function stepEwma(
    previous: number,
    dailyLoad: number,
    timeConstant: number = CTL_TIME_CONSTANT
): number {
    const decay = calculateDecayFactor(timeConstant);
    return previous * decay + dailyLoad * (1 - decay);
}

/**
 * Apply multi-day zero-load exponential decay to an EWMA value.
 */
export function decayEwma(
    previous: number,
    gapDays: number,
    timeConstant: number = CTL_TIME_CONSTANT
): number {
    if (gapDays <= 0) return previous;
    return previous * Math.pow(calculateDecayFactor(timeConstant), gapDays);
}

/**
 * Advance a Banister PMC state (CTL, ATL, TSB) by one day for a given daily load.
 */
export function stepPmcState(
    state: { ctl: number; atl: number },
    dailyLoad: number,
    opts?: { ctlDays?: number; atlDays?: number }
): { ctl: number; atl: number; tsb: number } {
    const ctl = stepEwma(state.ctl, dailyLoad, opts?.ctlDays ?? CTL_TIME_CONSTANT);
    const atl = stepEwma(state.atl, dailyLoad, opts?.atlDays ?? ATL_TIME_CONSTANT);
    return { ctl, atl, tsb: ctl - atl };
}

/**
 * Calculate fitness metrics for a series of daily loads
 * Uses exponentially weighted moving average
 */
export function calculateFitnessHistory(
    dailyLoads: DailyLoad[],
    initialCtl: number = 0,
    initialAtl: number = 0,
    initialCtlRunning: number = 0,
    startDate?: Date
): FitnessHistory[] {
    // Only return empty if NO activities AND no explicit start date
    // When startDate is provided, we need to calculate decay even with no activities
    if (dailyLoads.length === 0 && !startDate) return [];

    let ctl = initialCtl;
    let atl = initialAtl;
    let ctlRunning = initialCtlRunning;

    const history: FitnessHistory[] = [];

    // Create a map for easy lookup
    const loadMap = new Map<string, Pick<DailyLoad, 'trimp' | 'runningTss'>>();
    dailyLoads.forEach(l => {
        const dateKey = new Date(l.date).toISOString().split('T')[0];
        const previous = loadMap.get(dateKey);
        loadMap.set(dateKey, {
            trimp: (previous?.trimp ?? 0) + l.trimp,
            runningTss: (previous?.runningTss ?? 0) + l.runningTss,
        });
    });

    // Determine range
    // If startDate is provided (e.g. for incremental updates), use it.
    // Otherwise derive from first activity.
    let minDate: Date;

    if (startDate) {
        minDate = new Date(startDate);
    } else {
        const timestamps = dailyLoads.map(d => new Date(d.date).getTime());
        minDate = timestamps.length > 0 ? new Date(Math.min(...timestamps)) : new Date();
    }

    const now = new Date();

    // Normalize bounds to UTC midnight and step via setUTCDate so DST transitions
    // never duplicate or skip a calendar day.
    const startUtc = new Date(Date.UTC(minDate.getUTCFullYear(), minDate.getUTCMonth(), minDate.getUTCDate()));
    const endUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    // Iterate from start date to today
    for (let d = new Date(startUtc); d <= endUtc; d.setUTCDate(d.getUTCDate() + 1)) {
        const dateKey = d.toISOString().split('T')[0];
        const dayLoad = loadMap.get(dateKey);

        const trimp = dayLoad?.trimp || 0;
        const runningTss = dayLoad?.runningTss || 0;

        // Update CTL & ATL (total TRIMP from all activities)
        const nextPmc = stepPmcState({ ctl, atl }, trimp);
        ctl = nextPmc.ctl;
        atl = nextPmc.atl;
        const tsb = nextPmc.tsb;

        // Update Running-only CTL
        ctlRunning = stepEwma(ctlRunning, runningTss, CTL_TIME_CONSTANT);

        history.push({
            date: new Date(d),
            metrics: {
                ctl: Math.round(ctl * 10) / 10,
                atl: Math.round(atl * 10) / 10,
                tsb: Math.round(tsb * 10) / 10,
                ctlRunning: Math.round(ctlRunning * 10) / 10,
            },
        });
    }

    return history;
}

/**
 * Calculate current fitness metrics from activity history
 */
export function calculateCurrentFitness(dailyLoads: DailyLoad[]): FitnessMetrics {
    const history = calculateFitnessHistory(dailyLoads);

    if (history.length === 0) {
        return { ctl: 0, atl: 0, tsb: 0, ctlRunning: 0 };
    }

    return history[history.length - 1].metrics;
}

/**
 * Calculate Running Training Stress Score (rTSS)
 * Based on intensity factor (IF) and normalized graded pace (NGP)
 * 
 * Simplified formula: rTSS = (duration_hours × IF² × 100)
 * Where IF = threshold_pace / actual_pace
 */
export function calculateRunningTss(
    durationSeconds: number,
    distanceMeters: number,
    thresholdPaceSecPerKm: number
): number {
    if (![distanceMeters, durationSeconds, thresholdPaceSecPerKm].every(v => Number.isFinite(v) && v > 0)) return 0;

    // Calculate actual pace in sec/km
    const actualPace = (durationSeconds / distanceMeters) * 1000;

    // Intensity Factor = threshold_pace / actual_pace
    // (lower pace = faster = higher IF)
    const intensityFactor = thresholdPaceSecPerKm / actualPace;

    // Clamp IF to reasonable range
    const clampedIF = Math.max(0.5, Math.min(1.5, intensityFactor));

    // rTSS = duration_hours × IF² × 100
    const durationHours = durationSeconds / 3600;
    const tss = durationHours * Math.pow(clampedIF, 2) * 100;

    return Math.round(tss * 10) / 10;
}

/**
 * Determine activity contribution to training load
 * Cross-training (cycling) contributes to aerobic CTL but NOT to running stress
 */
export interface ActivityContribution {
    contributesToCtl: boolean;
    contributesToRunningTss: boolean;
    activityCategory: 'running' | 'cycling' | 'cross-training' | 'other';
}

export function getActivityContribution(activityType: string): ActivityContribution {
    const type = activityType.toUpperCase();

    // Running activities
    if (type === 'RUN') {
        return {
            contributesToCtl: true,
            contributesToRunningTss: true,
            activityCategory: 'running',
        };
    }

    // Cycling activities (indoor and outdoor)
    if (type === 'RIDE' || type === 'VIRTUAL_RIDE' || type === 'CYCLING' || type === 'INDOOR_CYCLING') {
        return {
            contributesToCtl: true,
            contributesToRunningTss: false, // Key: cycling doesn't add running stress
            activityCategory: 'cycling',
        };
    }

    // Other cross-training
    if (type === 'SWIM' || type === 'ROWING' || type === 'ELLIPTICAL' || type === 'STAIR_STEPPER') {
        return {
            contributesToCtl: true,
            contributesToRunningTss: false,
            activityCategory: 'cross-training',
        };
    }

    // Walking, hiking - light activity
    if (type === 'WALK' || type === 'HIKE') {
        return {
            contributesToCtl: true,
            contributesToRunningTss: false,
            activityCategory: 'other',
        };
    }

    return {
        contributesToCtl: false,
        contributesToRunningTss: false,
        activityCategory: 'other',
    };
}

export const TSB_ZONES = {
    PEAKED_MIN: 25,
    FRESH_MIN: 5,
    MAINTENANCE_MIN: -10,
    OPTIMAL_BUILD_MIN: -30,
} as const;

export function getRampRateSeverity(ramp7d: number): 'normal' | 'caution' | 'high' {
    if (ramp7d > 10) return 'high';
    if (ramp7d > 7) return 'caution';
    return 'normal';
}

/**
 * Interpret TSB (Training Stress Balance) value
 */
export function interpretTsb(tsb: number): {
    status: 'peaked' | 'fresh' | 'neutral' | 'fatigued' | 'very_fatigued';
    description: string;
    color: string;
} {
    if (tsb >= TSB_ZONES.PEAKED_MIN) {
        return {
            status: 'peaked',
            description: 'Peaked - Ready to race!',
            color: 'text-positive',
        };
    }
    if (tsb >= TSB_ZONES.FRESH_MIN) {
        return {
            status: 'fresh',
            description: 'Fresh - Good form',
            color: 'text-positive',
        };
    }
    if (tsb >= TSB_ZONES.MAINTENANCE_MIN) {
        return {
            status: 'neutral',
            description: 'Optimal training zone',
            color: 'text-workout-tempo',
        };
    }
    if (tsb >= TSB_ZONES.OPTIMAL_BUILD_MIN) {
        return {
            status: 'fatigued',
            description: 'Fatigued - Monitor recovery',
            color: 'text-accent-orange-text',
        };
    }
    return {
        status: 'very_fatigued',
        description: 'Very fatigued - Risk of overtraining',
        color: 'text-negative',
    };
}
