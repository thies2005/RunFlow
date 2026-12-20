import { Prisma } from '@/generated/prisma/client';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { prisma } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';
import { applyRevisionedWorkoutEdit, isRevisionedWorkoutEdit, lockGoalForWorkoutWrite, revisionRequired } from '@/lib/plans/revisioned-move';
import { checkFieldConsistency, deriveMissingField } from '@/lib/plans/validate-workout';

type RouteContext = { params: Promise<{ goalId: string; workoutId: string }> };

export async function PATCH(req: Request, ctx: RouteContext) {
    try {
        const user = await getAuthenticatedUser(req);
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const clientId = getClientIdentifier(req);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.planEdits);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) },
            );
        }

        const { goalId, workoutId } = await ctx.params;
        const body = await req.json();
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Invalid workout edit' }, { status: 400 });
        }
        if (isRevisionedWorkoutEdit(body)) {
            const { status, body: result } = await applyRevisionedWorkoutEdit({
                actorId: user.id,
                workoutId,
                goalId,
                requestKey: req.headers.get('Idempotency-Key'),
                body,
            });
            if (status === 200) await invalidateUserDashboardCache(user.id);
            return NextResponse.json(status === 200 ? { workout: result } : result, {
                status,
                headers: rateLimitHeaders(rateLimitResult),
            });
        }

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: user.id, deletedAt: null },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        const workout = await prisma.workout.findFirst({
            where: { id: workoutId, goalId },
        });

        if (!workout) {
            return NextResponse.json({ error: 'Workout not found' }, { status: 404 });
        }
        if (goal.requireWorkoutRevisions) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        // Studio sends its whole form, including the revision at which it was opened.
        // Partial legacy callers may omit it. Enrolled plans still require the contract above.
        if (body.revision !== undefined && (!Number.isSafeInteger(body.revision) || body.revision < 0)) {
            return NextResponse.json({ error: 'Invalid workout revision' }, { status: 400 });
        }
        const allowedFields = [
            'scheduledDate', 'workoutType', 'description', 'displayDesc', 'phase', 'order', 'notes',
            'targetDistance', 'targetDuration', 'targetPace', 'targetPaceMinSecondsPerKm', 'targetPaceMaxSecondsPerKm',
            'targetPaceZoneLabel', 'targetHrZone', 'targetHrMinBpm', 'targetHrMaxBpm', 'targetHrZoneLabel',
            'targetPowerWatts', 'targetPowerMinWatts', 'targetPowerMaxWatts', 'targetPowerZone', 'targetFtpPercent',
            'targetCadenceRpm', 'targetRpe', 'intensityZone', 'plannedTss', 'sport', 'isCompleted', 'completedAt',
            'linkedActivityId', 'customName', 'color', 'structuredSteps', 'groupId', 'subGoalId',
        ];
        const updateData: Record<string, unknown> = {};

        const checkPatchNum = (val: unknown, min: number, max: number, name: string) => {
            if (val === undefined || val === null) return null;
            if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
                return `Invalid ${name}`;
            }
            return null;
        };
        const patchBoundError =
            checkPatchNum(body.targetDistance, 0, 500_000, 'targetDistance') ??
            checkPatchNum(body.targetDuration, 0, 86_400, 'targetDuration') ??
            checkPatchNum(body.targetPace, 60, 3600, 'targetPace') ??
            checkPatchNum(body.targetRpe, 1, 10, 'targetRpe') ??
            checkPatchNum(body.targetFtpPercent, 0, 300, 'targetFtpPercent') ??
            checkPatchNum(body.order, -1000, 10_000, 'order');
        if (patchBoundError) {
            return NextResponse.json({ error: patchBoundError }, { status: 400 });
        }
        if (typeof body.notes === 'string' && body.notes.length > 2000) {
            return NextResponse.json({ error: 'notes exceeds 2000 character limit' }, { status: 400 });
        }
        if (typeof body.customName === 'string' && body.customName.length > 120) {
            return NextResponse.json({ error: 'customName exceeds 120 character limit' }, { status: 400 });
        }
        if (body.groupId !== undefined && body.groupId !== null && (typeof body.groupId !== 'string' || body.groupId.length > 128)) {
            return NextResponse.json({ error: 'Invalid groupId' }, { status: 400 });
        }

        for (const field of allowedFields) {
            if (body[field] !== undefined) {
                if (field === 'scheduledDate') {
                    if (body[field]) {
                        const d = new Date(body[field]);
                        if (isNaN(d.getTime()) || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100) {
                            return NextResponse.json({ error: 'Invalid scheduledDate' }, { status: 400 });
                        }
                        updateData[field] = d;
                    }
                } else if (field === 'completedAt') {
                    updateData[field] = body[field] ? new Date(body[field]) : null;
                } else if (field === 'targetPowerZone') {
                    if (body.targetPowerZone === null || body.targetPowerZone === '') {
                        updateData.targetPowerZone = null;
                    } else if (typeof body.targetPowerZone === 'number') {
                        updateData.targetPowerZone = isNaN(body.targetPowerZone) ? null : Math.round(body.targetPowerZone);
                    } else {
                        const parsed = parseInt(String(body.targetPowerZone).replace(/^Z/i, ''), 10);
                        updateData.targetPowerZone = isNaN(parsed) ? null : parsed;
                    }
                } else {
                    updateData[field] = body[field];
                }
            }
        }

        if (body.linkedActivityId !== undefined && body.linkedActivityId !== null && typeof body.linkedActivityId !== 'string') {
            return NextResponse.json({ error: 'Invalid linkedActivityId' }, { status: 400 });
        }
        if (body.subGoalId !== undefined && body.subGoalId !== null && typeof body.subGoalId !== 'string') {
            return NextResponse.json({ error: 'Invalid subGoalId' }, { status: 400 });
        }

        if (typeof body.linkedActivityId === 'string' && body.linkedActivityId.trim() !== '') {
            const activity = await prisma.activity.findFirst({
                where: { id: body.linkedActivityId, userId: user.id },
            });
            if (!activity) {
                return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
            }
        } else if (body.linkedActivityId === '') {
            updateData.linkedActivityId = null;
        }

        if (typeof body.subGoalId === 'string' && body.subGoalId.trim() !== '') {
            const subGoal = await prisma.goal.findFirst({
                where: { id: String(body.subGoalId), userId: user.id, parentGoalId: goalId, deletedAt: null },
                select: { id: true },
            });
            if (!subGoal) return NextResponse.json({ error: 'Sub-goal not found' }, { status: 404 });
        } else if (body.subGoalId === '') {
            updateData.subGoalId = null;
        }

        if (body.isCompleted !== undefined) {
            if (body.completedAt === undefined) {
                updateData.completedAt = body.isCompleted ? (workout.completedAt ?? new Date()) : null;
            }
            if (!body.isCompleted) updateData.linkedActivityId = null;
        }

        if (Object.keys(updateData).length === 0) {
            return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });
        }

        const workoutType = updateData.workoutType !== undefined ? updateData.workoutType as string : workout.workoutType;
        const merged = {
            targetDistance: updateData.targetDistance !== undefined ? updateData.targetDistance as number | null : workout.targetDistance,
            targetPace: updateData.targetPace !== undefined ? updateData.targetPace as number | null : workout.targetPace,
            targetDuration: updateData.targetDuration !== undefined ? updateData.targetDuration as number | null : workout.targetDuration,
            workoutType,
        };

        const derived = deriveMissingField(merged);
        if (derived.targetDuration !== undefined) updateData.targetDuration = derived.targetDuration;
        if (derived.targetPace !== undefined) updateData.targetPace = derived.targetPace;
        if (derived.targetDistance !== undefined) updateData.targetDistance = derived.targetDistance;

        const finalValues = {
            targetDistance: updateData.targetDistance !== undefined ? updateData.targetDistance as number | null : workout.targetDistance,
            targetPace: updateData.targetPace !== undefined ? updateData.targetPace as number | null : workout.targetPace,
            targetDuration: updateData.targetDuration !== undefined ? updateData.targetDuration as number | null : workout.targetDuration,
            workoutType,
        };
        const warnings = checkFieldConsistency(finalValues);

        const txResult = await prisma.$transaction(async (tx) => {
            const locked = await lockGoalForWorkoutWrite(tx, goalId, { userId: user.id });
            if (!locked) return { status: 404 as const };
            if (locked.requireWorkoutRevisions) return { status: 428 as const };

            await createSnapshot(goalId, 'Before workout update', 'update_workout', tx);

            const saved = await tx.workout.update({
                where: { id: workoutId, goalId, revision: body.revision ?? workout.revision },
                data: updateData,
            });
            return { status: 200 as const, saved };
        });

        if (txResult.status === 404) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }
        if (txResult.status === 428) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        const updated = txResult.saved;

        await invalidateUserDashboardCache(user.id);

        return NextResponse.json({ workout: updated, warnings });
    } catch (error) {
        // The conditional update and its undo snapshot roll back together.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
            return NextResponse.json({ error: 'Workout changed. Reload the plan to review it.' }, { status: 409 });
        }
        console.error('Advanced plan workout update error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function DELETE(req: Request, ctx: RouteContext) {
    try {
        // Dual auth: NextAuth session (web) or mobile JWT Bearer (app).
        const user = await getAuthenticatedUser(req);
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const clientId = getClientIdentifier(req);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.planEdits);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) },
            );
        }

        const { goalId, workoutId } = await ctx.params;

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: user.id },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        const workout = await prisma.workout.findFirst({
            where: { id: workoutId, goalId },
        });

        if (!workout) {
            return NextResponse.json({ error: 'Workout not found' }, { status: 404 });
        }

        const deleteResult = await prisma.$transaction(async (tx) => {
            const locked = await lockGoalForWorkoutWrite(tx, goalId, { userId: user.id });
            if (!locked) return 404 as const;
            if (locked.requireWorkoutRevisions) return 428 as const;

            await createSnapshot(goalId, 'Before workout delete', 'delete_workout', tx);

            await tx.workout.delete({ where: { id: workoutId } });
            return 200 as const;
        });

        if (deleteResult === 404) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }
        if (deleteResult === 428) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        await invalidateUserDashboardCache(user.id);

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Advanced plan workout delete error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
