import { prisma } from '@/lib/db';
import { analyzeRace, calculateTrainingPaces, calculateVdot, predictRaceTime, DISTANCES, type RaceDistance } from '@/lib/metrics/vdot';
import { bestEffortVdot } from '@/lib/metrics/effectiveVdot';
import { calculateProjectedGoalTime, type PlanSettings } from '@/lib/metrics/goalProjection';
import { buildPlanPhaseBlocks, buildStructuredStepsForWorkout, generateTrainingPlan, PLAN_CONSTANTS, type PlanConfig, type GeneratedWorkout, getMinStartVolume } from '@/lib/plans';
import { calculateWorkoutPlannedTss } from '@/lib/metrics/plannedTss';
import { estimateBikeFtpFromVdot } from '@/lib/plans/bike-zones';
import { estimateSwimPaceFromVdot } from '@/lib/plans/swim-pace';
import { WorkoutType, RaceType, PlanSport, PlanCreationMode, GoalPriority, Prisma } from '@/generated/prisma/browser';
// Prisma.TransactionClient is only exported by the server entry point.
import type { Prisma as ServerPrisma } from '@/generated/prisma/client';
import { lockGoalForWorkoutWrite, WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';
import { logger } from '@/lib/logging/logger';
import { z } from 'zod';
import { getRaceDefaults } from '@/lib/plans/defaults';
import { inferSport } from '@/lib/plans/descriptions';

// ─── Shared Plan Creation Schema (superset for onboarding + advanced) ───

const dateStringSchema = z.string().refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: 'Invalid date',
});

/** Hard ceiling on plan length shared by every creation path (web plans,
 * goals, mobile goals, sub-goals) — the same ceiling the plan-import route
 * (planWeeks .max(104)) and the generators' defensive clamp enforce. */
export const MAX_PLAN_WEEKS = PLAN_CONSTANTS.MAX_TOTAL_WEEKS;

/** Hard backstop on workouts persisted/returned per plan-creation request:
 * 104 weeks × at most 28 sessions/week (7 runs + 7 rides + 7 swims + 7
 * strength, each capped in the schemas) plus slack. */
export const MAX_PERSISTED_WORKOUTS = MAX_PLAN_WEEKS * 32;

const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;

/** Max sub-goals per plan-creation request; each one runs its own bounded
 * generation loop, so the array itself must be bounded too. */
const MAX_SUB_GOALS = 10;

const boundedRaceDateSchema = dateStringSchema.refine(
    (value) => new Date(value).getTime() - Date.now() <= MAX_PLAN_WEEKS * MS_PER_WEEK,
    { message: `raceDate must be within ${MAX_PLAN_WEEKS} weeks` },
);

export const SubGoalSchema = z.object({
    name: z.string().min(1).max(255),
    sport: z.enum(['RUN', 'TRIATHLON', 'CYCLING', 'NO_RACE']).optional(),
    raceType: z.nativeEnum(RaceType).nullable().optional(),
    raceDate: boundedRaceDateSchema.nullable().optional(),
    priority: z.enum(['SECONDARY', 'TUNE_UP', 'MILESTONE']).optional(),
    targetTime: z.number().int().positive().optional(),
});

export const PlanCreateInputSchema = z.object({
    // Required
    name: z.string().min(1).max(255),

    // Sport / race configuration
    sport: z.enum(['RUN', 'TRIATHLON', 'CYCLING', 'NO_RACE']).optional(),
    raceType: z.nativeEnum(RaceType).nullable().optional(),
    raceDate: boundedRaceDateSchema.nullable().optional(),
    planStartDate: dateStringSchema.nullable().optional(),
    durationWeeks: z.number().int().min(4).max(52).optional(),

    // Volume
    runsPerWeek: z.number().int().nonnegative().max(7).optional(),
    ridesPerWeek: z.number().int().nonnegative().max(7).optional(),
    swimsPerWeek: z.number().int().nonnegative().max(7).optional(),
    strengthPerWeek: z.number().int().nonnegative().max(7).optional(),
    weeklyMileageGoal: z.number().positive().nullable().optional(),
    startWeeklyMileage: z.number().positive().nullable().optional(),
    maxLongRunKm: z.number().min(6).max(200).optional(),

    // Phases
    taperWeeks: z.number().int().nonnegative().optional(),
    peakWeeks: z.number().int().nonnegative().optional(),
    buildWeeks: z.number().int().nonnegative().optional(),

    // Scheduling
    longRunDay: z.number().int().min(0).max(6).optional(),
    workoutDay: z.number().int().min(0).max(6).optional(),
    swimDay: z.number().int().min(0).max(6).optional(),
    restDays: z.array(z.number().int().min(0).max(6)).optional(),

    // Goal time
    targetTime: z.number().int().positive().optional(),

    // Plan-specific baselines do not change the stored athlete profile.
    baselineVdot: z.number().positive().max(100).optional(),
    baselineFtpWatts: z.number().int().min(40).max(1000).optional(),

    // Calibration
    calibrationTime: z.number().int().positive().optional(),
    calibrationDistance: z.enum(['5K', 'FIVE_K', '10K', 'TEN_K', 'HALF', 'HALF_MARATHON', 'MARATHON']).optional(),
    calibrationFactor: z.number().min(0.5).max(2.0).optional(),

    // MyWhoosh ride matching (triathlon plans only)
    matchToMyWhoosh: z.boolean().optional(),
    mywhooshPlanId: z.string().nullable().optional(),

    // Advanced fields
    planWeeks: z.number().int().positive().max(MAX_PLAN_WEEKS).nullable().optional(),
    planSource: z.string().optional(),
    creationMode: z.nativeEnum(PlanCreationMode).optional(),
    backyardLoopDistM: z.number().min(100).nullable().optional(),
    backyardLoopTimeS: z.number().nullable().optional(),
    targetLaps: z.number().int().min(1).max(100).nullable().optional(),
    customDistanceM: z.number().nullable().optional(),
    customSwimDistM: z.number().nullable().optional(),
    customBikeDistM: z.number().nullable().optional(),
    customRunDistM: z.number().nullable().optional(),
    subGoals: z.array(SubGoalSchema).max(MAX_SUB_GOALS).optional(),

    // Heart rate profile
    maxHeartRate: z.number().int().min(60).max(250).optional(),
    restingHeartRate: z.number().int().min(20).max(100).optional(),
    thresholdHeartRate: z.number().int().min(60).max(250).optional(),
    thresholdPaceSecondsPerKm: z.number().positive().optional(),
    hrZoneMethod: z.enum(['LTHR', 'KARVONEN', 'CUSTOM']).optional(),
    hrZone1Max: z.number().int().positive().optional(),
    hrZone2Max: z.number().int().positive().optional(),
    hrZone3Max: z.number().int().positive().optional(),
    hrZone4Max: z.number().int().positive().optional(),
    hrZone5Max: z.number().int().positive().optional(),
    hrZone6Max: z.number().int().positive().optional(),
});

export type PlanCreateInput = z.infer<typeof PlanCreateInputSchema>;

// ─── Normalizer: converts API input → CreatePlanInput ───

export interface NormalizedPlanParams extends Omit<CreatePlanInput, 'userId' | 'name'> {
    userId: string;
    name: string;
}

