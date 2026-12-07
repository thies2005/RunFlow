import { prisma } from '@/lib/db';
import { PlanPhase, WorkoutType, type Prisma } from '@/generated/prisma/client';
import { lockGoalForWorkoutWrite, WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';

export const wholePlanSnapshotFilter = {
    scope: 'plan',
    OR: [{ operation: null }, { operation: { not: 'coaching_summary' } }],
} satisfies Prisma.PlanSnapshotWhereInput;

export async function createSnapshot(
    goalId: string, description?: string, operation?: string, db: Prisma.TransactionClient = prisma,
) {
    const workouts = await db.workout.findMany({
        where: { goalId },
        orderBy: { scheduledDate: 'asc' },
        select: {
            id: true,
            scheduledDate: true,
            workoutType: true,
            description: true,
            displayDesc: true,
            phase: true,
            order: true,
            notes: true,
            targetDistance: true,
            targetDuration: true,
            targetPace: true,
            targetPaceMinSecondsPerKm: true,
            targetPaceMaxSecondsPerKm: true,
            targetPaceZoneLabel: true,
            targetHrZone: true,
            targetHrMinBpm: true,
            targetHrMaxBpm: true,
            targetHrZoneLabel: true,
            targetPowerWatts: true,
            targetPowerMinWatts: true,
            targetPowerMaxWatts: true,
            targetPowerZone: true,
            targetFtpPercent: true,
            targetCadenceRpm: true,
            targetRpe: true,
            intensityZone: true,
            adaptationType: true,
            plannedTss: true,
            sport: true,
            isCompleted: true,
            completedAt: true,
            linkedActivityId: true,
            customName: true,
            color: true,
            structuredSteps: true,
            groupId: true,
            subGoalId: true,
            intervalProgressionId: true,
        },
    });

    const snapshot = await db.planSnapshot.create({
        data: {
            goalId,
            snapshot: workouts.map(workout => ({
                ...workout,
                scheduledDate: workout.scheduledDate.toISOString(),
                completedAt: workout.completedAt?.toISOString() ?? null,
            })),
            description: description || `Auto-snapshot before ${operation || 'operation'}`,
            operation,
        },
    });

    const count = await db.planSnapshot.count({
        where: {
            goalId,
            ...wholePlanSnapshotFilter,
        },
    });

    if (count > 50) {
        const oldest = await db.planSnapshot.findMany({
            where: {
                goalId,
                ...wholePlanSnapshotFilter,
            },
            orderBy: { createdAt: 'asc' },
            take: count - 50,
            select: { id: true },
        });

        if (oldest.length > 0) {
            await db.planSnapshot.deleteMany({
                where: { id: { in: oldest.map(s => s.id) } },
            });
        }
    }

    return snapshot;
}

export async function restoreFromSnapshot(goalId: string, userId: string, snapshotId?: string, takeBackupSnapshot = false) {
    return await prisma.$transaction(async (tx) => {
        // Lock the owned, non-deleted Goal first so enrollment cannot commit
        // between snapshot selection and whole-plan replacement.
        const locked = await lockGoalForWorkoutWrite(tx, goalId, { userId });
        if (!locked) {
            throw new Error('No snapshot found');
        }
        if (locked.requireWorkoutRevisions) {
            throw new WorkoutRevisionRequiredError();
        }

        const snapshot = await tx.planSnapshot.findFirst({
            where: {
                goalId,
                goal: { userId, deletedAt: null },
                ...(snapshotId ? { id: snapshotId } : {}),
                ...wholePlanSnapshotFilter,
            },
            orderBy: { createdAt: 'desc' },
        });

        if (!snapshot) {
            throw new Error('No snapshot found');
        }

        if (!Array.isArray(snapshot.snapshot)) {
            return false;
        }

        const workoutsData = snapshot.snapshot as Array<Record<string, unknown>>;

        if (takeBackupSnapshot) {
            await createSnapshot(goalId, `Pre-restore backup before restoring snapshot ${snapshot.id}`, 'pre_restore_backup', tx);
        }

        const linkedActivityIds = workoutsData.flatMap(w => typeof w.linkedActivityId === 'string' ? [w.linkedActivityId] : []);
        const subGoalIds = workoutsData.flatMap(w => typeof w.subGoalId === 'string' ? [w.subGoalId] : []);
        const progressionIds = workoutsData.flatMap(w => typeof w.intervalProgressionId === 'string' ? [w.intervalProgressionId] : []);
        const activities = linkedActivityIds.length === 0 ? [] : await tx.activity.findMany({
            where: { userId, id: { in: linkedActivityIds } },
            select: { id: true },
        });
        const subGoals = subGoalIds.length === 0 ? [] : await tx.goal.findMany({
            where: { userId, parentGoalId: goalId, deletedAt: null, id: { in: subGoalIds } },
            select: { id: true },
        });
        const progressions = progressionIds.length === 0 ? [] : await tx.intervalProgression.findMany({
            where: { goalId, id: { in: progressionIds } },
            select: { id: true },
        });
        const ownedProgressionIds = new Set(progressions.map(progression => progression.id));
        const ownedActivityIds = new Set(activities.map(activity => activity.id));
        const ownedSubGoalIds = new Set(subGoals.map(goal => goal.id));

        const previouslyAdapted = await tx.workout.findMany({
            where: { goalId, adaptationType: { not: null } },
            select: { id: true },
        });
        await tx.workout.deleteMany({ where: { goalId } });
        if (previouslyAdapted.length > 0) {
            await tx.adaptedWorkout.updateMany({
                where: { userId, originalWorkoutId: { in: previouslyAdapted.map(w => w.id) } },
                data: { isAccepted: false },
            });
        }

        for (const w of workoutsData) {
            const { ...data } = w;
            const restored = await tx.workout.create({
                data: {
                    ...(data.id ? { id: data.id as string } : {}),
                    goalId,
                    scheduledDate: new Date(data.scheduledDate as string | Date),
                    workoutType: data.workoutType as WorkoutType,
                    description: (data.description as string) || '',
                    displayDesc: data.displayDesc as string | undefined,
                    phase: (data.phase as PlanPhase) || PlanPhase.BASE,
                    order: (data.order as number) || 0,
                    notes: data.notes as string | undefined,
                    targetDistance: data.targetDistance != null ? (data.targetDistance as number) : undefined,
                    targetDuration: data.targetDuration != null ? (data.targetDuration as number) : undefined,
                    targetPace: data.targetPace != null ? (data.targetPace as number) : undefined,
                    targetPaceMinSecondsPerKm: data.targetPaceMinSecondsPerKm != null ? (data.targetPaceMinSecondsPerKm as number) : undefined,
                    targetPaceMaxSecondsPerKm: data.targetPaceMaxSecondsPerKm != null ? (data.targetPaceMaxSecondsPerKm as number) : undefined,
                    targetPaceZoneLabel: data.targetPaceZoneLabel as string | undefined,
                    targetHrZone: data.targetHrZone != null ? (data.targetHrZone as number) : undefined,
                    targetHrMinBpm: data.targetHrMinBpm != null ? (data.targetHrMinBpm as number) : undefined,
                    targetHrMaxBpm: data.targetHrMaxBpm != null ? (data.targetHrMaxBpm as number) : undefined,
                    targetHrZoneLabel: data.targetHrZoneLabel as string | undefined,
                    targetPowerWatts: data.targetPowerWatts != null ? (data.targetPowerWatts as number) : undefined,
                    targetPowerMinWatts: data.targetPowerMinWatts != null ? (data.targetPowerMinWatts as number) : undefined,
                    targetPowerMaxWatts: data.targetPowerMaxWatts != null ? (data.targetPowerMaxWatts as number) : undefined,
                    targetPowerZone: data.targetPowerZone != null ? (data.targetPowerZone as number) : undefined,
                    targetFtpPercent: data.targetFtpPercent != null ? (data.targetFtpPercent as number) : undefined,
                    targetCadenceRpm: data.targetCadenceRpm != null ? (data.targetCadenceRpm as number) : undefined,
                    targetRpe: data.targetRpe != null ? (data.targetRpe as number) : undefined,
                    intensityZone: data.intensityZone as string | undefined,
                    adaptationType: (data.adaptationType as string | undefined) ?? null,
                    plannedTss: data.plannedTss != null ? (data.plannedTss as number) : undefined,
                    sport: (data.sport as string) || 'RUN',
                    isCompleted: Boolean(data.isCompleted),
                    completedAt: data.completedAt ? new Date(data.completedAt as string | Date) : undefined,
                    linkedActivityId: typeof data.linkedActivityId === 'string' && ownedActivityIds.has(data.linkedActivityId) ? data.linkedActivityId : undefined,
                    customName: data.customName as string | undefined,
                    color: data.color as string | undefined,
                    structuredSteps: (data.structuredSteps ?? undefined) as Prisma.InputJsonValue | undefined,
                    groupId: data.groupId as string | undefined,
                    subGoalId: typeof data.subGoalId === 'string' && ownedSubGoalIds.has(data.subGoalId) ? data.subGoalId : undefined,
                    intervalProgressionId: typeof data.intervalProgressionId === 'string' && ownedProgressionIds.has(data.intervalProgressionId)
                        ? data.intervalProgressionId : undefined,
                },
            });
            if (restored.adaptationType) {
                await tx.adaptedWorkout.updateMany({
                    where: { userId, originalWorkoutId: restored.id },
                    data: {
                        adaptationType: restored.adaptationType,
                        adaptedType: restored.workoutType,
                        adaptedTargetDistance: restored.targetDistance,
                        adaptedTargetDuration: restored.targetDuration,
                        adaptedTargetPace: restored.targetPace,
                        isAccepted: true,
                    },
                });
            }
        }

        return snapshot;
    }, { isolationLevel: 'RepeatableRead', timeout: 30_000 });
}
