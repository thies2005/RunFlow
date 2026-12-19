/**
 * Runalyze-style metrics: Effective VO2max and Marathon Shape
 * Based on the Runalyze methodology for predicting race performance
 */

import { predictRaceTime, type RaceDistance } from './vdot';
import { calculateShapePenalty } from './calibration';
import { DAY_MS } from '@/lib/constants';

// ============================================
// Constants (extracted magic numbers)
// ============================================

/** Minimum activity distance in meters for inclusion in VO2max calculations */
const MIN_DISTANCE_FOR_CALCULATION = 3000; // 3km

/** Minimum activity duration in seconds for inclusion in calculations */
const MIN_DURATION_FOR_CALCULATION = 720; // 12 minutes

/** Minimum Heart Rate percentage (of maxHR) for inclusion in VO2max calculation */
const MIN_HR_PERCENT_FOR_CALCULATION = 0.60;

const VO2MAX_DECAY_HALF_LIFE_DAYS = 30;
const VO2MAX_MIN_ACTIVITIES_FOR_MEDIAN = 5;
const VO2MAX_MAX_LOOKBACK_DAYS = 120;
const VO2MAX_OUTLIER_SIGMA = 1.5;

/**
 * Activity data needed for calculations
 */
export type ActivityForShape = {
    startDate: string | Date;
    distance: number;
    movingTime: number;
    averageHr?: number | null;
    hasHeartrate: boolean;
    type?: string;
    hrZone1Time?: number | null;
    hrZone2Time?: number | null;
    hrZone3Time?: number | null;
    hrZone4Time?: number | null;
    hrZone5Time?: number | null;
    hrZone6Time?: number | null;
    hrZone7Time?: number | null;
};

/**
 * Calculate Effective VO2max from a single run
 * Uses pace and heart rate to estimate VO2max accounting for running economy
 * 
 * Formula sources:
 * - Oxygen cost: Daniels/Gilbert formula
 * - %VO2max from %HRmax: Swain equation (Swain et al., 1994)
 *
 * NOTE (two-metric architecture): this HR-based estimate is ONLY the
 * 'Aerobic Fitness (VO2max)' trend indicator. It must never feed plan
 * creation, workout paces or race projections — those are driven by the
 * performance-based VDOT (see effectiveVdot.ts bestEffortVdot).
 * 
 * @param distanceMeters - Distance in meters
 * @param timeSeconds - Time in seconds
 * @param avgHR - Average heart rate during run
 * @param maxHR - Athlete's maximum heart rate
 * @returns Effective VO2max estimate
 */
export function calculateEffectiveVO2max(
    distanceMeters: number,
    timeSeconds: number,
    avgHR: number,
    maxHR: number
): number {
    // Sanitize inputs: discard very short runs or low intensity efforts
    if (
        ![timeSeconds, distanceMeters, avgHR, maxHR].every(Number.isFinite) ||
        timeSeconds < MIN_DURATION_FOR_CALCULATION ||
        distanceMeters < MIN_DISTANCE_FOR_CALCULATION ||
        avgHR <= 0 ||
        maxHR <= 0
    ) {
        return 0;
    }

    const hrPercent = avgHR / maxHR;
    if (hrPercent < MIN_HR_PERCENT_FOR_CALCULATION) {
        return 0;
    }

    const timeMinutes = timeSeconds / 60;
    const velocity = distanceMeters / timeMinutes; // m/min

    // Oxygen cost at this velocity (Daniels/Gilbert formula)
    // VO2 = -4.60 + 0.182258 * v + 0.000104 * v^2
    const vo2Cost = -4.60 + 0.182258 * velocity + 0.000104 * Math.pow(velocity, 2);

    // Normalized Runalyze exponential %HRmax -> %VO2max relation blended with Swain.
    // The exponential is normalized to ~1.0 at 100% HRmax (the previous
    // 0.64*e^... + 0.26*hr coefficients only summed to 0.90 there, which
    // under-predicted %VO2max on sub-threshold runs by ~10% and inflated
    // every HR-based VO2max estimate accordingly).
    const expPctVo2 = Math.exp((hrPercent - 1.00466) / 0.68725);
    const swainPctVo2 = 1.45 * hrPercent - 0.45;
    const rawPctVo2 = hrPercent < 0.85 ? (0.65 * expPctVo2 + 0.35 * swainPctVo2) : swainPctVo2;
    const percentVO2max = Math.min(1.0, Math.max(0, rawPctVo2));

    // Guard: prevent division by zero or near-zero
    if (percentVO2max <= 0.01) {
        return 0;
    }

    // Effective VO2max = VO2 cost / %VO2max
    const effectiveVO2max = vo2Cost / percentVO2max;

    // Cap at 85 (Elite/World Class) to filter invalid GPS/HR data
    return Math.min(85, Math.max(0, Math.round(effectiveVO2max * 10) / 10));
}