export function normalizePlanInput(
    raw: PlanCreateInput,
    userId: string,
): NormalizedPlanParams {
    const {
        name, sport, raceType, raceDate, planStartDate, durationWeeks,
        runsPerWeek, ridesPerWeek, swimsPerWeek, strengthPerWeek,
        weeklyMileageGoal, maxLongRunKm,
        startWeeklyMileage,
        taperWeeks, peakWeeks, buildWeeks,
        longRunDay, workoutDay, swimDay, restDays,
        targetTime,
        calibrationTime, calibrationDistance, calibrationFactor,
        matchToMyWhoosh, mywhooshPlanId,
        planWeeks, planSource, creationMode,
        backyardLoopDistM, backyardLoopTimeS, targetLaps,
        customDistanceM, customSwimDistM, customBikeDistM, customRunDistM,
        subGoals,
        maxHeartRate, restingHeartRate, thresholdHeartRate,
        thresholdPaceSecondsPerKm, hrZoneMethod,
        hrZone1Max, hrZone2Max, hrZone3Max, hrZone4Max, hrZone5Max, hrZone6Max,
    } = raw;

    // Resolve sport: default to RUN
    const resolvedSport: 'RUN' | 'TRIATHLON' | 'CYCLING' | 'NO_RACE' = sport ?? 'RUN';
    const isCyclingOnly = resolvedSport === 'CYCLING';
    const isNoRace = resolvedSport === 'NO_RACE' || (isCyclingOnly && !raceType);

    // Resolve race type / date for NO_RACE or CYCLING
    const resolvedRaceType: RaceType | null = isNoRace ? null : (raceType ?? null);
    const resolvedRaceDate: string | null = isNoRace ? null : (raceDate ?? null);

    // Resolve plan weeks. Every source is ceiling-capped at MAX_PLAN_WEEKS so
    // no caller input (explicit planWeeks or a raceDate horizon) can drive an
    // unbounded generation loop; schemas reject over-limit values early, this
    // clamp is the backstop for any caller that bypasses them.
    let resolvedPlanWeeks: number | null = planWeeks != null
        ? Math.min(MAX_PLAN_WEEKS, planWeeks)
        : null;
    if (!resolvedPlanWeeks && isNoRace && durationWeeks) {
        resolvedPlanWeeks = durationWeeks;
    }
    if (!resolvedPlanWeeks && resolvedRaceDate && planStartDate) {
        const weeks = Math.min(MAX_PLAN_WEEKS, Math.max(4, Math.ceil(
            (new Date(resolvedRaceDate).getTime() - new Date(planStartDate).getTime()) / MS_PER_WEEK,
        )));
        resolvedPlanWeeks = weeks;
    }
    if (!resolvedPlanWeeks) {
        resolvedPlanWeeks = isCyclingOnly ? 8 : 12;
    }

    // Unit guard: weeklyMileageGoal < 200 → likely km, convert to meters
    let resolvedWeeklyMileage = weeklyMileageGoal ?? null;
    if (resolvedWeeklyMileage && resolvedWeeklyMileage > 0 && resolvedWeeklyMileage < 200) {
        resolvedWeeklyMileage = resolvedWeeklyMileage * 1000;
    }

    let resolvedStartMileage = startWeeklyMileage ?? null;
    if (resolvedStartMileage && resolvedStartMileage > 0 && resolvedStartMileage < 200) {
        resolvedStartMileage = resolvedStartMileage * 1000;
    }

    // Defaults from race defaults when missing
    const raceTypeKey = resolvedRaceType ?? 'MARATHON';
    const defaults = getRaceDefaults(raceTypeKey);

    const resolvedRunsPerWeek = runsPerWeek ?? (isCyclingOnly ? 0 : defaults.runsPerWeek);
    const resolvedRidesPerWeek = ridesPerWeek ?? (isCyclingOnly ? 4 : defaults.ridesPerWeek);
    const resolvedSwimsPerWeek = swimsPerWeek ?? (isCyclingOnly ? 0 : defaults.swimsPerWeek);
    const resolvedStrengthPerWeek = strengthPerWeek ?? defaults.strengthPerWeek;

    // Clean sub-goals
    const resolvedSubGoals = (subGoals ?? [])
        .filter(sg => sg.name?.trim())
        .map(sg => ({
            ...sg,
            name: sg.name.trim(),
        }));

    return {
        userId,
        name: name.trim(),
        raceType: resolvedRaceType,
        raceDate: resolvedRaceDate,
        planStartDate: planStartDate ?? null,
        targetTime: targetTime ?? null,
        weeklyMileageGoal: resolvedWeeklyMileage,
        startWeeklyMileage: resolvedStartMileage,
        planWeeks: resolvedPlanWeeks,
        runsPerWeek: resolvedRunsPerWeek,
        ridesPerWeek: resolvedRidesPerWeek,
        swimsPerWeek: resolvedSwimsPerWeek,
        strengthPerWeek: resolvedStrengthPerWeek,
        taperWeeks: taperWeeks ?? null,
        peakWeeks: peakWeeks ?? null,
        buildWeeks: buildWeeks ?? null,
        maxLongRunKm: maxLongRunKm ?? null,
        longRunDay: longRunDay ?? 0,
        workoutDay: workoutDay ?? 3,
        swimDay: swimDay ?? null,
        restDays: restDays ?? null,
        calibrationTime: calibrationTime ?? null,
        calibrationDistance: calibrationDistance ?? null,
        calibrationFactor: calibrationFactor ?? null,
        baselineVdot: raw.baselineVdot,
        baselineFtpWatts: raw.baselineFtpWatts,
        matchToMyWhoosh: isCyclingOnly ? true : (matchToMyWhoosh ?? false),
        mywhooshPlanId: mywhooshPlanId ?? (isCyclingOnly ? 'mw-plan-ftp-builder' : null),
        deactivateExisting: planSource !== 'advanced',
        sport: resolvedSport === 'NO_RACE' ? 'RUN' : (resolvedSport === 'CYCLING' ? 'TRIATHLON' : resolvedSport),
        planSource: planSource ?? undefined,
        creationMode: creationMode ?? undefined,
        backyardLoopDistM: backyardLoopDistM ?? null,
        backyardLoopTimeS: backyardLoopTimeS ?? null,
        targetLaps: targetLaps ?? null,
        customDistanceM: customDistanceM ?? null,
        customSwimDistM: customSwimDistM ?? null,
        customBikeDistM: customBikeDistM ?? null,
        customRunDistM: customRunDistM ?? null,
        subGoals: resolvedSubGoals,
        maxHeartRate: maxHeartRate ?? null,
        restingHeartRate: restingHeartRate ?? null,
        thresholdHeartRate: thresholdHeartRate ?? null,
        thresholdPaceSecondsPerKm: thresholdPaceSecondsPerKm ?? null,
        hrZoneMethod: hrZoneMethod ?? null,
        hrZone1Max: hrZone1Max ?? null,
        hrZone2Max: hrZone2Max ?? null,
        hrZone3Max: hrZone3Max ?? null,
        hrZone4Max: hrZone4Max ?? null,
        hrZone5Max: hrZone5Max ?? null,
        hrZone6Max: hrZone6Max ?? null,
    };
}

export interface MapWorkoutsOptions {
    goalId: string;
    subGoalId?: string;
    descriptionPrefix?: string;
    /** Athlete bike FTP — grounds power-based planned-TSS estimates. */
    ftpWatts?: number | null;
}

/**
 * Peak weekly volume/TSS targets for `Goal.weeklyBikeTssGoal` /
 * `weeklySwimMetersGoal` / `targetWeeklyTss`: the maximum weekly totals across
 * the plan (Sunday-start weeks anchored on the plan start, as the generators
 * build them). Zero/empty sums resolve to null so pure-run plans don't store
 * misleading 0 targets.
 */
export function computePlanWeeklyVolumeGoals(
    config: Pick<PlanConfig, 'startDate'>,
    workouts: GeneratedWorkout[],
): { bikeTss: number | null; swimMeters: number | null; totalTss: number | null } {
    if (workouts.length === 0) return { bikeTss: null, swimMeters: null, totalTss: null };

    const anchor = new Date(config.startDate ?? workouts[0].date);
    anchor.setDate(anchor.getDate() - anchor.getDay()); // Sunday-start week 1
    anchor.setHours(0, 0, 0, 0);
    const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

    interface WeekTotals { bikeTss: number; swimMeters: number; totalTss: number }
    const weeks = new Map<number, WeekTotals>();
    for (const w of workouts) {
        const weekIndex = Math.max(1, Math.floor((w.date.getTime() - anchor.getTime()) / WEEK_MS) + 1);
        let totals = weeks.get(weekIndex);
        if (!totals) {
            totals = { bikeTss: 0, swimMeters: 0, totalTss: 0 };
            weeks.set(weekIndex, totals);
        }
        if (w.plannedTss != null && w.plannedTss > 0) totals.totalTss += w.plannedTss;
        const wt = w.type as WorkoutType;
        if (wt === WorkoutType.RIDE || wt === WorkoutType.LONG_RIDE || wt === WorkoutType.RIDE_INTERVALS) {
            if (w.plannedTss != null && w.plannedTss > 0) totals.bikeTss += w.plannedTss;
        }
        if (wt === WorkoutType.SWIM || wt === WorkoutType.SWIM_DRILL || wt === WorkoutType.OPEN_WATER_SWIM) {
            totals.swimMeters += w.totalDistance;
        }
    }

    let bikeTss: number | null = null;
    let swimMeters: number | null = null;
    let totalTss: number | null = null;
    for (const totals of weeks.values()) {
        bikeTss = bikeTss == null ? totals.bikeTss : Math.max(bikeTss, totals.bikeTss);
        swimMeters = swimMeters == null ? totals.swimMeters : Math.max(swimMeters, totals.swimMeters);
        totalTss = totalTss == null ? totals.totalTss : Math.max(totalTss, totals.totalTss);
    }
    const round1 = (value: number): number => Math.round(value * 10) / 10;
    return {
        bikeTss: bikeTss != null && bikeTss > 0 ? round1(bikeTss) : null,
        swimMeters: swimMeters != null && swimMeters > 0 ? Math.round(swimMeters) : null,
        totalTss: totalTss != null && totalTss > 0 ? round1(totalTss) : null,
    };
}

