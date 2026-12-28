/**
 * Shared TypeScript types for RunFlow application
 * Replaces all 'any' types throughout the codebase
 */

import { ActivityType } from '@/generated/prisma/browser';
export { ActivityType } from '@/generated/prisma/browser';

// ============================================
// Activity Type Utilities (M-09)
// ============================================

/**
 * Normalize activity type to uppercase for consistent comparison
 * Use this instead of inline toUpperCase() calls for consistency
 */
export function normalizeActivityType(type: string | null | undefined): string {
    return (type || 'OTHER').toUpperCase();
}

/**
 * Check if activity type is a running activity
 */
export function isRunningActivity(type: string | null | undefined): boolean {
    const normalized = normalizeActivityType(type);
    return ['RUN', 'VIRTUAL_RUN', 'TRAIL_RUN'].includes(normalized);
}

/**
 * Check if activity type is a cycling activity
 */
export function isCyclingActivity(type: string | null | undefined): boolean {
    const normalized = normalizeActivityType(type);
    return ['RIDE', 'VIRTUAL_RIDE', 'CYCLING', 'INDOOR_CYCLING'].includes(normalized);
}

/**
 * Check if activity type is cross-training (non-running cardio)
 */
export function isCrossTrainingActivity(type: string | null | undefined): boolean {
    const normalized = normalizeActivityType(type);
    return isCyclingActivity(normalized) || isSwimmingActivity(normalized) || ['ROWING', 'ELLIPTICAL', 'WORKOUT'].includes(normalized);
}

/**
 * Check if activity type is a swimming activity
 */
export function isSwimmingActivity(type: string | null | undefined): boolean {
    const normalized = normalizeActivityType(type);
    return ['SWIM'].includes(normalized);
}

// ============================================
// Activity Types
// ============================================

/**
 * Activity data from the API/database
 */
export interface Activity {
    id: string;
    source?: string | null;
    stravaId: string | bigint | null;
    userId: string;
    type: ActivityType;
    actualRpe?: number | null;
    feel?: string | null;
    gearId?: string | null;
    sportType: string | null;
    name: string;
    description: string | null;
    startDate: string | Date;
    timezone: string | null;
    distance: number;
    movingTime: number;
    elapsedTime: number;
    averageSpeed: number | null;
    maxSpeed: number | null;
    gradeAdjustedSpeed: number | null;
    averageHr: number | null;
    maxHr: number | null;
    averageCadence: number | null;
    hasHeartrate: boolean;
    totalElevation: number | null;
    elevHigh: number | null;
    elevLow: number | null;
    calories: number | null;
    trimp: number | null;
    runningTss: number | null;
    estimatedVdot: number | null;
    hrZone1Time: number | null;
    hrZone2Time: number | null;
    hrZone3Time: number | null;
    hrZone4Time: number | null;
    hrZone5Time: number | null;
    hrZone6Time: number | null;
    hrZone7Time: number | null;
    streams: ActivityStreams | null;
    trainingType: WorkoutType | null;
    createdAt: string | Date;
    updatedAt: string | Date;
}

/**
 * Activity streams data (GPS, HR, etc.) from Strava or Health Connect
 */
export interface ActivityStreams {
    time: number[];           // Seconds since start
    distance?: number[];       // Meters from start
    latlng?: [number, number][]; // GPS coordinates
    altitude?: number[];       // Elevation in meters
    heartrate?: number[];      // Heart rate in bpm
    cadence?: number[];        // Steps per minute (running)
    velocity_smooth?: number[]; // Smoothed speed m/s
    grade_smooth?: number[];   // Grade/slope percentage
    watts?: number[];          // Power in watts (if available)
}

/**
 * Lightweight activity type for calculations
 * Used by runalyze.ts metrics
 */
export interface ActivityForCalculation {
    startDate: string | Date;
    distance: number;
    movingTime: number;
    averageHr?: number | null;
    hasHeartrate: boolean;
    type?: string;
    hrZone2Time?: number | null;
    hrZone3Time?: number | null;
    hrZone4Time?: number | null;
}