/**
 * Calculate General Aerobic Score from cross-training activities
 * Sums time in Z2-Z4 from non-running activities (cycling, swimming, etc.)
 * 
 * @param activities - Array of cross-training activities with zone data
 * @param lookbackDays - Days to look back (default 90)
 * @returns Score normalized to 0-100 (target: ~300 min/week aerobic work)
 */
export function calculateGeneralAerobicScore(
    activities: ActivityForShape[],
    lookbackDays: number = 90,
    now: Date = new Date(),
): { score: number; totalMinutes: number; activityTypes: string[] } {
    const cutoffDate = new Date(now.getTime() - lookbackDays * DAY_MS);

    // Filter to non-running activities within the lookback period
    const runningTypes = ['RUN', 'VIRTUAL_RUN', 'TRAIL_RUN'];
    const relevantActivities = activities.filter(a => {
        const activityDate = new Date(a.startDate);
        const type = a.type?.toUpperCase() || '';
        return activityDate >= cutoffDate && activityDate <= now && !runningTypes.includes(type);
    });

    // Sum Z2, Z3, Z4 time (in seconds) - aerobic training zones
    let totalZoneSeconds = 0;
    const activityTypesSet = new Set<string>();

    relevantActivities.forEach(a => {
        // Use all zones for total aerobic volume
        const z1 = a.hrZone1Time || 0;
        const z2 = a.hrZone2Time || 0;
        const z3 = a.hrZone3Time || 0;
        const z4 = a.hrZone4Time || 0;
        const z5 = a.hrZone5Time || 0;
        const z6 = a.hrZone6Time || 0;
        const z7 = a.hrZone7Time || 0;

        const zoneSum = z1 + z2 + z3 + z4 + z5 + z6 + z7;

        // If we have zone data, use it. Otherwise fallback to movingTime (e.g. Swimming without HR)
        if (zoneSum > 0) {
            totalZoneSeconds += zoneSum;
        } else {
            totalZoneSeconds += a.movingTime;
        }

        if (a.type) activityTypesSet.add(a.type);
    });

    const totalMinutes = totalZoneSeconds / 60;
    const weeksInPeriod = lookbackDays / 7;
    const avgWeeklyMinutes = totalMinutes / weeksInPeriod;

    // Target: 300 min/week of aerobic cross-training = 100%
    // This represents ~5 hours/week which is a substantial cross-training load
    const targetWeeklyMinutes = 300;
    const score = Math.min(100, (avgWeeklyMinutes / targetWeeklyMinutes) * 100);

    return {
        score: Math.round(score),
        totalMinutes: Math.round(totalMinutes),
        activityTypes: Array.from(activityTypesSet)
    };
}

/**
 * Calculate Marathon Shape percentage
 * Combines weekly mileage (50%), long run points (25%), and cross-training (25%)
 * When no cross-training is provided, falls back to original 66.7% / 33.3% split
 * 
 * @param runActivities - Array of running activities from last 6 months
 * @param effectiveVO2max - Current effective VO2max
 * @param crossTrainingActivities - Optional array of cross-training activities with zone data
 * @param crossTrainingCoefficient - Coefficient for cross-training contribution (default 0.5)
 * @returns Shape percentage (capped at 100%)
 */