export function mapWorkoutsForDb(
    workouts: GeneratedWorkout[],
    options: MapWorkoutsOptions,
) {
    return workouts.map(w => {
        const displayDesc = w.displayDescription ?? null;
        const intensityZone = w.intensityZone ?? null;
        const structuredSteps = w.structuredSteps ?? buildStructuredStepsForWorkout(w);
        const plannedTss = w.plannedTss ?? calculateWorkoutPlannedTss({
            workoutType: w.type as WorkoutType,
            sport: w.sport ?? null,
            targetDistance: w.totalDistance,
            targetDuration: w.targetDuration ?? null,
            targetPace: w.targetPace ?? null,
            structuredSteps,
            ftpWatts: options.ftpWatts ?? null,
        });
        return {
            goalId: options.goalId,
            ...(options.subGoalId && { subGoalId: options.subGoalId }),
            scheduledDate: w.date,
            workoutType: w.type as WorkoutType,
            sport: w.sport ?? inferSport(w.type),
            description: options.descriptionPrefix
                ? `${options.descriptionPrefix}${w.description}`
                : w.description,
            targetDistance: w.totalDistance,
            targetPace: w.targetPace ?? 0,
            targetDuration: w.targetDuration ?? 0,
            targetHrZone: w.targetHrZone ?? null,
            targetHrZoneLabel: w.targetHrZoneLabel ?? null,
            targetHrMinBpm: w.targetHrMinBpm ?? null,
            targetHrMaxBpm: w.targetHrMaxBpm ?? null,
            targetPaceZoneLabel: w.targetPaceZoneLabel ?? null,
            targetPaceMinSecondsPerKm: w.targetPaceMinSecondsPerKm ?? null,
            targetPaceMaxSecondsPerKm: w.targetPaceMaxSecondsPerKm ?? null,
            targetPowerWatts: w.targetPowerWatts ?? null,
            targetPowerMinWatts: w.targetPowerMinWatts ?? null,
            targetPowerMaxWatts: w.targetPowerMaxWatts ?? null,
            targetPowerZone: w.targetPowerZone ?? null,
            targetFtpPercent: w.targetFtpPercent ?? null,
            targetCadenceRpm: w.targetCadenceRpm ?? null,
            targetRpe: w.targetRpe ?? null,
            plannedTss,
            phase: w.phase ?? 'BASE',
            isCompleted: false,
            ...(structuredSteps && { structuredSteps: structuredSteps as unknown as Prisma.InputJsonValue }),
            ...(displayDesc && { customName: displayDesc, displayDesc }),
            ...(intensityZone && { intensityZone, notes: `[auto] intensity:${intensityZone}` }),
        };
    });
}

const RACE_DISTANCE_MAP: Record<string, number> = {
    'FIVE_K': 5000,
    'TEN_K': 10000,
    'HALF_MARATHON': 21097,
    'MARATHON': 42195,
};

const RACE_TYPE_TO_VDOT_DIST: Record<string, RaceDistance> = {
    'FIVE_K': '5K',
    'TEN_K': '10K',
    'HALF_MARATHON': 'HALF',
    'MARATHON': 'MARATHON',
};

export function resolveTrainingVdotForGoal(params: {
    currentVdot: number;
    targetTime?: number | null;
    raceType?: RaceType | null;
    hasFitnessBaseline: boolean;
    maxImprovementFactor?: number;
}): { trainingVdot: number; targetVdot?: number; wasCapped: boolean } {
    const maxImprovementFactor = params.maxImprovementFactor ?? 1.15;
    const distance = params.raceType ? RACE_TYPE_TO_VDOT_DIST[params.raceType] : undefined;

    if (!params.targetTime || !distance || !params.hasFitnessBaseline) {
        return { trainingVdot: params.currentVdot, wasCapped: false };
    }

    const targetVdot = calculateVdot({ distance, timeSeconds: params.targetTime });
    const maxTrainingVdot = Math.round(params.currentVdot * maxImprovementFactor * 10) / 10;

    return {
        trainingVdot: params.currentVdot,
        targetVdot: Math.min(targetVdot, maxTrainingVdot),
        wasCapped: targetVdot > maxTrainingVdot,
    };
}

export function validateTrainingPaces(params: {
    trainingVdot: number;
    raceType: RaceType | null;
    targetTime?: number | null;
}): { isValid: boolean; warnings: string[]; clampedVdot?: number } {
    const warnings: string[] = [];

    if (!params.raceType || !params.targetTime) {
        return { isValid: true, warnings: [] };
    }

    const distance = RACE_TYPE_TO_VDOT_DIST[params.raceType];
    if (!distance) {
        return { isValid: true, warnings: [] };
    }

    const distanceMeters = DISTANCES[distance];
    if (!distanceMeters) {
        return { isValid: true, warnings: [] };
    }

    const racePaceSecPerKm = (params.targetTime / distanceMeters) * 1000;
    const paces = calculateTrainingPaces(params.trainingVdot);
    const easyPaceMidpoint = (paces.easy.min + paces.easy.max) / 2;
    const thresholdPace = paces.threshold;

    const easySlowerThanRace = easyPaceMidpoint > racePaceSecPerKm;
    const thresholdFasterThanRace = thresholdPace < racePaceSecPerKm;

    if (!easySlowerThanRace) {
        warnings.push(`Easy pace midpoint (${Math.round(easyPaceMidpoint)}s/km) is faster than race pace (${Math.round(racePaceSecPerKm)}s/km)`);
    }

    if (!thresholdFasterThanRace) {
        warnings.push(`Threshold pace (${thresholdPace}s/km) is not faster than race pace (${Math.round(racePaceSecPerKm)}s/km)`);
    }

    return { isValid: warnings.length === 0, warnings };
}

export const CALIB_DISTANCE_MAP: Record<string, RaceDistance> = {
    '5K': '5K',
    'FIVE_K': '5K',
    '10K': '10K',
    'TEN_K': '10K',
    'HALF': 'HALF',
    'HALF_MARATHON': 'HALF',
    'MARATHON': 'MARATHON',
};

export function predictTimeForDist(vdot: number, distM: number): number {
    return predictRaceTime(vdot, distM);
}

export interface ResolveVdotInput {
    userId: string;
    raceType: RaceType | null;
    calibrationTime?: number | null;
    calibrationDistance?: string | null;
    calibrationFactor?: number | null;
    targetTime?: number | null;
    useActivityVdot?: boolean;
    maxHeartRate?: number | null;
    vdotCorrectionFactor?: number | null;
}

export interface ResolveVdotResult {
    currentVdot: number;
    predictedTime: number | null;
    vdotFromActivities: boolean;
    vdotConfidence: 'low' | 'medium' | 'high';
}

