/**
 * Strava Data Transformation Module
 * 
 * Handles transformation of Strava data to internal format:
 * - Activity type mapping
 * - Workout type determination
 * - Zone time calculations
 * - Activity data transformation
 * - Metrics enrichment
 */

import { ActivityType, WorkoutType } from '@/lib/types';
import { calculateCalories, calculateAge } from '@/lib/metrics/calories';
import { calculateTrimp, type Sex } from '@/lib/metrics/trimp';
import { calculateRunningTss, getActivityContribution } from '@/lib/metrics/fitness';
import { calculateEffectiveVO2max } from '@/lib/metrics/runalyze';
import { calculateTrainingPaces } from '@/lib/metrics/vdot';
import {
    calculateNormalizedPower,
    calculateIntensityFactor,
    calculateVariabilityIndex,
    calculateBikeTss,
    calculateEfficiencyFactor,
    calculateAerobicDecoupling,
    calculatePowerZoneTimes,
} from '@/lib/metrics/power';
import { calculateRunningAerobicDecoupling } from '@/lib/metrics/runningAnalytics';
import { offlineReverseGeocode, extractStartLatLng } from '@/lib/metrics/offlineGeocode';
import { Prisma } from '@/generated/prisma/client';
import type { StravaActivity } from './fetch';

const DEFAULT_HR_MAX = 185;
const DEFAULT_HR_REST = 60;

export interface ActivityData {
    name: string;
    description: string | null;
    type: ActivityType;
    sportType: string;
    startDate: Date;
    timezone: string;
    distance: number;
    movingTime: number;
    elapsedTime: number;
    averageSpeed: number;
    maxSpeed: number;
    gradeAdjustedSpeed: number | null;
    averageHr: number | null;
    maxHr: number | null;
    averageCadence: number | null;
    hasHeartrate: boolean;
    totalElevation: number;
    elevHigh: number | null;
    elevLow: number | null;
    calories: number | null;
    trimp: number | null;
    runningTss: number | null;
    estimatedVdot: number | null;
    hrZone1Time: number;
    hrZone2Time: number;
    hrZone3Time: number;
    hrZone4Time: number;
    hrZone5Time: number;
    hrZone6Time: number;
    hrZone7Time: number;
    rawJson: Prisma.InputJsonValue;
    streams?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
    trainingType: WorkoutType;
    averageWatts: number | null;
    weightedAverageWatts: number | null;
    deviceWatts: boolean;
    maxWatts: number | null;
    kilojoules: number | null;
    npWatts: number | null;
    intensityFactor: number | null;
    variabilityIndex: number | null;
    bikeTss: number | null;
    efficiencyFactor: number | null;
    aerobicDecoupling: number | null;
    locationLabel: string | null;
    powerZone1Time: number | null;
    powerZone2Time: number | null;
    powerZone3Time: number | null;
    powerZone4Time: number | null;
    powerZone5Time: number | null;
    powerZone6Time: number | null;
    powerZone7Time: number | null;
}

export interface MetricsInput {
    activity: StravaActivity;
    user: {
        hrMax: number | null;
        hrRest: number | null;
        sex: string | null;
        weight: number | null;
        birthDate: Date | null;
        hrZone1Max: number | null;
        hrZone2Max: number | null;
        hrZone3Max: number | null;
        hrZone4Max: number | null;
        hrZone5Max: number | null;
        hrZone6Max: number | null;
        ftpWatts?: number | null;
    };
    currentHrMax: number | null;
    streams: { time: number[]; heartrate?: number[]; velocity_smooth?: number[]; altitude?: number[]; cadence?: number[]; watts?: number[]; latlng?: [number, number][] } | null;
    goals?: Array<{ currentVdot: number | null; isActive: boolean }>;
}

export interface ZoneTimes {
    z1: number;
    z2: number;
    z3: number;
    z4: number;
    z5: number;
    z6: number;
    z7: number;
}