export function calculateMarathonShape(
    runActivities: ActivityForShape[],
    effectiveVO2max: number,
    crossTrainingActivities?: ActivityForShape[],
    crossTrainingCoefficient: number = 0.5,
    now: Date = new Date(),
): { shape: number; mileageScore: number; longRunScore: number; crossTrainingScore: number; details: ShapeDetails } {
    if (!runActivities.length || effectiveVO2max <= 0) {
        return {
            shape: 0,
            mileageScore: 0,
            longRunScore: 0,
            crossTrainingScore: 0,
            details: { avgWeeklyKm: 0, targetWeeklyKm: 0, longRunPoints: 0, targetPoints: 10, crossTrainingMinutes: 0 }
        };
    }

    const nowTime = now.getTime();
    const sixMonthsAgoTime = nowTime - 182 * DAY_MS;
    const tenWeeksAgoTime = nowTime - 70 * DAY_MS;

    // Pre-calculate timestamps for efficient filtering and calculation
    // This avoids parsing dates repeatedly inside loops
    const runActivitiesWithTimestamp = runActivities.map(a => ({
        ...a,
        timestamp: new Date(a.startDate).getTime()
    }));

    // Filter activities
    const last6Months = runActivitiesWithTimestamp.filter(a => a.timestamp >= sixMonthsAgoTime && a.timestamp <= nowTime);
    const last10Weeks = last6Months.filter(a => a.timestamp >= tenWeeksAgoTime);

    // === MILEAGE COMPONENT (66.7%) ===
    // Target: VO2max value in km per week (e.g., VO2max 50 → 50 km/week)
    const targetWeeklyKm = effectiveVO2max;

    // Calculate average weekly distance over 6 months (26 weeks)
    const totalDistanceKm = last6Months.reduce((sum, a) => sum + a.distance / 1000, 0);
    const weeksInPeriod = 26;
    const avgWeeklyKm = totalDistanceKm / weeksInPeriod;

    // Mileage score as percentage of target (strictly capped at 100% so mileage cannot mask missing long runs)
    const mileageScore = Math.min(100, (avgWeeklyKm / targetWeeklyKm) * 100);

    // === LONG RUN COMPONENT (33.3%) ===
    // Score runs >= 15km, need 10 points total
    const longRuns = last10Weeks.filter(a => a.distance >= 15000);

    let longRunPoints = 0;
    longRuns.forEach(run => {
        const distKm = run.distance / 1000;
        const daysAgo = (nowTime - run.timestamp) / DAY_MS;

        // Base: ~0.4 points at 15km, ~1.5 at 25km, ~2.6 at 32km
        const basePoints = Math.pow((distKm - 14) / 10, 1.5) * 0.75 + 0.35;

        // Time decay: ~3.5% per day (~20-day half-life)
        const decayFactor = Math.pow(0.965, daysAgo);

        longRunPoints += basePoints * decayFactor;
    });

    const targetPoints = 10;
    const longRunScore = Math.min(100, (longRunPoints / targetPoints) * 100);

    // === CROSS-TRAINING COMPONENT ===
    // Calculate aerobic contribution from non-running activities
    let crossTrainingScore = 0;
    let crossTrainingMinutes = 0;
    if (crossTrainingActivities && crossTrainingActivities.length > 0) {
        const aerobicResult = calculateGeneralAerobicScore(crossTrainingActivities, 90, now);
        crossTrainingScore = aerobicResult.score;
        crossTrainingMinutes = aerobicResult.totalMinutes;
    }

    // === COMBINED SHAPE ===
    // With cross-training: 50% mileage + 25% long runs + 25% cross-training (with coefficient)
    // Without cross-training: 66.7% mileage + 33.3% long runs (original behavior)
    let shape: number;
    if (crossTrainingActivities && crossTrainingActivities.length > 0) {
        // Apply coefficient to cross-training contribution
        const effectiveCrossTraining = crossTrainingScore * crossTrainingCoefficient;
        // New weighted formula: Run volume (50%) + Long runs (25%) + Cross-training (25%)
        shape = (mileageScore * 0.50) + (longRunScore * 0.25) + (effectiveCrossTraining * 0.25);
    } else {
        // Original formula when no cross-training data available
        shape = (mileageScore * 2 / 3) + (longRunScore * 1 / 3);
    }

    // Cap at 100%
    shape = Math.min(100, Math.round(shape));

    return {
        shape,
        mileageScore: Math.round(mileageScore),
        longRunScore: Math.round(longRunScore),
        crossTrainingScore: Math.round(crossTrainingScore),
        details: {
            avgWeeklyKm: Math.round(avgWeeklyKm * 10) / 10,
            targetWeeklyKm: Math.round(targetWeeklyKm),
            longRunPoints: Math.round(longRunPoints * 10) / 10,
            targetPoints,
            crossTrainingMinutes: Math.round(crossTrainingMinutes)
        }
    };
}