export async function resolveVdot(input: ResolveVdotInput): Promise<ResolveVdotResult> {
    const {
        userId,
        raceType,
        calibrationTime,
        calibrationDistance,
        targetTime,
        useActivityVdot = true,
        vdotCorrectionFactor,
    } = input;

    let currentVdot: number | null = null;
    let predictedTime: number | null = null;
    let vdotFromActivities = false;
    let vdotConfidence: 'low' | 'medium' | 'high' = 'low';

    if (calibrationTime && calibrationTime > 0 && calibrationDistance) {
        const calDist = CALIB_DISTANCE_MAP[calibrationDistance] || '5K';
        const result = analyzeRace({
            distance: calDist,
            timeSeconds: calibrationTime,
        });
        currentVdot = result.vdot;
        predictedTime = result.predictions[calDist];
        vdotConfidence = 'high';
    }

    if (!currentVdot && useActivityVdot && raceType) {
        const targetDistance = RACE_DISTANCE_MAP[raceType];

        if (targetDistance) {
            const recentRaceEffort = await prisma.activity.findFirst({
                where: {
                    userId,
                    type: 'RUN',
                    distance: {
                        gte: targetDistance * 0.9,
                        lte: targetDistance * 1.1,
                    },
                    startDate: {
                        gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
                    },
                },
                orderBy: { startDate: 'desc' },
            });

            if (recentRaceEffort) {
                const targetRaceDistance = RACE_TYPE_TO_VDOT_DIST[raceType] || '5K';
                const result = analyzeRace({
                    distance: targetRaceDistance,
                    timeSeconds: recentRaceEffort.movingTime,
                });
                currentVdot = result.vdot;
                predictedTime = result.predictions[targetRaceDistance];
                vdotConfidence = 'high';
            }
        }
    }

    if (!currentVdot && useActivityVdot) {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { vdotCorrectionFactor: true },
        });

        const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

        const runActivities = await prisma.activity.findMany({
            where: {
                userId,
                type: 'RUN',
                startDate: { gte: ninetyDaysAgo },
            },
            select: {
                startDate: true,
                distance: true,
                movingTime: true,
                type: true,
            },
            orderBy: { startDate: 'desc' },
        });

        if (runActivities.length > 0) {
            // Planning VDOT comes from the best recent PERFORMANCE (>= 5 km
            // runs, best effort, Daniels-Gilbert) — never from the HR-based
            // aerobic-fitness trend.
            const correctionFactor = vdotCorrectionFactor || user?.vdotCorrectionFactor || 1.0;
            const vdot = bestEffortVdot(runActivities, correctionFactor);
            if (vdot > 0) {
                currentVdot = vdot;
                vdotFromActivities = true;
                vdotConfidence = 'medium';
            }
        }
    }

    if (!currentVdot && targetTime && raceType) {
        const dist = RACE_TYPE_TO_VDOT_DIST[raceType];
        if (dist) {
            const result = analyzeRace({
                distance: dist,
                timeSeconds: targetTime,
            });
            currentVdot = result.vdot;
            predictedTime = result.predictions[dist];
            vdotConfidence = 'low';
        }
    }

    if (!currentVdot) {
        logger.info('No VDOT data available. Defaulting to VDOT 30.', { userId });
        currentVdot = 30.0;
        vdotConfidence = 'low';
    }

    return { currentVdot, predictedTime, vdotFromActivities, vdotConfidence };
}

export interface ResolvePhasesInput {
    planWeeks: number;
    taperWeeks?: number | null;
    peakWeeks?: number | null;
    buildWeeks?: number | null;
    isTriathlon?: boolean;
}

export interface ResolvePhasesResult {
    planWeeks: number;
    taperWeeks: number;
    peakWeeks: number;
    buildWeeks: number;
}

export function resolvePhases(input: ResolvePhasesInput): ResolvePhasesResult {
    const { planWeeks, isTriathlon } = input;
    const resolvedPlanWeeks = Math.max(4, planWeeks);

    let safeTaper = input.taperWeeks ?? (isTriathlon ? 1 : 2);
    let safePeak = input.peakWeeks ?? Math.min(4, Math.floor(resolvedPlanWeeks / 3));
    let safeBuild = input.buildWeeks ?? Math.min(4, Math.floor(resolvedPlanWeeks / 3));

    if (safeTaper + safePeak + safeBuild > resolvedPlanWeeks) {
        const proportion = resolvedPlanWeeks / (safeTaper + safePeak + safeBuild);
        safeTaper = Math.max(1, Math.round(safeTaper * proportion));
        safePeak = Math.max(1, Math.round(safePeak * proportion));
        safeBuild = Math.max(0, resolvedPlanWeeks - safeTaper - safePeak);

        if (safeBuild < 0) {
            safeBuild = 0;
            safePeak = Math.max(1, resolvedPlanWeeks - safeTaper);
            if (safeTaper + safePeak > resolvedPlanWeeks) {
                safeTaper = Math.max(0, resolvedPlanWeeks - safePeak);
            }
        }
    }

    return {
        planWeeks: resolvedPlanWeeks,
        taperWeeks: safeTaper,
        peakWeeks: safePeak,
        buildWeeks: safeBuild,
    };
}

export async function resolveStartWeeklyMileage(
    userId: string,
    providedValue: number | null | undefined,
    raceType: RaceType | null,
): Promise<number> {
    const minStart = getMinStartVolume(raceType);

    if (providedValue && providedValue > 0) {
        return Math.max(providedValue, minStart);
    }

    const twelveWeeksAgo = new Date();
    twelveWeeksAgo.setDate(twelveWeeksAgo.getDate() - 84);

    const result = await prisma.activity.aggregate({
        where: {
            userId,
            type: 'RUN',
            startDate: { gte: twelveWeeksAgo },
        },
        _sum: { distance: true },
    });

    const totalDistanceMeters = result._sum.distance ?? 0;

    const monday = (date: Date) => {
        const d = new Date(date);
        const day = d.getDay();
        const diff = day === 0 ? -6 : 1 - day;
        d.setDate(d.getDate() + diff);
        d.setHours(0, 0, 0, 0);
        return d;
    };
    const periodStart = monday(twelveWeeksAgo);
    const periodEnd = monday(new Date());
    const weeksInPeriod = Math.max(
        1,
        Math.round((periodEnd.getTime() - periodStart.getTime()) / (7 * 24 * 60 * 60 * 1000)),
    );

    const avgWeeklyMeters = totalDistanceMeters / weeksInPeriod;

    return Math.max(avgWeeklyMeters, minStart);
}

export interface SubGoalInput {
    name: string;
    sport?: 'RUN' | 'TRIATHLON' | 'CYCLING' | 'NO_RACE';
    raceType?: RaceType | null;
    raceDate?: string | null;
    priority?: 'SECONDARY' | 'TUNE_UP' | 'MILESTONE';
    targetTime?: number | null;
}

export interface CreatePlanInput {
    userId: string;
    name: string;
    raceType: RaceType | null;
    raceDate?: string | null;
    targetTime?: number | null;
    weeklyMileageGoal?: number | null;
    startWeeklyMileage?: number | null;
    planWeeks?: number | null;
    runsPerWeek?: number | null;
    ridesPerWeek?: number | null;
    strengthPerWeek?: number | null;
    swimsPerWeek?: number | null;
    taperWeeks?: number | null;
    peakWeeks?: number | null;
    buildWeeks?: number | null;
    maxLongRunKm?: number | null;
    longRunDay?: number | null;
    workoutDay?: number | null;
    swimDay?: number | null;
    restDays?: number[] | null;
    calibrationTime?: number | null;
    calibrationDistance?: string | null;
    calibrationFactor?: number | null;
    baselineVdot?: number;
    baselineFtpWatts?: number;
    matchToMyWhoosh?: boolean;
    mywhooshPlanId?: string | null;
    planStartDate?: string | null;
    deactivateExisting?: boolean;
    sport?: PlanSport;
    planSource?: string;
    creationMode?: PlanCreationMode;
    backyardLoopDistM?: number | null;
    backyardLoopTimeS?: number | null;
    targetLaps?: number | null;
    customDistanceM?: number | null;
    customSwimDistM?: number | null;
    customBikeDistM?: number | null;
    customRunDistM?: number | null;
    subGoals?: SubGoalInput[];
    maxHeartRate?: number | null;
    restingHeartRate?: number | null;
    thresholdHeartRate?: number | null;
    thresholdPaceSecondsPerKm?: number | null;
    hrZoneMethod?: string | null;
    hrZone1Max?: number | null;
    hrZone2Max?: number | null;
    hrZone3Max?: number | null;
    hrZone4Max?: number | null;
    hrZone5Max?: number | null;
    hrZone6Max?: number | null;
    hrMax?: number | null;
    hrRest?: number | null;
    skipGenerator?: boolean;
    isActive?: boolean;
    trainingFocus?: string | null;
    priority?: GoalPriority;
    parentGoalId?: string | null;
    phaseBlocks?: unknown[] | null;
    targetWeeklyTss?: number | null;
    weeklyBikeTssGoal?: number | null;
    weeklySwimMetersGoal?: number | null;
    customWorkoutRows?: Array<(goalId: string, vdot: number, ftpWatts: number) => Record<string, any>>;
}

