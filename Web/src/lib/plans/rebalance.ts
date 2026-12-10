/**
 * Adaptive Plan Rebalancer
 *
 * Translates CalendarStatusTag ranges (SICK, INJURED, TRAVEL, REST) into
 * PlanChangeOperation[] arrays compatible with previewPlanChange / applyPlanChange.
 */

export type PlanChangeOperation =
    | { type: 'MOVE'; workoutId: string; scheduledDate: string }
    | { type: 'REDUCE'; workoutId: string; targetDurationSeconds: number };
import { MAX_REPEAT_DEPTH, resolveWorkoutSport, structuredWorkoutV2Schema } from '@/lib/plans/structured';

export type StatusTagType = 'SICK' | 'INJURED' | 'TRAVEL' | 'REST';

export interface StatusTagInput {
    type: StatusTagType | string;
    startDate: string; // YYYY-MM-DD
    endDate: string;   // YYYY-MM-DD
    affectedSports?: string[];
    volumeReductionPct?: number | null;
}

export interface RebalanceWorkoutInput {
    id: string;
    scheduledDateLocal: string; // YYYY-MM-DD
    workoutType: string;
    sport?: string | null;
    isCompleted: boolean;
    targetDuration?: number | null;
    structuredSteps?: unknown;
}

export interface RebalanceProposal {
    operations: PlanChangeOperation[];
    summary: string;
    affectedCount: number;
    skippedUnsupportedReductions: number;
}

const KEY_WORKOUT_TYPES = new Set([
    'TEMPO', 'INTERVALS', 'REPETITIONS', 'FARTLEK', 'LONG_RUN', 'RIDE',
]);

const TAG_SEVERITY: Record<string, number> = {
    SICK: 4,
    INJURED: 4,
    REST: 3,
    TRAVEL: 2,
};

function addDaysIso(isoDate: string, days: number): string {
    const dt = new Date(`${isoDate}T00:00:00.000Z`);
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
}

function analyzeTimeBasedTree(nodes: unknown[], depth = 0): { ok: boolean; totalSeconds: number; minStepSeconds: number } {
    if (depth >= MAX_REPEAT_DEPTH) return { ok: false, totalSeconds: 0, minStepSeconds: 0 };
    let totalSeconds = 0;
    let minStepSeconds = Infinity;
    for (const node of nodes) {
        if (!node || typeof node !== 'object') return { ok: false, totalSeconds: 0, minStepSeconds: 0 };
        const n = node as Record<string, unknown>;
        if (n.kind === 'repeat') {
            const times = typeof n.times === 'number' ? n.times : 0;
            if (times < 1 || !Array.isArray(n.steps) || n.steps.length === 0) {
                return { ok: false, totalSeconds: 0, minStepSeconds: 0 };
            }
            const child = analyzeTimeBasedTree(n.steps, depth + 1);
            if (!child.ok) return child;
            let restSec = 0;
            if (n.setRest) {
                const sr = n.setRest as Record<string, unknown>;
                if (sr.type !== 'time' || typeof sr.seconds !== 'number' || sr.seconds <= 0) {
                    return { ok: false, totalSeconds: 0, minStepSeconds: 0 };
                }
                restSec = sr.seconds;
                minStepSeconds = Math.min(minStepSeconds, sr.seconds);
            }
            totalSeconds += child.totalSeconds * times + restSec * Math.max(0, times - 1);
            minStepSeconds = Math.min(minStepSeconds, child.minStepSeconds);
        } else {
            const dur = n.duration as Record<string, unknown> | undefined;
            if (dur?.type !== 'time' || typeof dur.seconds !== 'number' || dur.seconds <= 0) {
                return { ok: false, totalSeconds: 0, minStepSeconds: 0 };
            }
            totalSeconds += dur.seconds;
            minStepSeconds = Math.min(minStepSeconds, dur.seconds);
        }
    }
    return { ok: totalSeconds > 0, totalSeconds, minStepSeconds: Number.isFinite(minStepSeconds) ? minStepSeconds : 0 };
}

