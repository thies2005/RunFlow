class BulkValidationError extends Error {}

import { createHash } from 'node:crypto';
import { prisma } from '@/lib/db';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';
import { isConcurrentWrite, lockGoalForWorkoutWrite, revisionRequired } from '@/lib/plans/revisioned-move';
import { WorkoutType as WT, PlanPhase, type Prisma } from '@/generated/prisma/client';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { aiWorkoutActionSchema, MAX_AI_WORKOUT_ACTIONS } from '@/lib/plans/ai-workout-action';
import { calculateWorkoutPlannedTss } from '@/lib/metrics/plannedTss';
import { buildStructuredStepsForWorkout, resolveWorkoutSport } from '@/lib/plans/structured';
import { deriveMissingField } from '@/lib/plans/validate-workout';

const MAX_WORKOUTS_PER_GOAL = 400;
import { z } from 'zod';

type RouteContext = { params: Promise<{ goalId: string }> };

/** Invalid JSON is reported through the schema, like any other invalid payload. */
function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

const VALID_OPERATIONS = ['DELETE', 'MOVE', 'CHANGE_TYPE', 'SCALE', 'SHIFT', 'CHANGE_INTENSITY'] as const;

export async function PATCH(req: Request, ctx: RouteContext) {
    try {
        const user = await getAuthenticatedUser(req);
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const clientId = getClientIdentifier(req);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) },
            );
        }

        const { goalId } = await ctx.params;

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: user.id, deletedAt: null },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        // Enrolled plans only accept the revisioned editing contract. Refuse
        // before any workout is read, snapshotted or mutated.
        if (goal.requireWorkoutRevisions) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        const body = await req.json();
        const { operation, workoutIds, params } = body;

        if (!operation || !VALID_OPERATIONS.includes(operation)) {
            return NextResponse.json({ error: `Invalid operation. Must be one of: ${VALID_OPERATIONS.join(', ')}` }, { status: 400 });
        }

        if (!Array.isArray(workoutIds) || workoutIds.length === 0) {
            return NextResponse.json({ error: 'workoutIds must be a non-empty array' }, { status: 400 });
        }
        if (workoutIds.length > 500 || !workoutIds.every((id) => typeof id === 'string' && id.length <= 64)) {
            return NextResponse.json({ error: 'workoutIds must contain at most 500 valid string IDs' }, { status: 400 });
        }

        const result = await prisma.$transaction(async (tx) => {
            // Lock the owning Goal row BEFORE reading the workouts so concurrent
            // bulk shifts/scales serialize and compute from fresh values.
            const locked = await lockGoalForWorkoutWrite(tx, goalId, { userId: user.id });
            if (!locked) return { rejected: 404 as const };
            if (locked.requireWorkoutRevisions) return { rejected: 428 as const };

            const workouts = await tx.workout.findMany({
                where: { id: { in: workoutIds }, goalId, goal: { userId: user.id, deletedAt: null } },
            });

            if (workouts.length !== workoutIds.length) {
                const foundIds = new Set(workouts.map(w => w.id));
                const missing = workoutIds.filter((id: string) => !foundIds.has(id));
                return { missingCount: missing.length };
            }

            await createSnapshot(goalId, `Before bulk ${operation}`, `bulk_${operation.toLowerCase()}`, tx);
            switch (operation) {
                case 'DELETE': {
                    const count = await tx.workout.deleteMany({
                        where: { id: { in: workoutIds }, goalId, goal: { userId: user.id, deletedAt: null } },
                    });
                    return { deleted: count.count };
                }

                case 'MOVE': {
                    const { targetDate, dayOffset } = params || {};
                    let newDate: Date;

                    if (targetDate) {
                        newDate = new Date(targetDate);
                        if (isNaN(newDate.getTime())) {
                            throw new BulkValidationError('Invalid targetDate');
                        }
                    } else if (typeof dayOffset === 'number') {
                        newDate = new Date();
                    } else {
                        throw new BulkValidationError('params.targetDate or params.dayOffset is required for MOVE');
                    }

                    const updated = await Promise.all(
                        workouts.map(w => {
                            let date: Date;
                            if (targetDate) {
                                date = newDate;
                            } else {
                                date = new Date(w.scheduledDate);
                                date.setUTCDate(date.getUTCDate() + dayOffset);
                            }
                            return tx.workout.update({
                                where: { id: w.id, goalId, goal: { userId: user.id, deletedAt: null } },
                                data: { scheduledDate: date },
                            });
                        }),
                    );
                    return { updated: updated.length };
                }

                case 'CHANGE_TYPE': {
                    const { newType } = params || {};
                    if (!newType) {
                        throw new BulkValidationError('params.newType is required for CHANGE_TYPE');
                    }
                    const updated = await tx.workout.updateMany({
                        where: { id: { in: workoutIds }, goalId, goal: { userId: user.id, deletedAt: null } },
                        data: { workoutType: newType },
                    });
                    return { updated: updated.count };
                }

                case 'SCALE': {
                    const { volumeFactor, intensityFactor } = params || {};
                    if (typeof volumeFactor !== 'number' || !Number.isFinite(volumeFactor) || volumeFactor < 0.1 || volumeFactor > 5.0) {
                        throw new BulkValidationError('params.volumeFactor must be a finite number between 0.1 and 5.0 for SCALE');
                    }
                    if (intensityFactor !== undefined && (typeof intensityFactor !== 'number' || !Number.isFinite(intensityFactor) || intensityFactor < 0.5 || intensityFactor > 2.0)) {
                        throw new BulkValidationError('params.intensityFactor must be between 0.5 and 2.0');
                    }
                    const updated = await Promise.all(
                        workouts.map(w => {
                            const updateData: Record<string, unknown> = {};
                            if (w.targetDistance != null) {
                                updateData.targetDistance = Math.min(300000, w.targetDistance * volumeFactor);
                            }
                            if (typeof intensityFactor === 'number' && w.targetPace != null) {
                                updateData.targetPace = w.targetPace / intensityFactor;
                            }
                            if (w.targetDuration != null) {
                                updateData.targetDuration = Math.min(86400, Math.round(w.targetDuration * volumeFactor));
                            }
                            return tx.workout.update({
                                where: { id: w.id, goalId, goal: { userId: user.id, deletedAt: null } },
                                data: updateData,
                            });
                        }),
                    );
                    return { updated: updated.length };
                }

                case 'SHIFT': {
                    const { days } = params || {};
                    if (typeof days !== 'number' || !Number.isInteger(days) || days < -365 || days > 365) {
                        throw new BulkValidationError('params.days must be an integer between -365 and 365 for SHIFT');
                    }
                    const updated = await Promise.all(
                        workouts.map(w => {
                            const date = new Date(w.scheduledDate);
                            date.setUTCDate(date.getUTCDate() + days);
                            return tx.workout.update({
                                where: { id: w.id, goalId, goal: { userId: user.id, deletedAt: null } },
                                data: { scheduledDate: date },
                            });
                        }),
                    );
                    return { updated: updated.length };
                }

                case 'CHANGE_INTENSITY': {
                    const { paceAdjustment } = params || {};
                    if (typeof paceAdjustment !== 'number' || !Number.isFinite(paceAdjustment) || paceAdjustment < -600 || paceAdjustment > 600) {
                        throw new BulkValidationError('params.paceAdjustment must be a finite number between -600 and 600 for CHANGE_INTENSITY');
                    }
                    const paceWorkouts = workouts.filter((w) => w.targetPace != null);
                    const updated = await Promise.all(
                        paceWorkouts.map((w) =>
                            tx.workout.update({
                                where: { id: w.id, goalId, goal: { userId: user.id, deletedAt: null } },
                                data: { targetPace: Math.max(60, Math.round((w.targetPace as number) + paceAdjustment)) },
                            })
                        ),
                    );
                    return { updated: updated.length };
                }

                default:
                    throw new Error('Unhandled operation');
            }
        });

        if ('rejected' in result) {
            return result.rejected === 428
                ? NextResponse.json(revisionRequired, { status: 428 })
                : NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }
        if ('missingCount' in result) {
            return NextResponse.json({ error: `${result.missingCount} workout(s) not found in this plan` }, { status: 404 });
        }

        return NextResponse.json({ success: true, ...result });
    } catch (error) {
        console.error('Bulk workout operation error:', error);
        if (error instanceof BulkValidationError) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

const batchApplyBodySchema = z.object({
    actions: z.array(aiWorkoutActionSchema).min(1).max(MAX_AI_WORKOUT_ACTIONS),
});

// 100 actions with bounded string fields fit comfortably; anything larger is not ours.
const MAX_BATCH_BODY_BYTES = 512 * 1024;

/**
 * Atomic batch apply for AI Plan Chat (and multi-workout imports).
 * Executes add/modify/delete actions in a single transaction with one undo snapshot
 * and one rate-limit check so applying 20+ workouts never hits per-request rate limits.
 *
 * An `Idempotency-Key` header makes a retried request replay its saved result
 * instead of adding the same workouts twice.
 */
export async function POST(req: Request, ctx: RouteContext) {
    try {
        const user = await getAuthenticatedUser(req);
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const rateLimitResult = await checkRateLimitAsync(user.id, RATE_LIMITS.planEdits);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) },
            );
        }

        const { goalId } = await ctx.params;
        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: user.id, deletedAt: null },
        });
        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        const rawBody = await readBodyWithLimit(req, MAX_BATCH_BODY_BYTES);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }
        const parsed = batchApplyBodySchema.safeParse(parseJson(rawBody));
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid batch actions payload.' },
                { status: 400 },
            );
        }

        const actions = parsed.data.actions;
        const requestKey = req.headers.get('Idempotency-Key');
        if (requestKey !== null && !/^[\w.:-]{1,128}$/.test(requestKey)) {
            return NextResponse.json({ error: 'Invalid idempotency key' }, { status: 400 });
        }
        const requestHash = createHash('sha256').update(JSON.stringify(['ai_batch_apply', goalId, actions])).digest('hex');

        const runBatchTx = () => prisma.$transaction(async (tx) => {
            const locked = await lockGoalForWorkoutWrite(tx, goalId, { userId: user.id });
            if (!locked) return { status: 404, body: { error: 'Plan not found' } };
            if (locked.requireWorkoutRevisions) return { status: 428, body: revisionRequired };

            if (requestKey) {
                const previous = await tx.planSnapshot.findUnique({
                    where: { actorId_requestKey: { actorId: user.id, requestKey } },
                    select: { requestHash: true, result: true },
                });
                if (previous) {
                    return previous.requestHash === requestHash
                        ? { status: 200, body: previous.result }
                        : { status: 409, body: { error: 'Idempotency key already used for a different edit' } };
                }
            }

            const netAdds = actions.filter((a) => a.action === 'add').length - actions.filter((a) => a.action === 'delete').length;
            if (netAdds > 0) {
                const currentCount = await tx.workout.count({ where: { goalId } });
                if (currentCount + netAdds > MAX_WORKOUTS_PER_GOAL) {
                    throw new BulkValidationError(`A training plan cannot exceed ${MAX_WORKOUTS_PER_GOAL} workouts.`);
                }
            }

            const snapshot = await createSnapshot(goalId, `Before AI batch apply (${actions.length} changes)`, 'ai_batch_apply', tx);
            const vdot = goal.currentVdot || 45;
            const ftpWatts = goal.ftpAtCreation || undefined;

            let added = 0;
            let modified = 0;
            let deleted = 0;

            for (const item of actions) {
                const resolvedPhase = item.phase === 'OFF' ? PlanPhase.RECOVERY : item.phase;

                if (item.action === 'delete') {
                    if (!item.workoutId) throw new BulkValidationError('Missing workout ID');
                    const res = await tx.workout.deleteMany({
                        where: { id: item.workoutId, goalId, goal: { userId: user.id, deletedAt: null } },
                    });
                    if (!res.count) throw new BulkValidationError('A workout to remove is no longer in this plan');
                    deleted++;
                    continue;
                }

                if (item.action === 'modify') {
                    if (!item.workoutId) throw new BulkValidationError('Missing workout ID');
                    const updateData: Prisma.WorkoutUpdateManyMutationInput = {};
                    if (item.scheduledDate) updateData.scheduledDate = new Date(item.scheduledDate);
                    if (item.customName !== undefined) updateData.customName = item.customName || null;
                    if (item.description) updateData.description = item.description.trim();
                    if (resolvedPhase) updateData.phase = resolvedPhase;
                    if (item.targetDistance !== undefined) updateData.targetDistance = item.targetDistance;
                    if (item.targetDuration !== undefined) updateData.targetDuration = item.targetDuration;
                    if (item.targetFtpPercent !== undefined) updateData.targetFtpPercent = item.targetFtpPercent;
                    if (item.targetPaceMin !== undefined) updateData.targetPaceMinSecondsPerKm = item.targetPaceMin;
                    if (item.targetPaceMax !== undefined) updateData.targetPaceMaxSecondsPerKm = item.targetPaceMax;
                    if (item.targetHrZone !== undefined) updateData.targetHrZone = item.targetHrZone;
                    if (item.notes !== undefined) updateData.notes = item.notes || null;

                    const affectsLoad = Boolean(
                        item.workoutType ||
                        item.description ||
                        item.targetDistance !== undefined ||
                        item.targetDuration !== undefined ||
                        item.targetFtpPercent !== undefined ||
                        item.targetHrZone !== undefined ||
                        item.structuredSteps !== undefined,
                    );

                    if (affectsLoad) {
                        const existing = await tx.workout.findFirst({
                            where: { id: item.workoutId, goalId, goal: { userId: user.id, deletedAt: null } },
                            select: {
                                id: true,
                                workoutType: true,
                                sport: true,
                                description: true,
                                targetDistance: true,
                                targetDuration: true,
                                targetFtpPercent: true,
                                targetPace: true,
                                targetHrZone: true,
                            },
                        });
                        if (!existing) throw new BulkValidationError('A workout to edit is no longer in this plan');

                        const nextType = item.workoutType ?? existing.workoutType;
                        const nextSport = item.workoutType
                            ? resolveWorkoutSport(nextType, existing.sport)
                            : existing.sport;
                        const nextDesc = item.description ? item.description.trim() : existing.description;
                        const rawDistance = item.targetDistance !== undefined ? item.targetDistance : existing.targetDistance;
                        const rawDuration = item.targetDuration !== undefined ? item.targetDuration : existing.targetDuration;
                        const derivedMod = deriveMissingField({
                            targetDistance: rawDistance ?? null,
                            targetDuration: rawDuration ?? null,
                            targetPace: existing.targetPace ?? null,
                            workoutType: nextType,
                        });
                        const nextDistance = derivedMod.targetDistance !== undefined ? derivedMod.targetDistance : rawDistance;
                        const nextDuration = derivedMod.targetDuration !== undefined ? derivedMod.targetDuration : rawDuration;
                        if (derivedMod.targetDistance !== undefined) updateData.targetDistance = derivedMod.targetDistance;
                        if (derivedMod.targetDuration !== undefined) updateData.targetDuration = derivedMod.targetDuration;
                        const nextFtp = item.targetFtpPercent !== undefined ? item.targetFtpPercent : existing.targetFtpPercent;

                        const nextHrZone = item.targetHrZone !== undefined ? item.targetHrZone : existing.targetHrZone;
                        const nextSteps = item.structuredSteps !== undefined
                            ? item.structuredSteps
                            : buildStructuredStepsForWorkout(
                                {
                                    type: nextType,
                                    description: nextDesc,
                                    totalDistance: nextDistance ?? 0,
                                    targetDuration: nextDuration ?? undefined,
                                    targetPace: existing.targetPace ?? undefined,
                                    targetHrZone: nextHrZone ?? undefined,
                                    targetFtpPercent: nextFtp,
                                },
                                { vdot, ftpWatts },
                            );
                        const nextPlannedTss = calculateWorkoutPlannedTss({
                            workoutType: nextType,
                            sport: nextSport,
                            targetDistance: nextDistance || 0,
                            targetDuration: nextDuration || null,
                            targetPace: existing.targetPace ?? null,
                            structuredSteps: nextSteps,
                            ftpWatts,
                        });

                        if (item.workoutType) {
                            updateData.workoutType = nextType;
                            updateData.sport = nextSport;
                        }
                        updateData.plannedTss = nextPlannedTss;
                        updateData.structuredSteps = item.structuredSteps === null
                            ? Prisma.DbNull
                            : nextSteps
                                ? (nextSteps as unknown as Prisma.InputJsonValue)
                                : undefined;

                        await tx.workout.update({
                            where: { id: existing.id },
                            data: updateData,
                        });
                    } else {
                        if (Object.keys(updateData).length === 0) throw new BulkValidationError('An edit has no changes');
                        const res = await tx.workout.updateMany({
                            where: { id: item.workoutId, goalId, goal: { userId: user.id, deletedAt: null } },
                            data: updateData,
                        });
                        if (!res.count) throw new BulkValidationError('A workout to edit is no longer in this plan');
                    }
                    modified++;
                    continue;
                }

                if (!item.scheduledDate) throw new BulkValidationError('Missing workout date');
                const schedDate = new Date(item.scheduledDate);
                const wt = item.workoutType ?? WT.RIDE;
                const desc = (item.description && item.description.trim()) || wt.replace(/_/g, ' ');
                const resolvedSport = resolveWorkoutSport(wt, null);

                const derivedAdd = deriveMissingField({
                    targetDistance: item.targetDistance ?? null,
                    targetDuration: item.targetDuration ?? null,
                    targetPace: null,
                    workoutType: wt,
                });
                const resolvedDistance = derivedAdd.targetDistance !== undefined ? derivedAdd.targetDistance : (item.targetDistance ?? null);
                const resolvedDuration = derivedAdd.targetDuration !== undefined ? derivedAdd.targetDuration : (item.targetDuration ?? null);

                const finalStructuredSteps = item.structuredSteps !== undefined
                    ? item.structuredSteps
                    : buildStructuredStepsForWorkout(
                        {
                            type: wt,
                            description: desc,
                            totalDistance: resolvedDistance ?? 0,
                            // The builder takes optional numbers, not nulls.
                            targetDuration: resolvedDuration ?? undefined,
                            targetPace: undefined,
                            targetHrZone: item.targetHrZone ?? undefined,
                            targetFtpPercent: item.targetFtpPercent,
                        },
                        { vdot, ftpWatts },
                    );

                const finalPlannedTss = calculateWorkoutPlannedTss({
                    workoutType: wt,
                    sport: resolvedSport,
                    targetDistance: item.targetDistance || 0,
                    targetDuration: item.targetDuration || null,
                    targetPace: null,
                    structuredSteps: finalStructuredSteps,
                    ftpWatts,
                });

                await tx.workout.create({
                    data: {
                        goalId,
                        scheduledDate: schedDate,
                        workoutType: wt,
                        description: desc,
                        sport: resolvedSport,
                        phase: resolvedPhase || PlanPhase.BASE,
                        notes: item.notes || null,
                        targetDistance: resolvedDistance,
                        targetDuration: resolvedDuration,
                        targetFtpPercent: item.targetFtpPercent ?? null,
                        targetPaceMinSecondsPerKm: item.targetPaceMin ?? null,
                        targetPaceMaxSecondsPerKm: item.targetPaceMax ?? null,
                        targetHrZone: item.targetHrZone ?? null,
                        plannedTss: finalPlannedTss,
                        customName: item.customName || null,
                        structuredSteps: finalStructuredSteps
                            ? (finalStructuredSteps as unknown as Prisma.InputJsonValue)
                            : undefined,
                    },
                });
                added++;
            }

            const body = { success: true, added, modified, deleted };
            if (requestKey) {
                await tx.planSnapshot.update({
                    where: { id: snapshot.id },
                    data: { actorId: user.id, requestKey, requestHash, result: body },
                });
            }
            return { status: 201, body };
        }, { timeout: 15_000 });

        let result: { status: number; body: unknown };
        try {
            result = await runBatchTx();
        } catch (txError) {
            const isP2002 = isConcurrentWrite(txError) ||
                (typeof txError === 'object' && txError !== null && (txError as { code?: string }).code === 'P2002');
            if (isP2002 && requestKey) {
                const previous = await prisma.planSnapshot.findUnique({
                    where: { actorId_requestKey: { actorId: user.id, requestKey } },
                    select: { requestHash: true, result: true },
                });
                if (previous) {
                    result = previous.requestHash === requestHash
                        ? { status: 200, body: previous.result }
                        : { status: 409, body: { error: 'Idempotency key already used for a different edit' } };
                } else {
                    throw txError;
                }
            } else {
                throw txError;
            }
        }

        if (result.status === 201 || result.status === 200) {
            await invalidateUserDashboardCache(user.id).catch(() => {});
        }

        return NextResponse.json(result.body, { status: result.status });
    } catch (error) {
        if (error instanceof BulkValidationError) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        console.error('Batch apply workout actions error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
