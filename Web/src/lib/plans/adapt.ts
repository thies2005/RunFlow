import { prisma } from '@/lib/db';
import { recalculateWorkoutPaces } from '@/lib/plans/recalculate-paces';
import { bestEffortVdot } from '@/lib/metrics/effectiveVdot';
import type { HrZoneInput } from '@/lib/metrics/hr-zones';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

/** Minimum VDOT delta (vs. the goal's current VDOT) required to apply an explicit pace recalculation. */
export const VDOT_ADAPTIVITY_THRESHOLD = 2;

/** Look back window used to estimate the best-effort VDOT after a completion. */
const ADAPTIVITY_LOOKBACK_DAYS = 90;

export interface AdaptResult {
    adapted: boolean;
    reason: string;
    workoutsUpdated: number;
    newVdot?: number;
    previousVdot?: number;
}

/** Explicitly apply a meaningful performance-based VDOT change to future workouts. */
export async function adaptPlanFromRecentActivities(
    goalId: string,
    userId: string,
    asOfDate?: Date,
): Promise<AdaptResult> {
    const asOf = asOfDate ?? new Date();

    if (await healthDataConsentWithdrawn(userId)) {
        return { adapted: false, reason: 'Health data consent withdrawn', workoutsUpdated: 0 };
    }

    // --- 1. Load & scope the goal -------------------------------------------------
    const goal = await prisma.goal.findFirst({
        where: { id: goalId, userId, deletedAt: null },
        select: {
            id: true,
            userId: true,
            currentVdot: true,
            createdAt: true,
        },
    });

    if (!goal) {
        return { adapted: false, reason: 'Goal not found', workoutsUpdated: 0 };
    }

    const previousVdot = goal.currentVdot ?? 0;

    // --- 2. Load the plan's workouts (ordered) ------------------------------------
    // Fetching workouts lets us reason about the plan, but the actual pace
    // writes are delegated to `recalculateWorkoutPaces`, which itself filters
    // to `isCompleted === false`. We still confirm there are future, incomplete
    // workouts to update so we can short-circuit cleanly.
    const workouts = await prisma.workout.findMany({
        where: { goalId },
        orderBy: { scheduledDate: 'asc' },
        select: { id: true, isCompleted: true, scheduledDate: true },
    });

    const hasFutureIncompleteWorkouts = workouts.some(
        (w) => !w.isCompleted && new Date(w.scheduledDate) >= asOf,
    );
    if (!hasFutureIncompleteWorkouts) {
        return { adapted: false, reason: 'No future workouts to adapt', workoutsUpdated: 0 };
    }

    // --- 3. Estimate effective VDOT from recent activities ------------------------
    const lookbackStart = new Date(asOf.getTime() - ADAPTIVITY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);

    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            hrMax: true,
            vdotCorrectionFactor: true,
            hrRest: true,
            thresholdHeartRate: true,
            hrZone1Max: true,
            hrZone2Max: true,
            hrZone3Max: true,
            hrZone4Max: true,
            hrZone5Max: true,
            hrZone6Max: true,
        },
    });

    const correctionFactor = user?.vdotCorrectionFactor ?? 1.0;

    const recentActivities = await prisma.activity.findMany({
        where: {
            userId,
            type: 'RUN',
            startDate: { gte: lookbackStart, lte: asOf },
        },
        select: {
            startDate: true,
            distance: true,
            movingTime: true,
            type: true,
        },
        orderBy: { startDate: 'desc' },
    });

    if (recentActivities.length === 0) {
        return { adapted: false, reason: 'No completed activities to estimate VDOT', workoutsUpdated: 0 };
    }

    // Performance-based best-effort VDOT (no heart-rate input) — the same
    // planning metric used everywhere else.
    const newVdot = bestEffortVdot(recentActivities, correctionFactor, asOf);

    if (newVdot <= 0) {
        return { adapted: false, reason: 'Could not estimate VDOT from activities', workoutsUpdated: 0 };
    }

    // --- 4. Threshold check: only adapt on meaningful shifts ----------------------
    if (previousVdot > 0 && Math.abs(newVdot - previousVdot) < VDOT_ADAPTIVITY_THRESHOLD) {
        return {
            adapted: false,
            reason: 'VDOT unchanged within threshold',
            workoutsUpdated: 0,
            newVdot,
            previousVdot,
        };
    }

    // --- 5. Re-derive future paces (skips completed workouts) --------------------
    const hrInput: HrZoneInput | undefined = user
        ? {
              thresholdHeartRate: user.thresholdHeartRate ?? null,
              hrZone1Max: user.hrZone1Max ?? null,
              hrZone2Max: user.hrZone2Max ?? null,
              hrZone3Max: user.hrZone3Max ?? null,
              hrZone4Max: user.hrZone4Max ?? null,
              hrZone5Max: user.hrZone5Max ?? null,
              hrZone6Max: user.hrZone6Max ?? null,
              hrMax: user.hrMax ?? null,
              hrRest: user.hrRest ?? null,
          }
        : undefined;

    const result = await prisma.$transaction(async (tx) => {
        await lockHealthDataUser(tx, userId);
        if (await healthDataConsentWithdrawn(userId, tx)) {
            return null;
        }
        return recalculateWorkoutPaces(goalId, newVdot, hrInput, tx, asOf);
    }, { timeout: 30_000 });

    if (!result) {
        return { adapted: false, reason: 'Health data consent withdrawn', workoutsUpdated: 0 };
    }

    return {
        adapted: true,
        reason: `VDOT shifted from ${previousVdot || 'n/a'} to ${newVdot}; future paces re-derived`,
        workoutsUpdated: result.updatedCount,
        newVdot,
        previousVdot: previousVdot > 0 ? previousVdot : undefined,
    };
}