// ============================================
// Goal Types
// ============================================

export type RaceType =
    | 'FIVE_K'
    | 'TEN_K'
    | 'HALF_MARATHON'
    | 'MARATHON'
    | 'FIFTY_K'
    | 'FIFTY_MILE'
    | 'HUNDRED_K'
    | 'HUNDRED_MILE'
    | 'TWELVE_HOUR'
    | 'TWENTY_FOUR_HOUR'
    | 'BACKYARD_ULTRA'
    | 'CUSTOM_DISTANCE'
    | 'SPRINT_TRI'
    | 'OLYMPIC_TRI'
    | 'HALF_IRONMAN'
    | 'FULL_IRONMAN'
    | 'CUSTOM_TRI';

export interface Goal {
    id: string;
    userId: string;
    name: string;
    raceType: RaceType;
    raceDate: string | Date;
    targetTime: number | null;
    currentVdot: number | null;
    predictedTime: number | null;
    marathonShapeFactor: number;
    weeklyMileageGoal: number | null;
    planWeeks: number;
    runsPerWeek: number;
    ridesPerWeek: number;
    strengthPerWeek: number;
    swimsPerWeek: number;
    taperWeeks?: number;
    peakWeeks?: number;
    buildWeeks?: number;
    longRunDay?: number;
    workoutDay?: number;
    restDays?: number[];
    planStartDate?: string | Date | null;
    isActive: boolean;
    completedAt: string | Date | null;
    deletedAt?: string | Date | null;
    workouts?: Workout[];
    raceResult?: RaceResult | null;
    createdAt: string | Date;
    updatedAt: string | Date;
}

// ============================================
// Workout Types
// ============================================

export type WorkoutType =
    | 'EASY'
    | 'LONG_RUN'
    | 'TEMPO'
    | 'INTERVALS'
    | 'FARTLEK'
    | 'REPETITIONS'
    | 'RECOVERY'
    | 'RACE'
    | 'REST'
    | 'CROSS_TRAIN'
    | 'RIDE'
    | 'SWIM'
    | 'STRENGTH'
    | 'OTHER'
    | 'BRICK'
    | 'OPEN_WATER_SWIM'
    | 'LONG_RIDE'
    | 'RIDE_INTERVALS'
    | 'SWIM_DRILL'
    | 'TRANSITION_PRACTICE'
    | 'DOUBLE_DAY';

export interface Workout {
    id: string;
    goalId: string;
    scheduledDate: string | Date;
    workoutType: WorkoutType;
    description: string;
    displayDesc?: string | null;
    targetDistance: number | null;
    targetDuration: number | null;
    targetPace: number | null;
    targetHrZone: number | null;
    phase?: string | null;
    isCompleted: boolean;
    completedAt: string | Date | null;
    linkedActivityId: string | null;
}



/**
 * Lightweight activity for list displays (dashboard, activity list)
 */
export interface ActivityListItem {
    load?: { tss: number; trimp: number; estimated: boolean };
    bikeTss?: number | null;
    id: string;
    source?: string | null;
    stravaId: string | null;
    type: ActivityType;
    sportType: string | null;
    name: string;
    description: string | null;
    startDate: string;
    distance: number;
    movingTime: number;
    averageSpeed: number | null;
    maxSpeed: number | null;
    gradeAdjustedSpeed: number | null;
    averageHr: number | null;
    maxHr: number | null;
    hasHeartrate: boolean;
    totalElevation: number | null;
    elevHigh: number | null;
    elevLow: number | null;
    calories: number | null;
    trimp: number | null;
    runningTss: number | null;
    estimatedVdot: number | null;
    averageCadence: number | null;
    trainingType: WorkoutType | null;
    hrZone1Time: number | null;
    hrZone2Time: number | null;
    hrZone3Time: number | null;
    hrZone4Time: number | null;
    hrZone5Time: number | null;
    hrZone6Time: number | null;
    hrZone7Time: number | null;
}