export function mapActivityType(stravaType: string): ActivityType {
    const typeMap: Record<string, ActivityType> = {
        'Run': ActivityType.RUN,
        'VirtualRun': ActivityType.RUN,
        'TrailRun': ActivityType.RUN,
        'Ride': ActivityType.RIDE,
        'VirtualRide': ActivityType.VIRTUAL_RIDE,
        // Human-powered bike variants must count as rides or they never reach
        // the cycling analytics (FTP, bike TSS, PMC bike series).
        'GravelRide': ActivityType.RIDE,
        'MountainBikeRide': ActivityType.RIDE,
        'Handcycle': ActivityType.RIDE,
        'Velomobile': ActivityType.RIDE,
        // EBikeRide stays OTHER: motor-assisted power data would pollute
        // FTP/bike-TSS and the combined fitness load.
        'Walk': ActivityType.WALK,
        'Hike': ActivityType.HIKE,
        'Swim': ActivityType.SWIM,
        'Workout': ActivityType.WORKOUT,
        'Rowing': ActivityType.WORKOUT,
        'Elliptical': ActivityType.WORKOUT,
        'StairStepper': ActivityType.WORKOUT,
    };
    return typeMap[stravaType] || ActivityType.OTHER;
}

function determineWorkoutType(activity: StravaActivity): WorkoutType {
    if (activity.workout_type === 1) return 'RACE';
    if (activity.workout_type === 2) return 'LONG_RUN';
    if (activity.workout_type === 3) return 'INTERVALS';

    const rawSport = activity.sport_type || activity.type;
    if (rawSport === 'Run' || rawSport === 'VirtualRun' || rawSport === 'TrailRun') {
        const distKm = activity.distance / 1000;
        if (distKm >= 15) return 'LONG_RUN';
        return 'EASY';
    }

    if (
        rawSport === 'Ride' ||
        rawSport === 'VirtualRide' ||
        rawSport === 'GravelRide' ||
        rawSport === 'MountainBikeRide'
    ) {
        const name = activity.name || '';
        if (/\bftp\s*test\b|\bramp\s*test\b|\brace\b/i.test(name)) return 'RACE';
        if (/\binterval|\bvo2|\banaerobic|\bhiit|\bthreshold|\bsweet\s*spot|\btempo\b/i.test(name)) return 'RIDE_INTERVALS';
        if (/\brecovery\b|\beasy\s*spin\b/i.test(name)) return 'RECOVERY';
        if ((activity.moving_time ?? 0) >= 7200) return 'LONG_RIDE';
        return 'RIDE';
    }
    if (rawSport === 'Swim') return 'SWIM';
    if (rawSport === 'WeightTraining') return 'STRENGTH';

    return 'OTHER';
}

export function calculateZoneTimes(
    heartrates: number[],
    times: number[],
    zoneThresholds: { z1: number; z2: number; z3: number; z4: number; z5: number; z6: number } = { z1: 60, z2: 70, z3: 80, z4: 90, z5: 95, z6: 100 }
): ZoneTimes {
    const zones = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 };

    const z1Ceil = zoneThresholds.z1;
    const z2Ceil = zoneThresholds.z2;
    const z3Ceil = zoneThresholds.z3;
    const z4Ceil = zoneThresholds.z4;
    const z5Ceil = zoneThresholds.z5;
    const z6Ceil = zoneThresholds.z6;

    for (let i = 0; i < heartrates.length; i++) {
        const duration = (i < times.length - 1 && i + 1 < times.length)
            ? Math.min(Math.max(times[i + 1] - times[i], 0), 30)
            : 1;

        const hr = heartrates[i];

        if (hr <= z1Ceil) zones.z1 += duration;
        else if (hr <= z2Ceil) zones.z2 += duration;
        else if (hr <= z3Ceil) zones.z3 += duration;
        else if (hr <= z4Ceil) zones.z4 += duration;
        else if (hr <= z5Ceil) zones.z5 += duration;
        else if (hr <= z6Ceil) zones.z6 += duration;
        else zones.z7 += duration;
    }

    return zones;
}

