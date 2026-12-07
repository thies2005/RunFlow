import { calculateTrainingPaces, TrainingPaces } from '../metrics/vdot';
import { getZoneTarget, resolveHrZones, type HrZoneInput } from '../metrics/hr-zones';
import { lockGoalForWorkoutWrite, WorkoutRevisionRequiredError } from './revisioned-move';
import type { Prisma, WorkoutType } from '@/generated/prisma/client';

function getPaceForType(paces: TrainingPaces, type: string): number | null {
    switch (type) {
        case 'EASY':
        case 'LONG_RUN':
            return Math.round((paces.easy.min + paces.easy.max) / 2);
        case 'RECOVERY':
            return paces.easy.max;
        case 'TEMPO':
            return paces.threshold;
        case 'INTERVALS':
            return paces.interval;
        case 'REPETITIONS':
            return paces.repetition;
        case 'FARTLEK':
            return Math.round((paces.threshold + paces.interval) / 2);
        case 'RACE':
            return null;
        default:
            return null;
    }
}

function getPaceTargetLabel(type: string): string | null {
    switch (type) {
        case 'EASY':
        case 'LONG_RUN':
        case 'RECOVERY':
            return 'Easy';
        case 'TEMPO':
            return 'Threshold';
        case 'INTERVALS':
            return 'Interval';
        case 'REPETITIONS':
            return 'Repetition';
        case 'FARTLEK':
            return 'Fartlek';
        default:
            return null;
    }
}

function paceWindow(paceSecondsPerKm: number, fraction: number): { min: number; max: number } {
    return {
        min: Math.round(paceSecondsPerKm * (1 - fraction)),
        max: Math.round(paceSecondsPerKm * (1 + fraction)),
    };
}

function getPaceTargetRange(type: string, paces: TrainingPaces, targetPace: number): { min: number; max: number } | null {
    switch (type) {
        case 'EASY':
        case 'LONG_RUN':
        case 'RECOVERY':
            return { min: paces.easy.min, max: paces.easy.max };
        case 'TEMPO':
            return paceWindow(paces.threshold, 0.03);
        case 'INTERVALS':
            return paceWindow(paces.interval, 0.02);
        case 'REPETITIONS':
            return paceWindow(paces.repetition, 0.02);
        case 'FARTLEK':
            return {
                min: Math.min(paces.interval, paces.threshold),
                max: Math.max(paces.interval, paces.threshold),
            };
        default:
            return paceWindow(targetPace, 0.03);
    }
}

interface RecalculationResult {
    updatedCount: number;
    skippedCount: number;
    warnings: string[];
}

export async function recalculateWorkoutPaces(
    goalId: string,
    newVdot: number,
    hrInput: HrZoneInput | undefined,
    db: Prisma.TransactionClient,
    asOf: Date = new Date(),
): Promise<RecalculationResult> {
    // Revisioned-move lock order: the owning Goal row is locked (FOR NO KEY
    // UPDATE) before the first Workout row is written, so a plan-wide pace
    // rewrite cannot interleave its Goal/Workout locks with a revisioned move
    // or another plan-wide writer, and enrolled strict plans are refused.
    const locked = await lockGoalForWorkoutWrite(db, goalId, { includeDeleted: true });
    if (locked?.requireWorkoutRevisions) {
        throw new WorkoutRevisionRequiredError();
    }

    await db.goal.update({
        where: { id: goalId },
        data: { currentVdot: newVdot },
    });

    const paces = calculateTrainingPaces(newVdot);
    const hrZones = hrInput ? resolveHrZones(hrInput).zones : null;

    let updatedCount = 0;
    const warnings: string[] = [];

    const updatedIds = new Set<string>();
    const pending = { goalId, isCompleted: false, scheduledDate: { gte: asOf } };

    const types: WorkoutType[] = ['EASY', 'LONG_RUN', 'RECOVERY', 'TEMPO', 'INTERVALS', 'REPETITIONS', 'FARTLEK'];
    for (const type of types) {
        const newPace = getPaceForType(paces, type);
        if (newPace === null) {
            continue;
        }

        const workouts = await db.workout.findMany({
            where: { ...pending, workoutType: type },
            select: { id: true, targetHrZone: true },
        });
        for (const workout of workouts) {
            const hrTarget = getZoneTarget(workout.targetHrZone, hrZones);
            const paceLabel = getPaceTargetLabel(type);
            const paceRange = getPaceTargetRange(type, paces, newPace);
            const result = await db.workout.updateMany({
                where: { ...pending, id: workout.id, workoutType: type },
                data: {
                    targetPace: newPace,
                    ...(paceLabel && { targetPaceZoneLabel: paceLabel }),
                    ...(paceRange && {
                        targetPaceMinSecondsPerKm: paceRange.min,
                        targetPaceMaxSecondsPerKm: paceRange.max,
                    }),
                    ...(hrTarget && {
                        targetHrZoneLabel: hrTarget.label,
                        targetHrMinBpm: hrTarget.min,
                        targetHrMaxBpm: hrTarget.max,
                    }),
                },
            });
            updatedIds.add(workout.id);
            updatedCount += result.count;
        }
    }

    if (hrZones) {
        const remaining = await db.workout.findMany({
            where: { ...pending, targetHrZone: { not: null }, id: { notIn: Array.from(updatedIds) } },
            select: { id: true, targetHrZone: true },
        });
        for (const workout of remaining) {
            const hrTarget = getZoneTarget(workout.targetHrZone, hrZones);
            if (!hrTarget) continue;
            const result = await db.workout.updateMany({
                where: { ...pending, id: workout.id },
                data: {
                    targetHrZoneLabel: hrTarget.label,
                    targetHrMinBpm: hrTarget.min,
                    targetHrMaxBpm: hrTarget.max,
                },
            });
            updatedCount += result.count;
        }
    }

    await db.$executeRaw`
        UPDATE "Workout"
        SET "targetDuration" = CASE WHEN "workoutType" IN ('SWIM', 'SWIM_DRILL', 'OPEN_WATER_SWIM') THEN ROUND(("targetDistance" / 100.0) * "targetPace")::int ELSE ROUND(("targetDistance" / 1000.0) * "targetPace")::int END
        WHERE "goalId" = ${goalId}
          AND "isCompleted" = false
          AND "scheduledDate" >= ${asOf}
          AND "targetDistance" > 0
          AND "targetPace" > 0
    `;

    return { updatedCount, skippedCount: 0, warnings };
}