function getStructuredTimeInfo(workout: RebalanceWorkoutInput): { totalSeconds: number; minStepSeconds: number } | null {
    if (!workout.targetDuration || workout.targetDuration < 1200) return null;
    if (!workout.structuredSteps || typeof workout.structuredSteps !== 'object') return null;
    const raw = workout.structuredSteps as Record<string, unknown>;
    const candidate = raw.source ? raw : { ...raw, source: 'engine' };
    const parsed = structuredWorkoutV2Schema.safeParse(candidate);
    if (!parsed.success || parsed.data.steps.length === 0) return null;
    const analysis = analyzeTimeBasedTree(parsed.data.steps, 0);
    if (!analysis.ok) return null;
    return { totalSeconds: analysis.totalSeconds, minStepSeconds: analysis.minStepSeconds };
}

export function supportsDurationReduction(workout: RebalanceWorkoutInput): boolean {
    return getStructuredTimeInfo(workout) !== null;
}

function computeSafeReducedSeconds(workout: RebalanceWorkoutInput, keepRatio: number): number | null {
    const info = getStructuredTimeInfo(workout);
    if (!info || !workout.targetDuration) return null;
    const baseSeconds = Math.min(workout.targetDuration, info.totalSeconds);
    const reduced = Math.max(600, Math.round((baseSeconds * keepRatio) / 60) * 60);
    if (reduced >= baseSeconds) return null;
    const scale = reduced / info.totalSeconds;
    if (Math.round(info.minStepSeconds * scale) < 1) return null;
    return reduced;
}

function tagAppliesToWorkout(tag: StatusTagInput, workout: RebalanceWorkoutInput): boolean {
    if (!tag.affectedSports || tag.affectedSports.length === 0) return true;
    const wSport = resolveWorkoutSport(workout.workoutType, workout.sport);
    return tag.affectedSports.map((s) => s.toUpperCase()).includes(wSport.toUpperCase());
}

/**
 * Generates MOVE and REDUCE operations to adapt upcoming workouts around
 * SICK / INJURED / TRAVEL / REST tags without violating race date or overwriting
 * completed sessions.
 */