export function enrichActivityMetrics(input: MetricsInput): {
    trimp: number | null;
    calculatedCalories: number | null;
    runningTss: number | null;
    estimatedVdot: number | null;
    zoneTimes: ZoneTimes;
    npWatts: number | null;
    intensityFactor: number | null;
    variabilityIndex: number | null;
    bikeTss: number | null;
    efficiencyFactor: number | null;
    aerobicDecoupling: number | null;
    locationLabel: string | null;
    powerZoneTimes: number[] | null;
} {
    const { activity, user, currentHrMax, streams, goals } = input;
    const effectiveHrMax = currentHrMax || DEFAULT_HR_MAX;
    const effectiveHrRest = user.hrRest || DEFAULT_HR_REST;
    const mappedType = mapActivityType(activity.sport_type || activity.type);

    let trimp: number | null = null;
    if (activity.has_heartrate && activity.average_heartrate) {
        const result = calculateTrimp({
            durationMinutes: activity.moving_time / 60,
            averageHr: activity.average_heartrate,
            hrMax: effectiveHrMax,
            hrRest: effectiveHrRest,
            sex: (user.sex || 'MALE') as Sex,
        });
        trimp = result.trimp;
    }

    let calculatedCalories: number | null = activity.calories ?? null;
    if (calculatedCalories === null || calculatedCalories === 0) {
        const calorieResult = calculateCalories({
            durationMinutes: activity.moving_time / 60,
            activityType: mappedType,
            weightKg: user.weight ?? undefined,
            averageHr: activity.average_heartrate,
            age: user.birthDate ? calculateAge(user.birthDate) : undefined,
            sex: (user.sex || 'MALE') as 'MALE' | 'FEMALE',
            averageSpeedMps: activity.average_speed,
        });
        calculatedCalories = calorieResult.calories;
    }

    let runningTss: number | null = null;
    const contribution = getActivityContribution(mappedType);
    if (contribution.contributesToRunningTss && activity.distance > 0) {
        let thresholdPace = 300;
        if (goals && goals.length > 0) {
            const activeGoal = goals.find((g: any) => g.isActive);
            if (activeGoal?.currentVdot && activeGoal.currentVdot > 0) {
                const paces = calculateTrainingPaces(activeGoal.currentVdot);
                thresholdPace = paces.threshold;
            }
        }
        runningTss = calculateRunningTss(
            activity.moving_time,
            activity.distance,
            thresholdPace
        );
    }

    const rawSport = activity.sport_type || activity.type;
    let estimatedVdot: number | null = null;
    if ((rawSport === 'Run' || rawSport === 'VirtualRun') && activity.has_heartrate && activity.average_heartrate) {
        const maxHrForCalc = effectiveHrMax;
        const result = calculateEffectiveVO2max(
            activity.distance,
            activity.moving_time,
            activity.average_heartrate,
            maxHrForCalc
        );
        if (result > 0) estimatedVdot = result;
    }

    let zoneTimes: ZoneTimes = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 };
    if (streams && streams.heartrate) {
        const zoneThresholds = {
            z1: user.hrZone1Max ?? 130,
            z2: user.hrZone2Max ?? 148,
            z3: user.hrZone3Max ?? 160,
            z4: user.hrZone4Max ?? 170,
            z5: user.hrZone5Max ?? 178,
            z6: user.hrZone6Max ?? 187,
        };
        zoneTimes = calculateZoneTimes(streams.heartrate, streams.time, zoneThresholds);
    }

    // Cycling Power Metrics
    let npWatts: number | null = null;
    let intensityFactor: number | null = null;
    let variabilityIndex: number | null = null;
    let bikeTss: number | null = null;
    let efficiencyFactor: number | null = null;
    let aerobicDecoupling: number | null = null;
    let powerZoneTimes: number[] | null = null;

    const isCycling = mappedType === ActivityType.RIDE || mappedType === ActivityType.VIRTUAL_RIDE;
    const isEbike = rawSport === 'EBikeRide' || rawSport === 'EMountainBikeRide';
    const titleWattsMatch = isCycling ? (activity.name || '').match(/\b(\d{2,4})\s*w(?:atts)?\b/i) : null;
    const parsedTitleWatts = titleWattsMatch ? parseInt(titleWattsMatch[1], 10) : null;
    const fallbackTitleWatts = parsedTitleWatts && parsedTitleWatts >= 40 && parsedTitleWatts <= 1500 ? parsedTitleWatts : undefined;
    const effectiveAvgWatts = activity.average_watts ?? fallbackTitleWatts;
    const isRun = mappedType === ActivityType.RUN;
    const hasWattsData = isCycling || (!isRun && !isEbike && Boolean(effectiveAvgWatts || activity.device_watts || streams?.watts));

    if (hasWattsData) {
        const ftpWatts = user.ftpWatts ?? null;

        if (streams?.watts && streams.watts.length > 0) {
            npWatts = calculateNormalizedPower(
                streams.watts,
                streams.time,
                activity.weighted_average_watts,
                effectiveAvgWatts
            );

            if (ftpWatts && ftpWatts > 0) {
                powerZoneTimes = calculatePowerZoneTimes(streams.watts, streams.time, ftpWatts);
            }

            if (streams.heartrate && streams.heartrate.length > 0) {
                aerobicDecoupling = calculateAerobicDecoupling(streams.watts, streams.heartrate, streams.time);
            }
        } else {
            npWatts = calculateNormalizedPower(
                null,
                null,
                activity.weighted_average_watts,
                effectiveAvgWatts
            );
        }

        const avgWatts = effectiveAvgWatts ?? null;

        if (npWatts && ftpWatts && ftpWatts > 0) {
            intensityFactor = calculateIntensityFactor(npWatts, ftpWatts);
            if (intensityFactor && activity.moving_time > 0) {
                bikeTss = calculateBikeTss(activity.moving_time, npWatts, intensityFactor, ftpWatts);
            }
        }

        if (npWatts && avgWatts && avgWatts > 0) {
            variabilityIndex = calculateVariabilityIndex(npWatts, avgWatts);
        }

        if (npWatts && activity.average_heartrate && activity.average_heartrate > 0) {
            efficiencyFactor = calculateEfficiencyFactor(npWatts, activity.average_heartrate);
        }
    } else if (isRun) {
        const runningDrift = calculateRunningAerobicDecoupling(streams, {
            totalElevationM: activity.total_elevation_gain,
            distanceM: activity.distance,
        });
        if (runningDrift) {
            aerobicDecoupling = runningDrift.decouplingPct;
            efficiencyFactor = runningDrift.efficiencyFactor;
        } else if (activity.average_speed > 0 && activity.average_heartrate && activity.average_heartrate > 0) {
            // Fallback running EF in (m/min) / bpm when streams are absent or <20 min
            efficiencyFactor = Math.round(((activity.average_speed * 60) / activity.average_heartrate) * 100) / 100;
        }
    }

    const locationLabel = offlineReverseGeocode(
        extractStartLatLng({ rawJson: activity, streams })
    );

    return {
        trimp,
        calculatedCalories,
        runningTss,
        estimatedVdot,
        zoneTimes,
        npWatts,
        intensityFactor,
        variabilityIndex,
        bikeTss,
        efficiencyFactor,
        aerobicDecoupling,
        locationLabel,
        powerZoneTimes,
    };
}

