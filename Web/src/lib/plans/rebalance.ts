import { structuredWorkoutV2Schema, type StepNode } from './structured';

export type RebalanceOperation =
    | { type: 'MOVE'; workoutId: string; scheduledDate: string }
    | { type: 'REDUCE'; workoutId: string; targetDurationSeconds: number };

export interface RebalanceWorkoutInput {
    id: string;
    scheduledDateLocal: string; // YYYY-MM-DD
    workoutType: string;
    sport?: string | null;
    isCompleted: boolean;
    targetDuration: number | null; // seconds
    structuredSteps?: unknown;
}

export interface StatusTagInput {
    type: string; // SICK | INJURED | TRAVEL | REST
    startDate: string; // YYYY-MM-DD
    endDate: string; // YYYY-MM-DD
}

export interface RebalanceProposal {
    operations: RebalanceOperation[];
    summary: string;
    affectedCount: number;
    skippedUnsupportedReductions: number;
}

const KEY_WORKOUT_TYPES = new Set([
    'TEMPO', 'INTERVALS', 'REPETITIONS', 'FARTLEK', 'LONG_RUN', 'LONG_RIDE', 'RIDE_INTERVALS', 'RACE',
]);

function addDaysIso(isoDate: string, days: number): string {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
}

function isDateInRange(date: string, start: string, end: string): boolean {
    return date >= start && date <= end;
}

function isTimeBasedTree(steps: StepNode[]): boolean {
    for (const node of steps) {
        if (node.kind === 'repeat') {
            if (!isTimeBasedTree(node.steps)) return false;
        } else if (node.duration.type !== 'time') {
            return false;
        }
    }
    return true;
}

/**
 * Guard matching `plan-change.ts` REDUCE capability:
 * Only supports workouts with a positive targetDuration and either no structuredSteps
 * or a valid StructuredWorkoutV2 tree where every leaf step uses `duration.type === 'time'`.
 */
export function supportsDurationReduction(workout: RebalanceWorkoutInput): boolean {
    if (!workout.targetDuration || workout.targetDuration < 600) return false;
    if (workout.structuredSteps == null) return true;
    const parsed = structuredWorkoutV2Schema.safeParse(workout.structuredSteps);
    if (!parsed.success) return false;
    return isTimeBasedTree(parsed.data.steps);
}

/**
 * Pure planner that computes safe MOVE / REDUCE operations to adapt upcoming
 * workouts around SICK / INJURED / TRAVEL / REST calendar status tags (and
 * optionally apply a return-to-training load reduction for 3 days after
 * SICK or INJURED blocks).
 */
