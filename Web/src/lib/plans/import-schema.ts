import { RaceType, WorkoutType, PlanPhase, PlanCreationMode } from '@/generated/prisma/client';
import { MAX_PERSISTED_WORKOUTS } from '@/lib/services/plan-creation';
import { MAX_FLATTENED_STEPS, MAX_REPEAT_DEPTH, MAX_REPEAT_TIMES } from './structured';
import { z } from 'zod';

/** Mirrors PlanCreateInputSchema's date refinement. */
const dateStringSchema = z.string().refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: 'Invalid date',
});

// v2 groups, legacy templates and progression sets have different repeat keys.
function expandedCount(nodes: unknown[], depth = 0): number {
    if (depth > MAX_REPEAT_DEPTH) return Infinity;
    let count = 0;
    for (const node of nodes) {
        const step = node as Record<string, unknown> | null;
        const raw = step?.times ?? step?.repeat ?? step?.reps ?? 1;
        if (typeof raw !== 'number' && typeof raw !== 'string') return Infinity;
        const repeats = Number(raw);
        if (!Number.isInteger(repeats) || repeats < 1 || repeats > MAX_REPEAT_TIMES) return Infinity;
        const children = Array.isArray(step?.steps) ? expandedCount(step.steps, depth + 1) : 1;
        count += repeats * children + (step?.setRest || step?.restSeconds ? repeats - 1 : 0);
        if (count > MAX_FLATTENED_STEPS) return count;
    }
    return count;
}

/** Prisma Json accepts a plain object or an array (both shapes of structuredSteps). */
const jsonValueSchema = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]).refine(value => {
    const steps = Array.isArray(value) ? value : value.steps ?? value.main;
    return !Array.isArray(steps) || expandedCount(steps) <= MAX_FLATTENED_STEPS;
}, 'Structured workout exceeds repeat or expanded step limits');

export const ImportWorkoutSchema = z.object({
    // Client-minted id, echoed back in the response's idMap so the device
    // can re-point its local rows onto the server ids. Line breaks are
    // rejected because the legacy importKey digest joins the ids with "\n".
    localId: z.string().min(1).max(255).refine((value) => !/[\r\n]/.test(value), {
        message: 'localId must not contain line breaks',
    }),
    scheduledDate: dateStringSchema,
    workoutType: z.nativeEnum(WorkoutType),
    phase: z.nativeEnum(PlanPhase),
    description: z.string().max(2000).optional(),
    displayDesc: z.string().max(255).nullable().optional(),
    intensityZone: z.string().max(64).nullable().optional(),
    sport: z.string().max(32).nullable().optional(),
    customName: z.string().max(255).nullable().optional(),
    // The Android generator uses zero for duration-only workouts.
    targetDistance: z.number().nonnegative().transform(meters => meters === 0 ? null : meters).nullable().optional(),
    targetDuration: z.number().int().nonnegative().nullable().optional(), // seconds
    targetPace: z.number().nonnegative().nullable().optional(), // seconds per km
    targetHrZone: z.number().int().min(1).max(7).nullable().optional(),
    // The generator's first heart-rate zone starts at zero.
    targetHrMinBpm: z.union([z.literal(0), z.number().int().min(60).max(250)]).nullable().optional(),
    targetHrMaxBpm: z.number().int().min(60).max(250).nullable().optional(),
    targetPaceMinSecondsPerKm: z.number().nonnegative().nullable().optional(),
    targetPaceMaxSecondsPerKm: z.number().nonnegative().nullable().optional(),
    targetPowerWatts: z.number().int().nonnegative().nullable().optional(),
    targetPowerMinWatts: z.number().int().nonnegative().nullable().optional(),
    targetPowerMaxWatts: z.number().int().nonnegative().nullable().optional(),
    targetPowerZone: z.number().int().min(1).max(7).nullable().optional(),
    targetFtpPercent: z.number().int().nonnegative().nullable().optional(),
    targetCadenceRpm: z.number().int().nonnegative().nullable().optional(),
    targetRpe: z.number().int().min(1).max(10).nullable().optional(),
    plannedTss: z.number().nonnegative().nullable().optional(),
    structuredSteps: jsonValueSchema.nullable().optional(),
    order: z.number().int().nonnegative().optional(),
});

export const ImportPlanSchema = z.object({
    name: z.string().min(1).max(255),
    sport: z.enum(['RUN', 'TRIATHLON']).nullable().optional(),
    raceType: z.nativeEnum(RaceType).nullable().optional(),
    customDistanceM: z.number().positive().nullable().optional(),
    raceDate: dateStringSchema.nullable().optional(),
    planStartDate: dateStringSchema.nullable().optional(),
    targetTime: z.number().int().positive().nullable().optional(),
    planWeeks: z.number().int().min(1).max(104).nullable().optional(),
    taperWeeks: z.number().int().nonnegative().nullable().optional(),
    peakWeeks: z.number().int().nonnegative().nullable().optional(),
    buildWeeks: z.number().int().nonnegative().nullable().optional(),
    // A valid calibration (e.g. a 45-minute 5K) can produce a VDOT below 20.
    currentVdot: z.number().positive().max(100).nullable().optional(),
    weeklyMileageGoal: z.number().int().min(0).nullable().optional(), // meters
    runsPerWeek: z.number().int().nonnegative().max(7).nullable().optional(),
    ridesPerWeek: z.number().int().nonnegative().max(7).nullable().optional(),
    swimsPerWeek: z.number().int().nonnegative().max(7).nullable().optional(),
    strengthPerWeek: z.number().int().nonnegative().max(7).nullable().optional(),
    longRunDay: z.number().int().min(0).max(6).nullable().optional(),
    workoutDay: z.number().int().min(0).max(6).nullable().optional(),
    restDays: z.array(z.number().int().min(0).max(6)).nullable().optional(),
    creationMode: z.nativeEnum(PlanCreationMode).default('EXPERT_MANUAL'),
    workouts: z.array(ImportWorkoutSchema).min(1).max(MAX_PERSISTED_WORKOUTS),
});
