import { resolvePaceLetter, structuredWorkoutV2Schema, type StepNode } from './structured';
import { calculateTrainingPaces, TrainingPaces } from '../metrics/vdot';
import { getZoneTarget, resolveHrZones, type HrZoneInput } from '../metrics/hr-zones';
import { lockGoalForWorkoutWrite, WorkoutRevisionRequiredError } from './revisioned-move';
import { Prisma, type WorkoutType } from '@/generated/prisma/client';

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

function isCustomStructuredRun(raw: Prisma.JsonValue | null | undefined): boolean {
    const parsed = structuredWorkoutV2Schema.safeParse(raw);
    return parsed.success && parsed.data.source !== 'engine';
}

// Intervals and the workout player prefer structured steps over scalar targets.
// Retain the prescribed distances, rests, repeat counts and custom workouts.
function recalibrateRunSteps(raw: Prisma.JsonValue, paces: TrainingPaces, pace: number) {
    const parsed = structuredWorkoutV2Schema.safeParse(raw);
    if (!parsed.success || parsed.data.source !== 'engine') return undefined;
    function update(nodes: StepNode[]) {
        for (const step of nodes) {
            if (step.kind === 'repeat') {
                update(step.steps);
                continue;
            }
            const target = step.target;
            if (target?.type !== 'pace' || target.unit !== 'sec_per_km') continue;
            if (target.zoneLabel && /^[EMTIR]$/i.test(target.zoneLabel)) {
                Object.assign(target, resolvePaceLetter(target.zoneLabel, paces));
            } else if (!target.zoneLabel && (step.kind === 'steady' || step.kind === 'work')) {
                target.min = target.max = pace;
            } else if (step.kind === 'recovery' && step.label === 'Fartlek Easy') {
                target.min = target.max = Math.round(pace * 1.15);
            }
        }
    }
    update(parsed.data.steps);
    return parsed.data as unknown as Prisma.InputJsonValue;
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
    let skippedCount = 0;
    const warnings: string[] = [];

    const updatedRunIds = new Set<string>();
    const handledIds = new Set<string>();
    const pending = { goalId, isCompleted: false, scheduledDate: { gte: asOf } };

    const types: WorkoutType[] = ['EASY', 'LONG_RUN', 'RECOVERY', 'TEMPO', 'INTERVALS', 'REPETITIONS', 'FARTLEK'];
    for (const type of types) {
        const newPace = getPaceForType(paces, type);
        if (newPace === null) {
            continue;
        }

        const workouts = await db.workout.findMany({
            where: { ...pending, sport: 'RUN', workoutType: type },
            select: { id: true, targetHrZone: true, structuredSteps: true },
        });
        for (const workout of workouts) {
            if (isCustomStructuredRun(workout.structuredSteps)) {
                handledIds.add(workout.id);
                skippedCount += 1;
                continue;
            }
            const hrTarget = getZoneTarget(workout.targetHrZone, hrZones);
            const paceLabel = getPaceTargetLabel(type);
            const paceRange = getPaceTargetRange(type, paces, newPace);
            const result = await db.workout.updateMany({
                where: { ...pending, sport: 'RUN', id: workout.id, workoutType: type },
                data: {
                    targetPace: newPace,
                    structuredSteps: recalibrateRunSteps(workout.structuredSteps, paces, newPace),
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
            handledIds.add(workout.id);
            if (result.count > 0) {
                updatedRunIds.add(workout.id);
            }
            updatedCount += result.count;
        }
    }

    if (hrZones) {
        const remaining = await db.workout.findMany({
            where: { ...pending, targetHrZone: { not: null }, id: { notIn: Array.from(handledIds) } },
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

    if (updatedRunIds.size > 0) {
        await db.$executeRaw`
            UPDATE "Workout"
            SET "targetDuration" = ROUND(("targetDistance" / 1000.0) * "targetPace")::int
            WHERE "goalId" = ${goalId}
              AND "isCompleted" = false
              AND "scheduledDate" >= ${asOf}
              AND "sport" = 'RUN'
              AND "workoutType" IN ('EASY', 'LONG_RUN', 'RECOVERY', 'TEMPO', 'INTERVALS', 'REPETITIONS', 'FARTLEK')
              AND "id" IN (${Prisma.join(Array.from(updatedRunIds))})
              AND "targetDistance" > 0
              AND "targetPace" > 0
        `;
    }

    return { updatedCount, skippedCount, warnings };
}