export function buildRebalanceOperations(params: {
    workouts: RebalanceWorkoutInput[];
    tags: StatusTagInput[];
    todayIso: string;
    raceDateIso?: string | null;
    returnReductionRatio?: number; // default 0.75 (25% reduction)
}): RebalanceProposal {
    const { workouts, tags, todayIso, raceDateIso } = params;
    const reductionRatio = params.returnReductionRatio ?? 0.75;

    const activeTags = tags.filter((t) => t.endDate >= todayIso);
    if (activeTags.length === 0) {
        return {
            operations: [],
            summary: 'No active or upcoming sick, injury, travel, or rest blocks found.',
            affectedCount: 0,
            skippedUnsupportedReductions: 0,
        };
    }

    const blockedDates = new Set<string>();
    const recoveryWindowDates = new Set<string>();

    for (const tag of activeTags) {
        let cur = tag.startDate;
        let safety = 0;
        while (cur <= tag.endDate && safety < 60) {
            blockedDates.add(cur);
            cur = addDaysIso(cur, 1);
            safety++;
        }
        if (tag.type === 'SICK' || tag.type === 'INJURED') {
            for (let i = 1; i <= 3; i++) {
                const recDay = addDaysIso(tag.endDate, i);
                if (!blockedDates.has(recDay)) {
                    recoveryWindowDates.add(recDay);
                }
            }
        }
    }

    const occupiedDates = new Set<string>(
        workouts.filter((w) => !blockedDates.has(w.scheduledDateLocal)).map((w) => w.scheduledDateLocal)
    );

    const operations: RebalanceOperation[] = [];
    const seenOps = new Set<string>();
    let skippedUnsupportedReductions = 0;

    const upcoming = workouts
        .filter((w) => !w.isCompleted && w.scheduledDateLocal >= todayIso && w.workoutType !== 'REST')
        .sort((a, b) => a.scheduledDateLocal.localeCompare(b.scheduledDateLocal));

    for (const workout of upcoming) {
        const date = workout.scheduledDateLocal;

        if (blockedDates.has(date)) {
            const matchingTag = activeTags.find((t) => isDateInRange(date, t.startDate, t.endDate));
            const isKeySession = KEY_WORKOUT_TYPES.has(workout.workoutType);

            // For TRAVEL: only shift key sessions; reduce easy sessions if compatible.
            if (matchingTag?.type === 'TRAVEL' && !isKeySession) {
                if (supportsDurationReduction(workout) && workout.targetDuration) {
                    const reduced = Math.max(600, Math.round((workout.targetDuration * 0.7) / 60) * 60);
                    if (reduced < workout.targetDuration) {
                        const key = `${workout.id}:REDUCE`;
                        if (!seenOps.has(key)) {
                            seenOps.add(key);
                            operations.push({ type: 'REDUCE', workoutId: workout.id, targetDurationSeconds: reduced });
                        }
                    }
                }
                continue;
            }

            // Find the earliest open day after the blocked window (up to +10 days, before race date)
            let candidate = addDaysIso(matchingTag ? matchingTag.endDate : date, 1);
            let shifted: string | null = null;
            for (let offset = 0; offset < 10; offset++) {
                const d = addDaysIso(candidate, offset);
                if (raceDateIso && d >= raceDateIso) break;
                if (!blockedDates.has(d) && !occupiedDates.has(d)) {
                    shifted = d;
                    break;
                }
            }

            if (shifted) {
                occupiedDates.add(shifted);
                const key = `${workout.id}:MOVE`;
                if (!seenOps.has(key)) {
                    seenOps.add(key);
                    operations.push({ type: 'MOVE', workoutId: workout.id, scheduledDate: shifted });
                }
            }
            continue;
        }

        // Gentle return-to-training reduction during the 3 days following SICK/INJURED
        if (recoveryWindowDates.has(date) && workout.targetDuration) {
            if (supportsDurationReduction(workout)) {
                const reduced = Math.max(900, Math.round((workout.targetDuration * reductionRatio) / 60) * 60);
                if (reduced < workout.targetDuration) {
                    const key = `${workout.id}:REDUCE`;
                    if (!seenOps.has(key)) {
                        seenOps.add(key);
                        operations.push({ type: 'REDUCE', workoutId: workout.id, targetDurationSeconds: reduced });
                    }
                }
            } else {
                skippedUnsupportedReductions++;
            }
        }
    }

    const moveCount = operations.filter((o) => o.type === 'MOVE').length;
    const reduceCount = operations.filter((o) => o.type === 'REDUCE').length;
    const parts: string[] = [];
    if (moveCount > 0) parts.push(`move ${moveCount} workout${moveCount === 1 ? '' : 's'} out of blocked days`);
    if (reduceCount > 0) parts.push(`reduce duration on ${reduceCount} return-to-training session${reduceCount === 1 ? '' : 's'}`);

    return {
        operations,
        summary: parts.length > 0
            ? `Proposed rebalance: ${parts.join(' and ')}.`
            : 'No upcoming workouts conflict with your active status tags.',
        affectedCount: new Set(operations.map((o) => o.workoutId)).size,
        skippedUnsupportedReductions,
    };
}