export type ShapeDetails = {
    avgWeeklyKm: number;
    targetWeeklyKm: number;
    longRunPoints: number;
    targetPoints: number;
    crossTrainingMinutes?: number;
};

/**
 * Calculate predicted marathon time adjusted by shape and calibration
 * Predicted is ALWAYS >= Optimal (low shape = slower prediction)
 * 
 * @param effectiveVO2max - Current VO2max
 * @param shapePercent - Marathon shape percentage (0-100+)
 * @param calibrationFactor - Adjusts shape effect (1.0 = normal, >1 = more conservative)
 */
export function calculatePredictedTimes(
    effectiveVO2max: number,
    shapePercent: number,
    calibrationFactor: number = 1.0
): { optimal: number; predicted: number } {
    if (effectiveVO2max <= 0) {
        return { optimal: 0, predicted: 0 };
    }

    // Optimal time is based purely on VO2max (your ceiling)
    const optimalSeconds = predictRaceTime(effectiveVO2max, 'MARATHON');

    // Shape penalty: how much slower than optimal
    // At shape 100%: penalty = 0 (you can hit optimal)
    // At shape 50%: penalty = 0.15 (15% slower)
    // At shape 0%: penalty = 0.30 (30% slower)
    // Calibration adjusts the penalty (>1 = more conservative, slower predictions)
    const adjustedPenalty = calculateShapePenalty(shapePercent, 0.30, calibrationFactor);

    // Predicted = Optimal + Penalty (always slower or equal)
    const predictedSeconds = optimalSeconds * (1 + adjustedPenalty);

    return {
        optimal: Math.round(optimalSeconds),
        predicted: Math.round(predictedSeconds)
    };
}

/**
 * Calculate race predictions for all common distances
 */
export function calculateAllRacePredictions(
    effectiveVO2max: number,
    shapePercent: number,
    calibrationFactor: number = 1.0
): { distance: string; optimal: number; predicted: number }[] {
    if (effectiveVO2max <= 0) return [];

    const distances: { name: string; key: RaceDistance; shapeImpact: number }[] = [
        { name: '5K', key: '5K', shapeImpact: 0.05 },
        { name: '10K', key: '10K', shapeImpact: 0.08 },
        { name: 'Half', key: 'HALF', shapeImpact: 0.15 },
        { name: 'Marathon', key: 'MARATHON', shapeImpact: 0.30 },
    ];

    return distances.map(d => {
        const optimal = predictRaceTime(effectiveVO2max, d.key);
        const penalty = calculateShapePenalty(shapePercent, d.shapeImpact, calibrationFactor);
        const predicted = optimal * (1 + penalty);

        return {
            distance: d.name,
            optimal: Math.round(optimal),
            predicted: Math.round(predicted),
        };
    });
}

/**
 * Solve for calibration factor given a Race Result
 * Returns factor > 1 if you ran slower than predicted (more conservative)
 * Returns factor < 1 if you ran faster than predicted (more aggressive)
 */
