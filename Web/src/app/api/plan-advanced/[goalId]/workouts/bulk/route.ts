class BulkValidationError extends Error {}

import { prisma } from '@/lib/db';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';
import { lockGoalForWorkoutWrite, revisionRequired } from '@/lib/plans/revisioned-move';
import { WorkoutType as WT, PlanPhase, type Prisma } from '@/generated/prisma/client';
import { buildStructuredStepsForWorkout } from '@/lib/plans';
import { calculateWorkoutPlannedTss } from '@/lib/metrics/plannedTss';
import { resolveWorkoutSport } from '@/lib/plans/structured';
import { z } from 'zod';

type RouteContext = { params: Promise<{ goalId: string }> };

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
                                date.setDate(date.getDate() + dayOffset);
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
                                updateData.targetDuration = Math.min(86400, Math.round(w.targetDuration * Math.sqrt(volumeFactor)));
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
                            date.setDate(date.getDate() + days);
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
                    const updated = await tx.workout.updateMany({
                        where: { id: { in: workoutIds }, goalId, goal: { userId: user.id, deletedAt: null }, targetPace: { not: null } },
                        data: { targetPace: { increment: paceAdjustment } },
                    });
                    return { updated: updated.count };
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

const VALID_WORKOUT_TYPES = [
    'EASY', 'LONG_RUN', 'TEMPO', 'INTERVALS', 'FARTLEK', 'REPETITIONS',
    'RECOVERY', 'RACE', 'REST', 'CROSS_TRAIN', 'RIDE', 'SWIM', 'STRENGTH',
    'OTHER', 'BRICK', 'OPEN_WATER_SWIM', 'LONG_RIDE', 'RIDE_INTERVALS',
    'SWIM_DRILL', 'TRANSITION_PRACTICE', 'DOUBLE_DAY',
] as const;

const VALID_PHASES = ['BASE', 'BUILD', 'PEAK', 'TAPER', 'RACE_WEEK', 'RECOVERY', 'MAINTAIN', 'OFF'] as const;

const batchActionSchema = z.object({
    action: z.enum(['add', 'modify', 'delete']).default('add'),
    workoutId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
    scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
    workoutType: z.enum(VALID_WORKOUT_TYPES).optional().default('RIDE'),
    customName: z.string().max(160).nullable().optional(),
    description: z.string().max(1000).nullable().optional(),
    targetDistance: z.number().finite().min(0).max(300000).nullable().optional(),
    targetDuration: z.number().finite().min(0).max(86400).nullable().optional(),
    targetFtpPercent: z.number().finite().min(20).max(250).nullable().optional(),
    phase: z.enum(VALID_PHASES).optional(),
    notes: z.string().max(1000).nullable().optional(),
});

const batchApplyBodySchema = z.object({
    actions: z.array(batchActionSchema).min(1).max(100),
});

/**
 * Atomic batch apply for AI Plan Chat (and multi-workout imports).
 * Executes add/modify/delete actions in a single transaction with one undo snapshot
 * and one rate-limit check so applying 20+ workouts never hits per-request rate limits.
 */
export async function POST(req: Request, ctx: RouteContext) {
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

        const rawBody = await req.json().catch(() => null);
        const parsed = batchApplyBodySchema.safeParse(rawBody);
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid batch actions payload.' },
                { status: 400 },
            );
        }

        const actions = parsed.data.actions;
        const vdot = goal.currentVdot || 45;
        const ftpWatts = goal.ftpAtCreation || undefined;

        const summary = await prisma.$transaction(async (tx) => {
            await createSnapshot(goalId, `Before AI batch apply (${actions.length} changes)`, 'ai_batch_apply', tx);

            let added = 0;
            let modified = 0;
            let deleted = 0;

            for (const item of actions) {
                const resolvedPhase = (item.phase === 'OFF' ? 'RECOVERY' : item.phase) as PlanPhase | undefined;

                if (item.action === 'delete') {
                    if (!item.workoutId) continue;
                    const res = await tx.workout.deleteMany({
                        where: { id: item.workoutId, goalId, goal: { userId: user.id, deletedAt: null } },
                    });
                    deleted += res.count;
                    continue;
                }

                if (item.action === 'modify') {
                    if (!item.workoutId) continue;
                    const updateData: Record<string, unknown> = {};
                    if (item.scheduledDate) {
                        const dt = new Date(item.scheduledDate);
                        if (!isNaN(dt.getTime())) updateData.scheduledDate = dt;
                    }
                    if (item.workoutType) {
                        updateData.workoutType = item.workoutType as WT;
                        updateData.sport = resolveWorkoutSport(item.workoutType, null);
                    }
                    if (item.customName !== undefined) updateData.customName = item.customName;
                    if (item.description) updateData.description = item.description.trim();
                    if (resolvedPhase) updateData.phase = resolvedPhase;
                    if (item.targetDistance !== undefined) updateData.targetDistance = item.targetDistance;
                    if (item.targetDuration !== undefined) updateData.targetDuration = item.targetDuration;
                    if (item.targetFtpPercent !== undefined) updateData.targetFtpPercent = item.targetFtpPercent;
                    if (item.notes !== undefined) updateData.notes = item.notes;

                    if (Object.keys(updateData).length > 0) {
                        const res = await tx.workout.updateMany({
                            where: { id: item.workoutId, goalId, goal: { userId: user.id, deletedAt: null } },
                            data: updateData,
                        });
                        modified += res.count;
                    }
                    continue;
                }

                // action === 'add'
                if (!item.scheduledDate) continue;
                const schedDate = new Date(item.scheduledDate);
                if (isNaN(schedDate.getTime())) continue;

                const wt = (item.workoutType || 'RIDE') as WT;
                const desc = (item.description && item.description.trim()) || wt.replace(/_/g, ' ');
                const resolvedSport = resolveWorkoutSport(wt, null);

                const finalStructuredSteps = buildStructuredStepsForWorkout(
                    {
                        type: wt,
                        description: desc,
                        totalDistance: item.targetDistance ?? 0,
                        targetDuration: item.targetDuration ?? null,
                        targetPace: null,
                        targetHrZone: null,
                    } as any,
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
                        targetDistance: item.targetDistance ?? null,
                        targetDuration: item.targetDuration ?? null,
                        targetFtpPercent: item.targetFtpPercent ?? null,
                        plannedTss: finalPlannedTss,
                        customName: item.customName || null,
                        structuredSteps: finalStructuredSteps
                            ? (finalStructuredSteps as unknown as Prisma.InputJsonValue)
                            : undefined,
                    },
                });
                added++;
            }

            return { added, modified, deleted };
        });

        await invalidateUserDashboardCache(user.id).catch(() => {});

        return NextResponse.json({ success: true, ...summary }, { status: 201 });
    } catch (error) {
        console.error('Batch apply workout actions error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
