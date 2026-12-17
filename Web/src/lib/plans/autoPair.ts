/**
 * Automatic Activity-to-Workout Pairing
 *
 * Links newly synced or uploaded activities to matching incomplete planned workouts
 * when there is a single unambiguous same-day, same-sport candidate.
 */

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logging/logger';
import { resolveWorkoutSport } from '@/lib/plans/structured';
import type { ActivityType } from '@/generated/prisma/client';

export interface PairableActivity {
    id: string;
    type: ActivityType | string;
    startDate: Date;
    distance: number;
    movingTime: number;
}

export interface AutoPairResult {
    pairedCount: number;
    pairs: Array<{ workoutId: string; activityId: string }>;
}

function mapActivityToSport(type: string): string {
    const upper = type.trim().toUpperCase();
    if (upper === 'RIDE' || upper === 'VIRTUAL_RIDE') return 'BIKE';
    if (upper === 'WORKOUT' || upper === 'WEIGHTTRAINING') return 'STRENGTH';
    if (upper === 'RUN') return 'RUN';
    if (upper === 'SWIM') return 'SWIM';
    return upper;
}

function utcDateKey(date: Date): string {
    return date.toISOString().slice(0, 10);
}

function localDateKey(date: Date, timeZone: string): string {
    try {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).format(date);
    } catch {
        return utcDateKey(date);
    }
}

/**
 * Compute whether an activity is a confident match for a planned workout.
 * Returns true if the workout is the sole same-day same-sport workout OR
 * distance/duration is within ±45% of planned targets.
 */
export function isConfidentWorkoutMatch(
    activity: PairableActivity,
    workout: {
        targetDuration?: number | null;
        targetDistance?: number | null;
    },
    isSoleSameSportCandidate: boolean
): boolean {
    if (isSoleSameSportCandidate) {
        // Guard against linking a 3-minute warm-up walk/test to a key workout
        if (workout.targetDuration && workout.targetDuration >= 1200 && activity.movingTime < 300) {
            return false;
        }
        // Only apply the short-distance guard when GPS/distance data is actually recorded
        if (workout.targetDistance && workout.targetDistance >= 3000 && activity.distance > 0 && activity.distance < 1000) {
            return false;
        }
        return true;
    }

    const checks: number[] = [];
    if (workout.targetDistance && workout.targetDistance > 0 && activity.distance > 0) {
        checks.push(Math.abs(activity.distance - workout.targetDistance) / workout.targetDistance);
    }
    if (workout.targetDuration && workout.targetDuration > 0 && activity.movingTime > 0) {
        checks.push(Math.abs(activity.movingTime - workout.targetDuration) / workout.targetDuration);
    }
    if (checks.length === 0) return false;
    const minDiff = Math.min(...checks);
    return minDiff <= 0.45;
}

export async function autoPairActivitiesToWorkouts(
    userId: string,
    activities: PairableActivity[]
): Promise<AutoPairResult> {
    if (!activities.length) return { pairedCount: 0, pairs: [] };

    try {
        const validActivities = activities.filter((a) => Number.isFinite(a.startDate.getTime()));
        if (!validActivities.length) return { pairedCount: 0, pairs: [] };

        let minTs = Infinity;
        let maxTs = -Infinity;
        for (const a of validActivities) {
            const ts = a.startDate.getTime();
            if (ts < minTs) minTs = ts;
            if (ts > maxTs) maxTs = ts;
        }
        const minDate = new Date(minTs - 48 * 60 * 60 * 1000);
        const maxDate = new Date(maxTs + 48 * 60 * 60 * 1000);

        const [userRow, existingLinks, candidateWorkouts] = await Promise.all([
            prisma.user.findUnique({
                where: { id: userId },
                select: { trainingTimezone: true },
            }).catch(() => null),
            prisma.workout.findMany({
                where: {
                    linkedActivityId: { in: validActivities.map((a) => a.id) },
                    goal: { userId },
                },
                select: { linkedActivityId: true },
            }),
            prisma.workout.findMany({
                where: {
                    goal: { userId, isActive: true, deletedAt: null },
                    isCompleted: false,
                    linkedActivityId: null,
                    workoutType: { not: 'REST' },
                    OR: [
                        { scheduledDateLocal: { gte: minDate, lte: maxDate } },
                        { scheduledDate: { gte: minDate, lte: maxDate } },
                    ],
                },
                select: {
                    id: true,
                    revision: true,
                    scheduledDate: true,
                    scheduledDateLocal: true,
                    workoutType: true,
                    sport: true,
                    targetDuration: true,
                    targetDistance: true,
                },
            }),
        ]);

        if (!candidateWorkouts.length) return { pairedCount: 0, pairs: [] };

        const timeZone = userRow?.trainingTimezone || 'UTC';
        const claimedWorkoutIds = new Set<string>();
        const claimedActivityIds = new Set<string>(
            existingLinks.map((l) => l.linkedActivityId).filter((id): id is string => Boolean(id))
        );
        const pairs: Array<{ workoutId: string; activityId: string }> = [];

        // Precompute total same-day same-sport counts before claiming
        const daySportCounts = new Map<string, number>();
        for (const w of candidateWorkouts) {
            const wDay = w.scheduledDateLocal
                ? utcDateKey(w.scheduledDateLocal)
                : utcDateKey(w.scheduledDate);
            const wSport = resolveWorkoutSport(w.workoutType, w.sport);
            const key = `${wDay}:${wSport}`;
            daySportCounts.set(key, (daySportCounts.get(key) ?? 0) + 1);
        }

        // Sort activities longest-first so key sessions claim before short warmups
        const sortedActivities = [...validActivities].sort((a, b) => b.movingTime - a.movingTime);

        for (const activity of sortedActivities) {
            if (claimedActivityIds.has(activity.id)) continue;
            const actSport = mapActivityToSport(String(activity.type));
            const actDay = localDateKey(activity.startDate, timeZone);

            const sameDaySameSport = candidateWorkouts.filter((w) => {
                if (claimedWorkoutIds.has(w.id)) return false;
                const wDay = w.scheduledDateLocal
                    ? utcDateKey(w.scheduledDateLocal)
                    : utcDateKey(w.scheduledDate);
                if (wDay !== actDay) return false;
                const wSport = resolveWorkoutSport(w.workoutType, w.sport);
                return wSport === actSport;
            });

            if (sameDaySameSport.length === 0) continue;

            const isSole = (daySportCounts.get(`${actDay}:${actSport}`) ?? 0) === 1;
            const matches = sameDaySameSport.filter((w) => isConfidentWorkoutMatch(activity, w, isSole));

            // Only auto-link if unambiguous (exactly 1 confident match)
            if (matches.length === 1) {
                const chosen = matches[0];
                const updated = await prisma.workout.updateMany({
                    where: {
                        id: chosen.id,
                        revision: chosen.revision,
                        goal: { userId, isActive: true, deletedAt: null },
                        linkedActivityId: null,
                        isCompleted: false,
                    },
                    data: {
                        linkedActivityId: activity.id,
                        isCompleted: true,
                        completedAt: activity.startDate,
                    },
                });
                if (updated.count === 1) {
                    claimedWorkoutIds.add(chosen.id);
                    claimedActivityIds.add(activity.id);
                    pairs.push({ workoutId: chosen.id, activityId: activity.id });
                }
            }
        }

        return { pairedCount: pairs.length, pairs };
    } catch (error) {
        logger.warn('[AutoPair] Non-fatal error while auto-pairing activities', {
            userId,
            error: error instanceof Error ? error.message : String(error),
        });
        return { pairedCount: 0, pairs: [] };
    }
}