export function solveCalibrationFactor(
    effectiveVO2max: number,
    shapePercent: number,
    actualRaceTimeSeconds: number,
    raceDistance: 'MARATHON' | 'HALF' = 'MARATHON'
): number {
    if (effectiveVO2max <= 0 || actualRaceTimeSeconds <= 0) return 1.0;

    const optimalSeconds = predictRaceTime(effectiveVO2max, raceDistance);
    const shapeImpact = raceDistance === 'MARATHON' ? 0.30 : 0.15;

    // Base predicted (without calibration)
    const baseShapePenalty = calculateShapePenalty(shapePercent, shapeImpact, 1.0);
    // eslint-disable-next-line no-unused-vars
    const basePredictedSeconds = optimalSeconds * (1 + baseShapePenalty);

    // If actual == basePredicted, factor = 1.0
    // If actual > basePredicted (slower), factor > 1.0
    // If actual < basePredicted (faster), factor < 1.0

    // We need: optimalSeconds * (1 + baseShapePenalty * factor) = actualRaceTimeSeconds
    // Solve for factor:
    if (baseShapePenalty === 0) return 1.0; // Can't calibrate if shape is 100%

    const requiredPenalty = (actualRaceTimeSeconds / optimalSeconds) - 1;
    const factor = requiredPenalty / baseShapePenalty;

    // Clamp to reasonable range (allow negative for faster-than-optimal performance)
    return Math.max(-2.0, Math.min(2.0, Math.round(factor * 100) / 100));
}

/**
 * Calculate weighted average effective VO2max from multiple activities
 * Recent activities weighted more heavily
 */
export function calculateWeightedEffectiveVO2max(
    activities: ActivityForShape[],
    maxHR: number,
    calibrationFactor: number = 1.0,
    now: Date = new Date(),
): number {
    const validActivities = activities.filter(a => {
        if (!a.hasHeartrate || !a.averageHr || a.averageHr <= 0) return false;

        const hrPercent = a.averageHr / maxHR;
        const daysAgo = (now.getTime() - new Date(a.startDate).getTime()) / DAY_MS;

        return (
            a.distance >= MIN_DISTANCE_FOR_CALCULATION &&
            a.movingTime >= MIN_DURATION_FOR_CALCULATION &&
            hrPercent >= MIN_HR_PERCENT_FOR_CALCULATION &&
            daysAgo >= 0 && daysAgo <= VO2MAX_MAX_LOOKBACK_DAYS
        );
    });

    if (!validActivities.length || maxHR <= 0) return 0;

    const vo2Values: { vo2: number; weight: number }[] = [];

    validActivities.forEach(a => {
        const vo2 = calculateEffectiveVO2max(
            a.distance,
            a.movingTime,
            a.averageHr!,
            maxHR
        );

        if (vo2 > 0) {
            const daysAgo = (now.getTime() - new Date(a.startDate).getTime()) / DAY_MS;
            const decayConstant = Math.LN2 / VO2MAX_DECAY_HALF_LIFE_DAYS;
            const weight = Math.exp(-decayConstant * daysAgo);
            vo2Values.push({ vo2, weight });
        }
    });

    if (vo2Values.length === 0) return 0;

    if (vo2Values.length >= VO2MAX_MIN_ACTIVITIES_FOR_MEDIAN) {
        const allVo2 = vo2Values.map(v => v.vo2).sort((a, b) => a - b);
        const median = allVo2[Math.floor(allVo2.length / 2)];
        const q1 = allVo2[Math.floor(allVo2.length * 0.25)];
        const q3 = allVo2[Math.floor(allVo2.length * 0.75)];
        const iqr = q3 - q1;
        const lowerBound = median - VO2MAX_OUTLIER_SIGMA * iqr;
        const upperBound = median + VO2MAX_OUTLIER_SIGMA * iqr;

        let weightedSum = 0;
        let totalWeight = 0;
        vo2Values.forEach(({ vo2, weight }) => {
            if (vo2 >= lowerBound && vo2 <= upperBound) {
                weightedSum += vo2 * weight;
                totalWeight += weight;
            }
        });

        return totalWeight > 0 ? Math.round((weightedSum / totalWeight) * calibrationFactor * 10) / 10 : 0;
    }

    let weightedSum = 0;
    let totalWeight = 0;
    vo2Values.forEach(({ vo2, weight }) => {
        weightedSum += vo2 * weight;
        totalWeight += weight;
    });

    return totalWeight > 0 ? Math.round((weightedSum / totalWeight) * calibrationFactor * 10) / 10 : 0;
}