export function buildRebalanceOperations(params: {
    workouts: RebalanceWorkoutInput[];
    tags: StatusTagInput[];
    todayIso: string;
    raceDateIso?: string | null;
}): RebalanceProposal {
    const { workouts, tags, todayIso, raceDateIso } = params;
    const activeTags = tags
        .filter((t) => t.endDate >= todayIso)
        .sort((a, b) => a.startDate.localeCompare(b.startDate));

    if (activeTags.length === 0) {
        return {
            operations: [],
            summary: 'No active status tags overlap upcoming workouts.',
            affectedCount: 0,
            skippedUnsupportedReductions: 0,
        };
    }

    const isDateBlockedForWorkout = (dateIso: string, workout: RebalanceWorkoutInput): boolean =>
        activeTags.some((t) => {
            const tp = t.type.toUpperCase();
            if (tp !== 'SICK' && tp !== 'INJURED' && tp !== 'REST') return false;
            return dateIso >= t.startDate && dateIso <= t.endDate && tagAppliesToWorkout(t, workout);
        });

    const isRecoveryDateForWorkout = (dateIso: string, workout: RebalanceWorkoutInput): boolean => {
        if (isDateBlockedForWorkout(dateIso, workout)) return false;
        return activeTags.some((t) => {
            const tp = t.type.toUpperCase();
            if (tp !== 'SICK' && tp !== 'INJURED') return false;
            if (!tagAppliesToWorkout(t, workout)) return false;
            const recStart = addDaysIso(t.endDate, 1);
            const recEnd = addDaysIso(t.endDate, 3);
            return dateIso >= recStart && dateIso <= recEnd;
        });
    };

    // Track workout counts per date (excluding explicit REST placeholders) so double-session days stay occupied
    const occupiedCounts = new Map<string, number>();
    for (const w of workouts) {
        if (w.workoutType !== 'REST') {
            occupiedCounts.set(w.scheduledDateLocal, (occupiedCounts.get(w.scheduledDateLocal) ?? 0) + 1);
        }
    }

    const operations: PlanChangeOperation[] = [];
    let skippedUnsupportedReductions = 0;
    let movedCount = 0;
    let recoveryReduceCount = 0;
    let travelReduceCount = 0;

    // Never move or reduce completed workouts, REST placeholders, or RACE workouts
    const upcoming = workouts
        .filter((w) => !w.isCompleted && w.scheduledDateLocal >= todayIso && w.workoutType !== 'REST' && w.workoutType !== 'RACE')
        .sort((a, b) => a.scheduledDateLocal.localeCompare(b.scheduledDateLocal));

    for (const workout of upcoming) {
        const date = workout.scheduledDateLocal;
        const coveringTags = activeTags.filter(
            (t) => date >= t.startDate && date <= t.endDate && tagAppliesToWorkout(t, workout)
        );
        // Pick highest-severity covering tag (SICK/INJURED > REST > TRAVEL), breaking ties by latest endDate
        const matchingTag = coveringTags.sort((a, b) => {
            const sevDiff = (TAG_SEVERITY[b.type.toUpperCase()] ?? 0) - (TAG_SEVERITY[a.type.toUpperCase()] ?? 0);
            return sevDiff !== 0 ? sevDiff : b.endDate.localeCompare(a.endDate);
        })[0];

        if (matchingTag) {
            const type = matchingTag.type.toUpperCase();
            if (type === 'TRAVEL') {
                if (matchingTag.volumeReductionPct === 0) {
                    continue;
                }
                const rawPct = typeof matchingTag.volumeReductionPct === 'number' && matchingTag.volumeReductionPct > 0
                    ? Math.min(75, matchingTag.volumeReductionPct)
                    : 30;
                const keepRatio = Math.max(0.25, 1 - rawPct / 100);
                const reduced = computeSafeReducedSeconds(workout, keepRatio);
                if (reduced != null) {
                    operations.push({
                        type: 'REDUCE',
                        workoutId: workout.id,
                        targetDurationSeconds: reduced,
                    });
                    travelReduceCount++;
                } else if (KEY_WORKOUT_TYPES.has(workout.workoutType)) {
                    skippedUnsupportedReductions++;
                }
                continue;
            }

            // SICK, INJURED, or REST: shift workouts after the blocked range
            let candidate = addDaysIso(matchingTag.endDate, 1);
            let shifted: string | null = null;
            for (let attempt = 0; attempt < 21; attempt++) {
                if (raceDateIso && candidate >= raceDateIso) break;
                if (!isDateBlockedForWorkout(candidate, workout) && (occupiedCounts.get(candidate) ?? 0) === 0) {
                    shifted = candidate;
                    break;
                }
                candidate = addDaysIso(candidate, 1);
            }

            if (shifted) {
                operations.push({
                    type: 'MOVE',
                    workoutId: workout.id,
                    scheduledDate: shifted,
                });
                const prevCount = occupiedCounts.get(date) ?? 0;
                if (prevCount <= 1) occupiedCounts.delete(date);
                else occupiedCounts.set(date, prevCount - 1);
                occupiedCounts.set(shifted, (occupiedCounts.get(shifted) ?? 0) + 1);
                movedCount++;
            }
            continue;
        }

        // Return-to-training taper-in: reduce duration by 25% on first 3 days post-illness/injury
        if (isRecoveryDateForWorkout(date, workout)) {
            const reduced = computeSafeReducedSeconds(workout, 0.75);
            if (reduced != null) {
                operations.push({
                    type: 'REDUCE',
                    workoutId: workout.id,
                    targetDurationSeconds: reduced,
                });
                recoveryReduceCount++;
            } else {
                skippedUnsupportedReductions++;
            }
        }
    }

    const parts: string[] = [];
    if (movedCount > 0) parts.push(`move ${movedCount} workout${movedCount > 1 ? 's' : ''} out of blocked days`);
    if (recoveryReduceCount > 0) parts.push(`reduce duration on ${recoveryReduceCount} return-to-training session${recoveryReduceCount > 1 ? 's' : ''}`);
    if (travelReduceCount > 0) parts.push(`scale down ${travelReduceCount} travel-week session${travelReduceCount > 1 ? 's' : ''}`);
    if (skippedUnsupportedReductions > 0) {
        parts.push(`${skippedUnsupportedReductions} distance/lap-based workout${skippedUnsupportedReductions > 1 ? 's' : ''} kept as-is for manual edit`);
    }

    return {
        operations,
        summary: parts.length > 0
            ? `Proposed rebalance: ${parts.join(' and ')}.`
            : 'No automatic adjustments needed for current status tags.',
        affectedCount: operations.length,
        skippedUnsupportedReductions,
    };
}