export function transformActivityData(
    activity: StravaActivity,
    metrics: ReturnType<typeof enrichActivityMetrics>
): ActivityData {
    const mappedType = mapActivityType(activity.sport_type || activity.type);
    const isFootSport = mappedType === ActivityType.RUN || mappedType === ActivityType.WALK || mappedType === ActivityType.HIKE;
    const isCycling = mappedType === ActivityType.RIDE || mappedType === ActivityType.VIRTUAL_RIDE;
    const titleWattsMatch = isCycling ? (activity.name || '').match(/\b(\d{2,4})\s*w(?:atts)?\b/i) : null;
    const parsedTitleWatts = titleWattsMatch ? parseInt(titleWattsMatch[1], 10) : null;
    const fallbackWatts = parsedTitleWatts && parsedTitleWatts >= 40 && parsedTitleWatts <= 1500 ? parsedTitleWatts : null;

    return {
        name: activity.name,
        description: activity.description ?? null,
        type: mappedType,
        sportType: activity.sport_type,
        startDate: new Date(activity.start_date),
        timezone: activity.timezone,
        distance: activity.distance,
        movingTime: activity.moving_time,
        elapsedTime: activity.elapsed_time,
        averageSpeed: activity.average_speed,
        maxSpeed: activity.max_speed,
        gradeAdjustedSpeed: activity.average_grade_adjusted_speed ?? null,
        averageHr: activity.average_heartrate ?? null,
        maxHr: activity.max_heartrate ?? null,
        averageCadence: activity.average_cadence ? (isFootSport ? activity.average_cadence * 2 : activity.average_cadence) : null,
        hasHeartrate: activity.has_heartrate,
        totalElevation: activity.total_elevation_gain,
        elevHigh: activity.elev_high ?? null,
        elevLow: activity.elev_low ?? null,
        calories: metrics.calculatedCalories,
        trimp: metrics.trimp,
        runningTss: metrics.runningTss,
        estimatedVdot: metrics.estimatedVdot,
        hrZone1Time: metrics.zoneTimes.z1,
        hrZone2Time: metrics.zoneTimes.z2,
        hrZone3Time: metrics.zoneTimes.z3,
        hrZone4Time: metrics.zoneTimes.z4,
        hrZone5Time: metrics.zoneTimes.z5,
        hrZone6Time: metrics.zoneTimes.z6,
        hrZone7Time: metrics.zoneTimes.z7,
        rawJson: activity as unknown as Prisma.InputJsonValue,
        streams: Prisma.JsonNull,
        trainingType: determineWorkoutType(activity),
        averageWatts: activity.average_watts ?? fallbackWatts,
        weightedAverageWatts: activity.weighted_average_watts ?? null,
        deviceWatts: activity.device_watts ?? false,
        maxWatts: activity.max_watts ?? null,
        kilojoules: activity.kilojoules ?? null,
        npWatts: metrics.npWatts,
        intensityFactor: metrics.intensityFactor,
        variabilityIndex: metrics.variabilityIndex,
        bikeTss: metrics.bikeTss,
        efficiencyFactor: metrics.efficiencyFactor,
        aerobicDecoupling: metrics.aerobicDecoupling,
        locationLabel: metrics.locationLabel,
        powerZone1Time: metrics.powerZoneTimes ? metrics.powerZoneTimes[0] : null,
        powerZone2Time: metrics.powerZoneTimes ? metrics.powerZoneTimes[1] : null,
        powerZone3Time: metrics.powerZoneTimes ? metrics.powerZoneTimes[2] : null,
        powerZone4Time: metrics.powerZoneTimes ? metrics.powerZoneTimes[3] : null,
        powerZone5Time: metrics.powerZoneTimes ? metrics.powerZoneTimes[4] : null,
        powerZone6Time: metrics.powerZoneTimes ? metrics.powerZoneTimes[5] : null,
        powerZone7Time: metrics.powerZoneTimes ? metrics.powerZoneTimes[6] : null,
    };
}