/**
 * Workout with linked activity data included (for plan views)
 */
export interface WorkoutWithLinkedActivity extends Workout {
    linkedActivity?: ActivityListItem | null;
}

// ============================================
// User Types
// ============================================

export interface UserSettings {
    id: string;
    email: string | null;
    name: string | null;
    image: string | null;
    hrMax: number | null;
    hrRest: number | null;
    weight: number | null;
    hrZone1Max: number;
    hrZone2Max: number;
    hrZone3Max: number;
    hrZone4Max: number;
    manualVdot?: number | null;
    autoEstimateVdot?: boolean;
    vdotCorrectionFactor: number;
    effectiveVo2maxCorrectionFactor?: number;
}

// ============================================
// Analytics Types
// ============================================

export interface AnalyticsStats {
    uiPreferences?: Record<string, unknown> | null;
    currentWeekMileage: number;
    /** Resolved training VDOT for planning and paces. */
    vdot: number;
    /** HR-based Aerobic Fitness (VO2max) — trend indicator only, never feeds paces */
    effectiveVO2max: number;
    rawVO2max: number;
    manualVdot?: number | null;
    autoEstimateVdot?: boolean;
    vdotCorrectionFactor: number;
    effectiveVo2maxCorrectionFactor?: number;
    marathonShape: MarathonShape;
    currentVdot: number | null;
    ctl: number;
    atl: number;
    tsb: number;
    workloadRatio: number;
    easyTrimp: number;
    hrMax?: number;
}

export interface MarathonShape {
    shape: number;
    mileageScore: number;
    longRunScore: number;
    crossTrainingScore: number;
    details: {
        avgWeeklyKm: number;
        targetWeeklyKm: number;
        longRunPoints: number;
        targetPoints: number;
        crossTrainingMinutes?: number;
    };
}

// ============================================
// API Response Types
// ============================================

export interface GoalsResponse {
    goals: Goal[];
}

export interface SyncStatus {
    syncInProgress: boolean;
    lastSyncAt: string | null;
    totalActivities: number;
}

export type UnlinkedActivity = ActivityListItem;

export interface PlanResponse {
    goal: (Goal & {
        workouts: WorkoutWithLinkedActivity[];
        planStartDate?: string | Date | null;
    }) | null;
    unlinkedActivities?: UnlinkedActivity[];
}

export interface ActivitiesResponse {
    activities: ActivityListItem[];
    total: number;
    limit: number;
    offset: number;
}

// ============================================
// Race Result Types
// ============================================

export interface RaceResult {
    id: string;
    goalId: string;
    raceActivityId: string | null;
    actualTime: number | null;
    chipTime: number | null;
    placementOverall: number | null;
    placementGender: number | null;
    placementAgeGroup: number | null;
    ageGroup: string | null;
    totalFinishers: number | null;
    notes: string | null;
    weatherConditions: string | null;
    feltLike: number | null;
    createdAt: string | Date;
    updatedAt: string | Date;
    raceActivity?: ActivityListItem | null;
}

export interface SuggestedRaceActivity {
    id: string;
    name: string;
    startDate: string;
    distance: number;
    movingTime: number;
    averageSpeed: number | null;
    averageHr: number | null;
    totalElevation: number | null;
    distanceMatch: number;
    dateMatch: number;
    score: number;
}

export interface CompletedGoalSummary {
    id: string;
    name: string;
    raceType: RaceType;
    raceDate: string | Date;
    targetTime: number | null;
    planWeeks: number;
    runsPerWeek: number;
    weeklyMileageGoal: number | null;
    raceResult: RaceResult | null;
    workoutStats: {
        total: number;
        completed: number;
        completionRate: number;
    };
    createdAt: string | Date;
    completedAt: string | Date | null;
}