export interface CreatePlanResult {
    goal: Awaited<ReturnType<typeof prisma.goal.create>> & { workouts?: Awaited<ReturnType<typeof prisma.workout.findMany>> };
    subGoals?: Awaited<ReturnType<typeof prisma.goal.findMany>> & { subGoalId?: string }[];
    importedWorkoutIds?: any[];
    vdot: number;
}

const TRIATHLON_RACE_TYPES = new Set<RaceType>([
    'SPRINT_TRI', 'OLYMPIC_TRI', 'HALF_IRONMAN', 'FULL_IRONMAN', 'CUSTOM_TRI',
]);

function resolveDbSport(sport: 'RUN' | 'TRIATHLON' | 'CYCLING' | 'NO_RACE'): PlanSport {
    if (sport === 'NO_RACE') return 'RUN';
    if (sport === 'CYCLING') return 'TRIATHLON';
    return sport;
}

function resolveSubGoalSport(
    parentSport: 'RUN' | 'TRIATHLON' | 'CYCLING' | 'NO_RACE',
    subGoalSport?: 'RUN' | 'TRIATHLON' | 'CYCLING' | 'NO_RACE',
    raceType?: RaceType | null,
): PlanSport {
    if (subGoalSport) return resolveDbSport(subGoalSport);
    if (raceType) return TRIATHLON_RACE_TYPES.has(raceType) ? 'TRIATHLON' : 'RUN';
    return resolveDbSport(parentSport);
}

/**
 * Creates a training plan with workouts.
 *
 * UNIT CONTRACT:
 * - weeklyMileageGoal: METERS (stored in DB as meters)
 * - maxLongRunKm: KILOMETERS (despite the km suffix, converted internally)
 * - All workout targetDistance: METERS
 * - All workout targetPace: SECONDS PER KM
 */
