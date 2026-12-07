import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses, handleApiError } from '@/lib/api/apiResponse';
import { checkFieldConsistency, deriveMissingField } from '@/lib/plans/validate-workout';
import { serializeWorkoutDates } from '@/lib/api/workoutSerializer';
import { applyRevisionedWorkoutEdit, isRevisionedWorkoutEdit, lockGoalForWorkoutWrite, revisionRequired } from '@/lib/plans/revisioned-move';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { WorkoutType } from '@/generated/prisma/enums';
import { z } from 'zod';

const adaptationPatchSchema = z.object({
  adaptationType: z.enum(['REDUCE', 'RESCHEDULE']).nullish(),
  originalType: z.enum(WorkoutType).nullish(),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const clientId = getClientIdentifier(request);
    const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);

    if (!rateLimitResult.allowed) {
      return errorResponses.rateLimited(rateLimitResult.retryAfter);
    }

    const user = await getAuthenticatedUser(request);
    if (!user) {
      return errorResponses.unauthorized();
    }

    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return errorResponses.badRequest('Invalid workout edit payload');
    }
    if (isRevisionedWorkoutEdit(body)) {
      const { status, body: result } = await applyRevisionedWorkoutEdit({
        actorId: user.id,
        workoutId: id,
        requestKey: request.headers.get('Idempotency-Key'),
        body,
      });
      if (status === 200) await invalidateUserDashboardCache(user.id);
      return NextResponse.json(result, { status, headers: rateLimitHeaders(rateLimitResult) });
    }
    const adaptation = adaptationPatchSchema.safeParse(body);
    if (!adaptation.success) {
      return errorResponses.validation('Invalid workout adaptation', adaptation.error.flatten());
    }
    const { adaptationType, originalType } = adaptation.data;

    const workout = await prisma.workout.findUnique({
      where: { id },
      include: { goal: true },
    });

    if (!workout || workout.goal.userId !== user.id || workout.goal.deletedAt) {
      return errorResponses.notFound('Workout');
    }
    if (workout.goal.requireWorkoutRevisions) {
      return NextResponse.json(revisionRequired, { status: 428 });
    }

    const workoutType = body.workoutType ?? workout.workoutType;
    const merged = {
      targetDistance: body.targetDistance !== undefined ? body.targetDistance : workout.targetDistance,
      targetPace: body.targetPace !== undefined ? body.targetPace : workout.targetPace,
      targetDuration: body.targetDuration !== undefined ? body.targetDuration : workout.targetDuration,
      workoutType,
    };

    const derived = deriveMissingField(merged);

    const derivedTargetDuration = derived.targetDuration !== undefined ? derived.targetDuration : (body.targetDuration !== undefined ? body.targetDuration : undefined);
    const derivedTargetPace = derived.targetPace !== undefined ? derived.targetPace : (body.targetPace !== undefined ? body.targetPace : undefined);
    const derivedTargetDistance = derived.targetDistance !== undefined ? derived.targetDistance : (body.targetDistance !== undefined ? body.targetDistance : undefined);

    const finalValues = {
      targetDistance: derivedTargetDistance !== undefined ? derivedTargetDistance : merged.targetDistance,
      targetPace: derivedTargetPace !== undefined ? derivedTargetPace : merged.targetPace,
      targetDuration: derivedTargetDuration !== undefined ? derivedTargetDuration : merged.targetDuration,
      workoutType,
    };
    const warnings = checkFieldConsistency(finalValues);

    // Builder fields: undefined = untouched, null = cleared (same semantics as
    // the targets above). Types are validated so malformed payloads fail fast
    // instead of poisoning the row; structuredSteps must be a JSON object or
    // array (Prisma Json input), never a primitive.
    const optionalInt = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && Number.isInteger(v));
    const optionalNumber = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));
    const optionalString = (v: unknown) => v === undefined || v === null || typeof v === 'string';
    const builderFieldsValid =
      optionalInt(body.targetHrZone) &&
      optionalInt(body.targetHrMinBpm) &&
      optionalInt(body.targetHrMaxBpm) &&
      optionalNumber(body.targetPaceMinSecondsPerKm) &&
      optionalNumber(body.targetPaceMaxSecondsPerKm) &&
      optionalString(body.customName) &&
      (body.structuredSteps === undefined || body.structuredSteps === null || typeof body.structuredSteps === 'object');
    if (!builderFieldsValid) {
      return errorResponses.badRequest('Invalid builder field type');
    }

    const optionalRelationId = (v: unknown) => v === undefined || v === null || typeof v === 'string';
    if (!optionalRelationId(body.linkedActivityId)) {
      return errorResponses.badRequest('Invalid linkedActivityId');
    }
    if (!optionalRelationId(body.subGoalId)) {
      return errorResponses.badRequest('Invalid subGoalId');
    }
    if (!optionalRelationId(body.groupId)) {
      return errorResponses.badRequest('Invalid groupId');
    }

    const normalizedLinkedActivityId =
      body.linkedActivityId === undefined
        ? undefined
        : body.linkedActivityId === null || body.linkedActivityId.trim() === ''
          ? null
          : body.linkedActivityId;
    const normalizedSubGoalId =
      body.subGoalId === undefined
        ? undefined
        : body.subGoalId === null || body.subGoalId.trim() === ''
          ? null
          : body.subGoalId;

    if (normalizedLinkedActivityId && prisma.activity) {
      const activity = await prisma.activity.findFirst({
        where: { id: normalizedLinkedActivityId, userId: user.id },
      });
      if (!activity) {
        return errorResponses.notFound('Activity');
      }
    }

    if (normalizedSubGoalId) {
      const subGoal = await prisma.goal.findFirst({
        where: { id: normalizedSubGoalId, userId: user.id, parentGoalId: workout.goalId, deletedAt: null },
        select: { id: true },
      });
      if (!subGoal) return NextResponse.json({ error: 'Sub-goal not found' }, { status: 404 });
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
    for (const field of allowedFields) {
      if (body[field] !== undefined) {
        if (field !== 'structuredSteps' && body[field] !== null && typeof body[field] === 'object') {
          return errorResponses.badRequest(`Invalid ${field}`);
        }
        if (field === 'scheduledDate') {
          updateData[field] = body[field] ? new Date(body[field]) : undefined;
        } else if (field === 'completedAt') {
          updateData[field] = body[field] ? new Date(body[field]) : null;
        } else if (field === 'linkedActivityId') {
          updateData[field] = normalizedLinkedActivityId;
        } else if (field === 'subGoalId') {
          updateData[field] = normalizedSubGoalId;
        } else {
          updateData[field] = body[field];
        }
      }
    }

    if (body.targetDistance === undefined && derivedTargetDistance !== undefined) {
      updateData.targetDistance = derivedTargetDistance;
    }
    if (body.targetPace === undefined && derivedTargetPace !== undefined) {
      updateData.targetPace = derivedTargetPace;
    }
    if (body.targetDuration === undefined && derivedTargetDuration !== undefined) {
      updateData.targetDuration = derivedTargetDuration;
    }

    if (body.isCompleted !== undefined) {
      if (body.completedAt === undefined) {
        updateData.completedAt = body.isCompleted ? (workout.completedAt ?? new Date()) : null;
      }
      if (!body.isCompleted && body.linkedActivityId === undefined) {
        updateData.linkedActivityId = null;
      }
    }

    const txResult = await prisma.$transaction(async (tx) => {
      const locked = await lockGoalForWorkoutWrite(tx, workout.goalId, { userId: user.id });
      if (!locked) return { status: 404 as const };
      if (locked.requireWorkoutRevisions) return { status: 428 as const };

      if (adaptationType !== undefined && adaptationType !== null) {
        await lockHealthDataUser(tx, user.id);
        if (await healthDataConsentWithdrawn(user.id, tx)) {
          return { status: 400 as const, error: HEALTH_DATA_WITHDRAWN_MESSAGE };
        }
      }

      const saved = await tx.workout.update({
        where: { id, goal: { userId: user.id, deletedAt: null } },
        data: adaptationType === undefined ? updateData : { ...updateData, adaptationType },
      });

      if (adaptationType !== undefined) {
        const identity = { userId: user.id, originalWorkoutId: saved.id };

        if (adaptationType === null) {
          await tx.adaptedWorkout.updateMany({ where: identity, data: { isAccepted: false } });
        } else {
          const applied = {
            adaptedType: saved.workoutType,
            adaptationType,
            adaptedTargetDistance: saved.targetDistance,
            adaptedTargetDuration: saved.targetDuration,
            adaptedTargetPace: saved.targetPace,
            isAccepted: true,
          };

          await tx.adaptedWorkout.upsert({
            where: { userId_originalWorkoutId: identity },
            create: {
              ...identity,
              date: workout.scheduledDate,
              originalType: originalType ?? workout.workoutType,
              originalTargetDistance: workout.targetDistance ?? 0,
              originalTargetDuration: workout.targetDuration ?? 0,
              originalTargetPace: workout.targetPace ?? 0,
              ...applied,
            },
            update: applied,
          });
        }
      }

      return { status: 200 as const, saved };
    });

    if (txResult.status === 404) {
      return errorResponses.notFound('Workout');
    }
    if (txResult.status === 428) {
      return NextResponse.json(revisionRequired, { status: 428 });
    }
    if (txResult.status === 400) {
      return errorResponses.badRequest(txResult.error);
    }

    const updated = txResult.saved;

    await invalidateUserDashboardCache(user.id);

    return NextResponse.json({ ...serializeWorkoutDates(updated), warnings }, { headers: rateLimitHeaders(rateLimitResult) });
  } catch (error) {
    return handleApiError(error, {
      path: `/api/mobile/v1/workouts/${id}`,
    });
  }
}