export async function createPlanWithWorkouts(input: CreatePlanInput): Promise<CreatePlanResult> {
    const {
        userId, name, raceType, raceDate, targetTime,
        runsPerWeek, ridesPerWeek, strengthPerWeek, swimsPerWeek,
        maxLongRunKm,
        longRunDay, workoutDay, swimDay, restDays,
        calibrationTime, calibrationDistance, calibrationFactor,
        matchToMyWhoosh, mywhooshPlanId,
        planStartDate, deactivateExisting = true,
        sport, planSource, creationMode,
        backyardLoopDistM, backyardLoopTimeS, targetLaps, customDistanceM,
        customSwimDistM, customBikeDistM, customRunDistM,
        subGoals,
        startWeeklyMileage,
        thresholdHeartRate,
        thresholdPaceSecondsPerKm,
        hrZoneMethod,
        hrZone1Max,
        hrZone2Max,
        hrZone3Max,
        hrZone4Max,
        hrZone5Max,
        hrZone6Max,
        hrMax,
        hrRest,
        maxHeartRate,
        restingHeartRate,
    } = input;

    let weeklyMileageGoal = input.weeklyMileageGoal ?? null;

    // Sanity check: weeklyMileageGoal should be in meters (> 1000 for any
    // reasonable training plan). If it's < 200, it was likely passed in km.
    if (weeklyMileageGoal && weeklyMileageGoal > 0 && weeklyMileageGoal < 200) {
        console.warn(`weeklyMileageGoal=${weeklyMileageGoal} appears to be in km, not meters. Auto-converting.`);
        weeklyMileageGoal = weeklyMileageGoal * 1000;
    }

    const isNoRace = !raceType;
    const effectiveSport = sport || 'RUN';

    if (input.skipGenerator) {
        const userThresholds = await prisma.user.findUnique({
            where: { id: userId },
            select: { ftpWatts: true, swimCssSecPer100m: true },
        });
        const ftpWatts = userThresholds?.ftpWatts || 200;
        const vdot = 45;
        const isActive = input.isActive !== undefined ? Boolean(input.isActive) : true;
        const startDate = planStartDate ? new Date(planStartDate) : new Date();
        const raceDateObj = raceDate ? new Date(raceDate) : null;
        const planWeeks =
            input.planWeeks ??
            (raceDateObj
                ? Math.max(1, Math.min(MAX_PLAN_WEEKS, Math.ceil((raceDateObj.getTime() - startDate.getTime()) / MS_PER_WEEK)))
                : 12);

        const created = await prisma.$transaction(async (tx) => {
            if (deactivateExisting && typeof tx.goal.updateMany === 'function') {
                await tx.goal.updateMany({
                    where: { userId, isActive: true },
                    data: { isActive: false },
                });
            }

            const goal = await tx.goal.create({
                data: {
                    userId,
                    name: String(name).trim(),
                    sport: effectiveSport,
                    raceType: raceType ?? null,
                    planStartDate: startDate,
                    raceDate: raceDateObj,
                    planWeeks,
                    isActive,
                    creationMode: creationMode ?? PlanCreationMode.AI_ASSISTED,
                    planSource: planSource ?? 'custom',
                    trainingFocus: input.trainingFocus ?? null,
                    runsPerWeek: runsPerWeek ?? 4,
                    ridesPerWeek: ridesPerWeek ?? 0,
                    swimsPerWeek: swimsPerWeek ?? 0,
                    strengthPerWeek: strengthPerWeek ?? 0,
                    restDays: restDays ?? [1, 5],
                    longRunDay: longRunDay ?? 0,
                    workoutDay: workoutDay ?? 3,
                    swimDay: swimDay ?? null,
                    ftpAtCreation: ftpWatts,
                    swimCssAtCreation: userThresholds?.swimCssSecPer100m ?? null,
                    currentVdot: vdot,
                    targetWeeklyTss: input.targetWeeklyTss ?? null,
                    weeklyBikeTssGoal: input.weeklyBikeTssGoal ?? null,
                    weeklyMileageGoal: weeklyMileageGoal ?? null,
                    weeklySwimMetersGoal: input.weeklySwimMetersGoal ?? null,
                    customDistanceM: customDistanceM ?? null,
                    customBikeDistM: customBikeDistM ?? null,
                    customRunDistM: customRunDistM ?? null,
                    customSwimDistM: customSwimDistM ?? null,
                    priority: input.priority ?? GoalPriority.PRIMARY,
                    parentGoalId: input.parentGoalId ?? null,
                    phaseBlocks: (input.phaseBlocks ?? []) as Prisma.InputJsonValue,
                },
            });

            const importedWorkoutIds: any[] = [];
            if (Array.isArray(input.customWorkoutRows) && input.customWorkoutRows.length > 0) {
                for (const buildRow of input.customWorkoutRows) {
                    const row = buildRow(goal.id, vdot, ftpWatts);
                    const w = await tx.workout.create({ data: row as any });
                    importedWorkoutIds.push({
                        id: w?.id ?? `custom-${importedWorkoutIds.length + 1}`,
                        scheduledDate: row.scheduledDate instanceof Date ? row.scheduledDate.toISOString().split('T')[0] : String(row.scheduledDate),
                        sport: row.sport,
                        workoutType: row.workoutType,
                        customName: row.customName,
                        plannedTss: row.plannedTss,
                    });
                }
            }

            return { goal, importedWorkoutIds };
        });

        return {
            goal: created.goal,
            importedWorkoutIds: created.importedWorkoutIds,
            vdot,
        };
    }

    const userUpdateData: Parameters<typeof prisma.user.update>[0]['data'] = {};
    const resolvedHrMaxForProfile = hrMax ?? maxHeartRate ?? null;
    const resolvedHrRestForProfile = hrRest ?? restingHeartRate ?? null;
    if (calibrationFactor && calibrationFactor > 0) {
        userUpdateData.vdotCorrectionFactor = calibrationFactor;
        if (calibrationFactor !== 1.0) {
            userUpdateData.autoRevolvingVo2max = null;
            userUpdateData.autoRevolvingCalculatedAt = null;
        }
    }
    if (resolvedHrMaxForProfile != null) userUpdateData.hrMax = resolvedHrMaxForProfile;
    if (resolvedHrRestForProfile != null) userUpdateData.hrRest = resolvedHrRestForProfile;
    if (thresholdHeartRate != null) userUpdateData.thresholdHeartRate = thresholdHeartRate;
    if (thresholdPaceSecondsPerKm != null) userUpdateData.thresholdPace = Math.round(thresholdPaceSecondsPerKm);
    // Persist calibration reference race data so the settings form can restore it
    if (calibrationTime && calibrationTime > 0 && calibrationDistance) {
        userUpdateData.vdotReferenceRaceTime = Math.round(calibrationTime);
        userUpdateData.vdotReferenceRaceType = calibrationDistance;
        userUpdateData.vdotReferenceRaceDate = new Date();
    }
    if (hrZone1Max != null) userUpdateData.hrZone1Max = hrZone1Max;
    if (hrZone2Max != null) userUpdateData.hrZone2Max = hrZone2Max;
    if (hrZone3Max != null) userUpdateData.hrZone3Max = hrZone3Max;
    if (hrZone4Max != null) userUpdateData.hrZone4Max = hrZone4Max;
    if (hrZone5Max != null) userUpdateData.hrZone5Max = hrZone5Max;
    if (hrZone6Max != null) userUpdateData.hrZone6Max = hrZone6Max;

    const now = new Date();
    const pStartDate = planStartDate ? new Date(planStartDate) : now;
    const startDate = pStartDate > now ? pStartDate : now;

    let totalWeeks: number;
    if (isNoRace) {
        totalWeeks = Math.min(MAX_PLAN_WEEKS, input.planWeeks || 12);
    } else if (raceDate) {
        const rDate = new Date(raceDate);
        totalWeeks = Math.min(MAX_PLAN_WEEKS, Math.max(4, Math.ceil((rDate.getTime() - startDate.getTime()) / MS_PER_WEEK)));
    } else {
        totalWeeks = 12;
    }

    const resolvedPlanWeeks = Math.min(MAX_PLAN_WEEKS, Math.max(4, totalWeeks));

    const phases = resolvePhases({
        planWeeks: resolvedPlanWeeks,
        taperWeeks: input.taperWeeks,
        peakWeeks: input.peakWeeks,
        buildWeeks: input.buildWeeks,
        isTriathlon: effectiveSport === 'TRIATHLON',
    });

    const { currentVdot, vdotFromActivities } = input.baselineVdot !== undefined
        ? { currentVdot: input.baselineVdot, vdotFromActivities: false }
        : await resolveVdot({
            userId,
            raceType: raceType ?? null,
            calibrationTime,
            calibrationDistance,
            calibrationFactor,
            targetTime,
            useActivityVdot: true,
            maxHeartRate: hrMax ?? maxHeartRate ?? null,
            vdotCorrectionFactor: calibrationFactor ?? null,
        });

    const effectiveVdot = currentVdot;

    // Task A2 threshold snapshots: prefer the athlete's stored thresholds,
    // falling back to VDOT-derived estimates (mirrors buildStructuredStepsForWorkout).
    const userThresholds = await prisma.user.findUnique({
        where: { id: userId },
        select: { ftpWatts: true, swimCssSecPer100m: true, weight: true },
    });
    const ftpAtCreation = input.baselineFtpWatts ?? userThresholds?.ftpWatts ?? estimateBikeFtpFromVdot(effectiveVdot, userThresholds?.weight ?? 70);
    const swimCssAtCreation = userThresholds?.swimCssSecPer100m ?? estimateSwimPaceFromVdot(effectiveVdot);

    const trainingVdotResult = resolveTrainingVdotForGoal({
        currentVdot: effectiveVdot,
        targetTime,
        raceType: raceType ?? null,
        hasFitnessBaseline: Boolean(input.baselineVdot || vdotFromActivities || calibrationTime),
    });
    const trainingVdot = trainingVdotResult.trainingVdot;
    if (trainingVdotResult.wasCapped) {
        logger.warn('Target time VDOT exceeds safe progression cap; capping training paces', {
            userId,
            raceType,
            currentVdot: effectiveVdot,
            targetVdot: trainingVdotResult.targetVdot,
            trainingVdot,
        });
    }

    let calculatedTargetTime: number | null = null;
    if (!targetTime && currentVdot && raceType) {
        const projectionDistance = RACE_TYPE_TO_VDOT_DIST[raceType] || 'MARATHON';
        const planSettings: PlanSettings = {
            durationWeeks: phases.planWeeks,
            runsPerWeek: runsPerWeek ?? 4,
            weeklyMileageGoal: (weeklyMileageGoal || 40000) / 1000,
            raceDistance: projectionDistance,
            taperWeeks: phases.taperWeeks,
            peakWeeks: phases.peakWeeks,
            buildWeeks: phases.buildWeeks,
        };
        const projection = calculateProjectedGoalTime(currentVdot, planSettings, 70);
        calculatedTargetTime = projection.projectedTime;
    }

    const paceValidation = validateTrainingPaces({
        trainingVdot,
        raceType: raceType ?? null,
        targetTime: targetTime || calculatedTargetTime,
    });
    const effectiveTrainingVdot = trainingVdot;
    if (!paceValidation.isValid) {
        logger.warn('Training paces differ from target time expectation; keeping fitness-derived VDOT', {
            userId,
            trainingVdot,
            warnings: paceValidation.warnings,
        });
    }

    const finalRaceDate = raceDate ? new Date(raceDate) : new Date(startDate.getTime() + resolvedPlanWeeks * 7 * 24 * 60 * 60 * 1000);

    const resolvedStartMileage = await resolveStartWeeklyMileage(
        userId,
        startWeeklyMileage,
        raceType ?? null,
    );

    const computedBackyardLoopTimeS = backyardLoopDistM && backyardLoopDistM > 0
        ? predictTimeForDist(effectiveVdot, backyardLoopDistM)
        : null;

    const goalData: Parameters<typeof prisma.goal.create>[0]['data'] = {
        userId,
        name,
        raceType: raceType ?? null,
        raceDate: raceDate ? new Date(raceDate) : null,
        planStartDate: planStartDate ? new Date(planStartDate) : null,
        targetTime: targetTime || calculatedTargetTime || null,
        weeklyMileageGoal: weeklyMileageGoal || null,
        planWeeks: phases.planWeeks,
        runsPerWeek: runsPerWeek ?? 4,
        ridesPerWeek: ridesPerWeek ?? 0,
        strengthPerWeek: strengthPerWeek ?? 0,
        swimsPerWeek: swimsPerWeek ?? 0,
        taperWeeks: phases.taperWeeks,
        peakWeeks: phases.peakWeeks,
        buildWeeks: phases.buildWeeks,
        longRunDay: longRunDay ?? 0,
        workoutDay: workoutDay ?? 3,
        swimDay: typeof swimDay === 'number' ? swimDay : null,
        currentVdot: effectiveVdot,
        ...(Array.isArray(restDays) && { restDays }),
        sport: effectiveSport,
        ...(planSource && { planSource }),
        ...(creationMode && { creationMode }),
        ...(backyardLoopDistM && backyardLoopDistM > 0 && { backyardLoopDistM }),
        ...(computedBackyardLoopTimeS && { backyardLoopTimeS: computedBackyardLoopTimeS }),
        ...(backyardLoopTimeS && !computedBackyardLoopTimeS && { backyardLoopTimeS }),
        ...(targetLaps && { targetLaps }),
        ...(customDistanceM != null && { customDistanceM }),
        ...(customSwimDistM != null && { customSwimDistM }),
        ...(customBikeDistM != null && { customBikeDistM }),
        ...(customRunDistM != null && { customRunDistM }),
    };

    const planConfig: PlanConfig = {
        vdot: effectiveTrainingVdot,
        targetVdot: trainingVdotResult.targetVdot ?? null,
        targetTime: targetTime ?? calculatedTargetTime ?? null,
        raceType: raceType ?? null,
        raceDate: finalRaceDate,
        startDate,
        sport: effectiveSport,
        runsPerWeek: runsPerWeek ?? 4,
        ridesPerWeek: ridesPerWeek ?? (effectiveSport === 'TRIATHLON' ? 2 : 0),
        strengthPerWeek: strengthPerWeek ?? 0,
        swimsPerWeek: swimsPerWeek ?? (effectiveSport === 'TRIATHLON' ? 2 : 0),
        weeklyMileageGoal: weeklyMileageGoal || null,
        startWeeklyMileage: resolvedStartMileage,
        taperWeeks: phases.taperWeeks,
        peakWeeks: phases.peakWeeks,
        buildWeeks: phases.buildWeeks,
        maxLongRunKm: maxLongRunKm ?? undefined,
        longRunDay: longRunDay ?? 0,
        workoutDay: workoutDay ?? 3,
        swimDay: typeof swimDay === 'number' ? swimDay : undefined,
        restDays: Array.isArray(restDays) ? restDays : undefined,
        weeksTotal: resolvedPlanWeeks,
        thresholdHeartRate: thresholdHeartRate ?? null,
        hrZoneMethod: hrZoneMethod ?? null,
        hrZone1Max: hrZone1Max ?? null,
        hrZone2Max: hrZone2Max ?? null,
        hrZone3Max: hrZone3Max ?? null,
        hrZone4Max: hrZone4Max ?? null,
        hrZone5Max: hrZone5Max ?? null,
        hrZone6Max: hrZone6Max ?? null,
        hrMax: hrMax ?? maxHeartRate ?? null,
        hrRest: hrRest ?? restingHeartRate ?? null,
        customDistanceM: customDistanceM ?? null,
        customSwimDistM: customSwimDistM ?? undefined,
        customBikeDistM: customBikeDistM ?? undefined,
        customRunDistM: customRunDistM ?? undefined,
        matchToMyWhoosh: matchToMyWhoosh ?? false,
        mywhooshPlanId: mywhooshPlanId ?? null,
        ftpWatts: ftpAtCreation,
        swimCssSecPer100m: swimCssAtCreation,
        weightKg: userThresholds?.weight ?? 70,
    };

    const workouts = generateTrainingPlan(planConfig);

    // Task A2: per-workout planned TSS, plan-level phaseBlocks, and peak
    // weekly volume/TSS targets — computed from the generated workouts so the
    // Goal row persists the full structured plan metadata at creation time.
    for (const w of workouts) {
        if (w.plannedTss == null) {
            w.plannedTss = calculateWorkoutPlannedTss({
                workoutType: w.type as WorkoutType,
                sport: w.sport ?? null,
                targetDistance: w.totalDistance,
                targetDuration: w.targetDuration ?? null,
                targetPace: w.targetPace ?? null,
                structuredSteps: w.structuredSteps ?? null,
                ftpWatts: ftpAtCreation,
            });
        }
    }
    const phaseBlocks = buildPlanPhaseBlocks(planConfig, workouts);
    const weeklyGoals = computePlanWeeklyVolumeGoals(planConfig, workouts);

    const resolvedPhaseBlocks = input.phaseBlocks !== undefined ? (input.phaseBlocks ?? []) : phaseBlocks;
    if (!workouts.length && deactivateExisting) {
        throw new Error('Plan generation returned 0 workouts');
    }

    // Finish generation before taking locks on the athlete's active plans.
    const pendingSubGoals: Array<{ sg: SubGoalInput; subGoalSport: PlanSport; workouts: GeneratedWorkout[] }> = [];
    if (subGoals && Array.isArray(subGoals) && subGoals.length > 0) {
        for (const sg of subGoals) {
            if (!sg.name || typeof sg.name !== 'string' || !sg.name.trim()) continue;

            const subGoalSport = resolveSubGoalSport(
                effectiveSport === 'TRIATHLON' ? 'TRIATHLON' : (isNoRace ? 'NO_RACE' : 'RUN'),
                sg.sport,
                sg.raceType,
            );

            let subGoalWorkouts: GeneratedWorkout[] = [];
            if (sg.raceType && sg.raceDate) {
                const subRaceDate = new Date(sg.raceDate);
                if (subRaceDate > now) {
                    const weeksAvailable = Math.min(MAX_PLAN_WEEKS, Math.max(1, Math.ceil((subRaceDate.getTime() - startDate.getTime()) / MS_PER_WEEK)));
                    const priority = sg.priority || 'SECONDARY';
                    const subPhaseWeeks = Math.max(1, weeksAvailable - 1);
                    const subTaper = Math.min(priority === 'TUNE_UP' ? 1 : phases.taperWeeks, subPhaseWeeks);
                    const subPeak = Math.min(phases.peakWeeks, Math.max(0, Math.floor(subPhaseWeeks / 3)));
                    const subBuild = Math.min(phases.buildWeeks, Math.max(0, subPhaseWeeks - subTaper - subPeak));

                    const subWorkouts = generateTrainingPlan({
                        vdot: effectiveTrainingVdot,
                        targetVdot: trainingVdotResult.targetVdot ?? null,
                        targetTime: sg.targetTime ?? null,
                        raceType: sg.raceType as RaceType,
                        raceDate: subRaceDate,
                        startDate,
                        sport: subGoalSport,
                        runsPerWeek: runsPerWeek ?? 4,
                        ridesPerWeek: ridesPerWeek ?? (subGoalSport === 'TRIATHLON' ? 2 : 0),
                        swimsPerWeek: swimsPerWeek ?? (subGoalSport === 'TRIATHLON' ? 2 : 0),
                        strengthPerWeek: strengthPerWeek ?? 0,
                        weeklyMileageGoal: weeklyMileageGoal ?? null,
                        startWeeklyMileage: resolvedStartMileage,
                        taperWeeks: subTaper,
                        peakWeeks: subPeak,
                        buildWeeks: subBuild,
                        longRunDay: longRunDay ?? 0,
                        workoutDay: workoutDay ?? 3,
                        swimDay: swimDay ?? undefined,
                        restDays: restDays ?? undefined,
                        weeksTotal: weeksAvailable,
                        thresholdHeartRate: thresholdHeartRate ?? null,
                        hrZoneMethod: hrZoneMethod ?? null,
                        hrZone1Max: hrZone1Max ?? null,
                        hrZone2Max: hrZone2Max ?? null,
                        hrZone3Max: hrZone3Max ?? null,
                        hrZone4Max: hrZone4Max ?? null,
                        hrZone5Max: hrZone5Max ?? null,
                        hrZone6Max: hrZone6Max ?? null,
                        hrMax: hrMax ?? maxHeartRate ?? null,
                        hrRest: hrRest ?? restingHeartRate ?? null,
                        ftpWatts: ftpAtCreation,
                        swimCssSecPer100m: swimCssAtCreation,
                        weightKg: userThresholds?.weight ?? 70,
                    });

                    const parentRaceDate = raceDate ? new Date(raceDate) : null;
                    subGoalWorkouts = parentRaceDate
                        ? subWorkouts.filter(w => w.date <= parentRaceDate)
                        : subWorkouts;
                }
            }
            pendingSubGoals.push({ sg, subGoalSport, workouts: subGoalWorkouts });
        }
    }

    return prisma.$transaction(async (tx) => {
        if (Object.keys(userUpdateData).length > 0) {
            await tx.user.update({ where: { id: userId }, data: userUpdateData });
        }
        if (deactivateExisting) {
            await tx.goal.updateMany({
                where: { userId, isActive: true },
                data: { isActive: false, completedAt: new Date() },
            });
        }

        const goal = await tx.goal.create({
            data: {
                ...goalData,
                ftpAtCreation,
                swimCssAtCreation,
                weeklyBikeTssGoal: input.weeklyBikeTssGoal !== undefined ? input.weeklyBikeTssGoal : weeklyGoals.bikeTss,
                weeklySwimMetersGoal: input.weeklySwimMetersGoal !== undefined ? input.weeklySwimMetersGoal : weeklyGoals.swimMeters,
                targetWeeklyTss: input.targetWeeklyTss !== undefined ? input.targetWeeklyTss : weeklyGoals.totalTss,
                ...(resolvedPhaseBlocks.length > 0 && { phaseBlocks: resolvedPhaseBlocks as unknown as Prisma.InputJsonValue }),
            },
        });

        if (workouts.length > 0) {
            // Hard backstop on rows per createMany: the clamped horizon bounds
            // generation, and this cap guarantees no caller can persist more
            // than MAX_PERSISTED_WORKOUTS rows in one request.
            const boundedWorkouts = workouts.length > MAX_PERSISTED_WORKOUTS
                ? workouts.slice(0, MAX_PERSISTED_WORKOUTS)
                : workouts;
            await tx.workout.createMany({
                data: mapWorkoutsForDb(boundedWorkouts, { goalId: goal.id, ftpWatts: ftpAtCreation }),
            });
        } else {
            logger.warn('Plan generation returned 0 workouts', {
                userId,
                goalId: goal.id,
                vdot: effectiveVdot,
                raceType,
                planWeeks: phases.planWeeks,
            });
        }

        const createdSubGoals: Awaited<ReturnType<typeof tx.goal.create>>[] = [];

        for (const { sg, subGoalSport, workouts: subGoalWorkouts } of pendingSubGoals) {
            const subGoal = await tx.goal.create({
                data: {
                    userId,
                    name: sg.name.trim(),
                    parentGoalId: goal.id,
                    sport: subGoalSport,
                    raceType: sg.raceType || null,
                    raceDate: sg.raceDate ? new Date(sg.raceDate) : null,
                    priority: sg.priority || 'SECONDARY',
                    planSource: planSource || 'advanced',
                    creationMode: creationMode || 'EXPERT_MANUAL',
                    currentVdot: effectiveVdot,
                    targetTime: sg.targetTime ?? null,
                },
            });

            createdSubGoals.push(subGoal);

            if (subGoalWorkouts.length > 0) {
                await tx.workout.createMany({
                    data: mapWorkoutsForDb(subGoalWorkouts.slice(0, MAX_PERSISTED_WORKOUTS), {
                        goalId: goal.id,
                        subGoalId: subGoal.id,
                        descriptionPrefix: `[${sg.name.trim()}] `,
                        ftpWatts: ftpAtCreation,
                    }),
                });
            }
        }

        const goalWithWorkouts = await tx.goal.findUnique({
            where: { id: goal.id },
            include: {
                // Bounded response: never serialize more workouts than the
                // creation path can persist, so the HTTP payload stays bounded
                // no matter what the inputs claimed.
                workouts: { orderBy: { scheduledDate: 'asc' }, take: MAX_PERSISTED_WORKOUTS },
                ...(createdSubGoals.length > 0 && {
                    subGoals: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
                }),
            },
        });

        return {
            goal: goalWithWorkouts ?? goal,
            subGoals: createdSubGoals.length > 0 ? createdSubGoals : undefined,
            vdot: effectiveVdot,
        };
    }, { timeout: 30_000 });
}

export interface RegenerateGoalPlanParams {
    goalId: string;
    planConfig: PlanConfig;
    updatePlanStartDate?: boolean;
    preserveAfterCutoff?: Date;
    firstPendingDate?: Date | null;
    /** Joins the caller's open transaction instead of opening its own. */
    db?: ServerPrisma.TransactionClient;
}

export interface RegenerateGoalPlanResult {
    generatedCount: number;
    insertedCount: number;
}

export async function regenerateGoalPlan(params: RegenerateGoalPlanParams): Promise<RegenerateGoalPlanResult> {
    const { goalId, planConfig, updatePlanStartDate, preserveAfterCutoff, firstPendingDate, db } = params;

    const generated = generateTrainingPlan(planConfig);
    for (const w of generated) {
        if (w.plannedTss == null) {
            w.plannedTss = calculateWorkoutPlannedTss({
                workoutType: w.type as WorkoutType,
                sport: w.sport ?? null,
                targetDistance: w.totalDistance,
                targetDuration: w.targetDuration ?? null,
                targetPace: w.targetPace ?? null,
                structuredSteps: w.structuredSteps ?? null,
                ftpWatts: planConfig.ftpWatts,
            });
        }
    }
    const phaseBlocks = buildPlanPhaseBlocks(planConfig, generated);
    const weeklyGoals = computePlanWeeklyVolumeGoals(planConfig, generated);

    const replacePlan = async (tx: ServerPrisma.TransactionClient): Promise<RegenerateGoalPlanResult> => {
        // Revisioned-move lock order: the Goal row is locked before any
        // Workout row is touched. Regeneration replaces the plan without
        // revision checks, so an enrolled plan is refused here, under that
        // lock, instead of halfway through the replacement.
        const locked = await lockGoalForWorkoutWrite(tx, goalId, { includeDeleted: true });
        if (locked?.requireWorkoutRevisions) throw new WorkoutRevisionRequiredError();

        const lastCompletedWorkout = tx.workout.findFirst
            ? await tx.workout.findFirst({
                  where: preserveAfterCutoff
                      ? { goalId, OR: [{ isCompleted: true }, { linkedActivityId: { not: null } }] }
                      : { goalId, isCompleted: true },
                  orderBy: { scheduledDate: 'desc' },
                  select: { scheduledDate: true },
              })
            : null;

        const workoutsToInsert = preserveAfterCutoff
            ? lastCompletedWorkout?.scheduledDate
                ? generated.filter(
                      (w) =>
                          new Date(w.date).getTime() >= preserveAfterCutoff.getTime() &&
                          new Date(w.date).getTime() > new Date(lastCompletedWorkout.scheduledDate).getTime()
                  )
                : generated.filter((w) => new Date(w.date).getTime() >= preserveAfterCutoff.getTime())
            : lastCompletedWorkout?.scheduledDate && lastCompletedWorkout.scheduledDate !== firstPendingDate
              ? generated.filter((w) => new Date(w.date).getTime() > new Date(lastCompletedWorkout.scheduledDate).getTime())
              : generated;

        await tx.workout.deleteMany({
            where: preserveAfterCutoff
                ? {
                      goalId,
                      isCompleted: false,
                      linkedActivityId: null,
                      scheduledDate: {
                          gte: preserveAfterCutoff,
                          ...(lastCompletedWorkout?.scheduledDate && { gt: lastCompletedWorkout.scheduledDate }),
                      },
                  }
                : { goalId, isCompleted: false },
        });
        await tx.goal.update({
            where: { id: goalId },
            data: {
                sport: planConfig.sport,
                raceType: planConfig.raceType,
                raceDate: planConfig.raceDate,
                ...(updatePlanStartDate && {
                    planStartDate: planConfig.startDate,
                    longRunDay: planConfig.longRunDay,
                    workoutDay: planConfig.workoutDay,
                    swimDay: typeof planConfig.swimDay === 'number' ? planConfig.swimDay : null,
                    ...(planConfig.restDays && { restDays: planConfig.restDays }),
                }),
                planWeeks: planConfig.weeksTotal,
                currentVdot: planConfig.vdot,
                ftpAtCreation: planConfig.ftpWatts,
                swimCssAtCreation: planConfig.swimCssSecPer100m,
                runsPerWeek: planConfig.runsPerWeek,
                ridesPerWeek: planConfig.ridesPerWeek,
                swimsPerWeek: planConfig.swimsPerWeek,
                strengthPerWeek: planConfig.strengthPerWeek,
                weeklyMileageGoal: planConfig.weeklyMileageGoal,
                buildWeeks: planConfig.buildWeeks,
                peakWeeks: planConfig.peakWeeks,
                taperWeeks: planConfig.taperWeeks,
                weeklyBikeTssGoal: weeklyGoals.bikeTss,
                weeklySwimMetersGoal: weeklyGoals.swimMeters,
                targetWeeklyTss: weeklyGoals.totalTss,
                ...(phaseBlocks.length > 0 && { phaseBlocks: phaseBlocks as unknown as Prisma.InputJsonValue }),
            },
        });
        if (workoutsToInsert.length > 0) {
            await tx.workout.createMany({
                data: mapWorkoutsForDb(workoutsToInsert, { goalId, ftpWatts: planConfig.ftpWatts }),
            });
        }

        return { generatedCount: generated.length, insertedCount: workoutsToInsert.length };
    };

    return db ? replacePlan(db) : prisma.$transaction(replacePlan);
}
