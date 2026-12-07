import { flattenStructuredWorkout, parseStructuredWorkout, resolveWorkoutSport } from '@/lib/plans/structured';

type Metric = number | null | undefined;
type Coverage = 'COMPLETE' | 'PARTIAL' | 'MISSING';
export type ComplianceStatus =
    | 'ON_TARGET' | 'UNDER' | 'OVER' | 'SUBSTITUTED'
    | 'MISSED' | 'UPCOMING' | 'COMPLETED_UNLINKED' | 'INCOMPLETE_DATA';

export interface ComplianceWorkout {
    scheduledDate: Date | string;
    scheduledDateLocal?: Date | string | null;
    sport?: string | null;
    workoutType?: string | null;
    isCompleted: boolean;
    linkedActivityId?: string | null;
    targetDuration?: Metric; // seconds
    targetDistance?: Metric; // meters
    plannedTss?: Metric;
}

export interface ComplianceActivity {
    type: string;
    movingTime?: Metric; // seconds
    distance?: Metric; // meters
    runningTss?: Metric;
    bikeTss?: Metric;
}

interface ComplianceOptions {
    /** UTC reference day. Pass explicitly to classify unfinished workouts. */
    asOf?: Date | string;
}

interface WorkoutCompliance {
    status: ComplianceStatus;
    overallScore: number | null;
    durationPct: number | null;
    distancePct: number | null;
    tssPct: number | null;
    dataCoverage: Coverage;
    notes: string[];
}

function dayLabel(date: Date | string): string {
    return new Date(date).toISOString().slice(0, 10);
}

function workoutDay(workout: ComplianceWorkout): string {
    return dayLabel(workout.scheduledDateLocal ?? workout.scheduledDate);
}

function known(value: Metric): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function percentage(planned: Metric, actual: Metric): number | null {
    if (!known(planned) || !known(actual)) return null;
    if (planned === 0) return actual === 0 ? 100 : null;
    const pct = actual / planned * 100;
    return Number.isFinite(pct) ? pct : null;
}

function activitySport(activity: ComplianceActivity): string {
    const type = activity.type.trim().toUpperCase();
    if (type === 'RIDE' || type === 'VIRTUAL_RIDE') return 'BIKE';
    if (type === 'WORKOUT') return 'STRENGTH';
    return type;
}

function coverage(available: number, total: number): Coverage {
    if (available === 0) return 'MISSING';
    return available === total ? 'COMPLETE' : 'PARTIAL';
}

export function evaluateWorkoutCompliance(
    workout: ComplianceWorkout,
    linkedActivity?: ComplianceActivity | null,
    { asOf }: ComplianceOptions = {}
): WorkoutCompliance {
    const empty = {
        overallScore: null, durationPct: null, distancePct: null, tssPct: null,
        dataCoverage: 'MISSING' as const,
    };
    if (!linkedActivity) {
        if (workout.isCompleted) {
            return { ...empty, status: 'COMPLETED_UNLINKED', notes: ['Marked complete without a usable linked activity.'] };
        }
        if (asOf === undefined) {
            return { ...empty, status: 'INCOMPLETE_DATA', notes: ['A reference date is needed to classify this unfinished workout.'] };
        }
        return { ...empty, status: workoutDay(workout) < dayLabel(asOf) ? 'MISSED' : 'UPCOMING', notes: [] };
    }

    const plannedSport = resolveWorkoutSport(workout.workoutType, workout.sport);
    const actualSport = activitySport(linkedActivity);
    if (plannedSport !== actualSport) {
        return {
            ...empty,
            status: 'SUBSTITUTED',
            notes: [`Planned ${plannedSport}, recorded ${linkedActivity.type}.`],
        };
    }

    const actualTss = actualSport === 'RUN' ? linkedActivity.runningTss
        : actualSport === 'BIKE' ? linkedActivity.bikeTss : null;
    const durationPct = percentage(workout.targetDuration, linkedActivity.movingTime);
    const distancePct = percentage(workout.targetDistance, linkedActivity.distance);
    const tssPct = percentage(workout.plannedTss, actualTss);
    const ratios = [durationPct, distancePct, tssPct].filter(pct => pct !== null);
    const dataCoverage = coverage(ratios.length, 3);
    const notes = [
        [durationPct, 'Duration'],
        [distancePct, 'Distance'],
        [tssPct, 'TSS'],
    ].flatMap(([pct, label]) => pct === null ? [`${label} comparison unavailable.`] : []);
    if (ratios.length === 0) {
        return { ...empty, status: 'INCOMPLETE_DATA', notes };
    }

    const averagePct = ratios.reduce((sum, pct) => sum + pct / ratios.length, 0);
    const boundaryTolerance = 1e-10;
    // Score each metric by closeness to target so over- and under-shoots do not cancel out.
    const overallScore = ratios.reduce((sum, pct) => sum + Math.max(0, 100 - Math.abs(100 - pct)) / ratios.length, 0);
    return {
        status: averagePct < 85 - boundaryTolerance ? 'UNDER' : averagePct > 115 + boundaryTolerance ? 'OVER' : 'ON_TARGET',
        overallScore, durationPct, distancePct, tssPct, dataCoverage, notes,
    };
}

interface ComplianceLap {
    index?: number;
    distance?: Metric;
    movingTime?: Metric;
    averageHr?: Metric;
    averageWatts?: Metric;
}

export function evaluateIntervalCompliance(structuredSteps: unknown, laps?: readonly ComplianceLap[] | null) {
    const plan = parseStructuredWorkout(Array.isArray(structuredSteps)
        ? { version: 2, source: 'editor', steps: structuredSteps }
        : structuredSteps) ?? parseStructuredWorkout(structuredSteps);
    const steps = plan ? flattenStructuredWorkout(plan) : [];
    const workSteps = steps.flatMap((step, index) => step.kind === 'work' ? [{ target: step.target, index }] : []);
    const orderedLaps = (laps ?? []).map((lap, index) => ({ lap, index: lap.index ?? index }))
        .sort((a, b) => a.index - b.index)
        .map(({ lap }) => lap);
    // Some devices record only work laps. Otherwise retain positions for recovery and warmup laps.
    const workOnly = orderedLaps.length === workSteps.length;
    const intervals = workSteps.map(({ target, index }, workIndex) => {
        const lap = orderedLaps[workOnly ? workIndex : index];
        let actual: Metric;
        let min: Metric;
        let max: Metric;
        if (target?.type === 'pace') {
            if (known(lap?.movingTime) && known(lap?.distance) && lap.distance > 0) {
                actual = lap.movingTime / lap.distance * (target.unit === 'sec_per_km' ? 1000 : 100);
            }
            ({ min, max } = target);
        } else if (target?.type === 'hr') {
            actual = lap?.averageHr;
            ({ minBpm: min, maxBpm: max } = target);
        } else if (target?.type === 'power') {
            actual = lap?.averageWatts;
            ({ minWatts: min, maxWatts: max } = target);
        }

        const inTarget = known(actual) && (known(min) || known(max))
            ? (!known(min) || actual >= min * 0.95) && (!known(max) || actual <= max * 1.05)
            : null;
        return {
            stepIndex: index,
            lapIndex: lap ? lap.index ?? (workOnly ? workIndex : index) : null,
            targetType: target?.type ?? null,
            actual: actual ?? null,
            inTarget,
        };
    });
    const matchedCount = intervals.filter(interval => interval.lapIndex !== null).length;
    const scoredCount = intervals.filter(interval => interval.inTarget !== null).length;
    const inTargetCount = intervals.filter(interval => interval.inTarget === true).length;
    return {
        matchedCount,
        totalPlannedWorkSteps: workSteps.length,
        inTargetCount,
        adherencePct: scoredCount ? inTargetCount / scoredCount * 100 : null,
        intervals,
    };
}

export function summarizePlanCompliance(
    workouts: readonly (ComplianceWorkout & { id: string })[],
    activitiesById: ReadonlyMap<string, ComplianceActivity> | Readonly<Record<string, ComplianceActivity | undefined>>,
    options: ComplianceOptions = {}
) {
    // Credit shared activity IDs to the first workout in the caller's supplied order.
    const claimed = new Set<string>();
    const results = workouts.filter(workout => workout.workoutType !== 'REST').map(workout => {
        const activityId = workout.linkedActivityId;
        const activity = activityId
            ? ('get' in activitiesById && typeof activitiesById.get === 'function'
                ? activitiesById.get(activityId)
                : Object.hasOwn(activitiesById, activityId)
                    ? (activitiesById as Readonly<Record<string, ComplianceActivity | undefined>>)[activityId]
                    : undefined)
            : undefined;
        const duplicate = Boolean(activity && activityId && claimed.has(activityId));
        const linkedActivity = duplicate ? undefined : activity;
        if (linkedActivity && activityId) claimed.add(activityId);
        const result = evaluateWorkoutCompliance(workout, linkedActivity, options);
        if (duplicate) result.notes.push('Linked activity already credited to another workout.');
        return {
            workoutId: workout.id,
            date: workoutDay(workout),
            linkedActivityId: linkedActivity ? activityId : null,
            completed: !duplicate && (workout.isCompleted || Boolean(linkedActivity)),
            ...result,
        };
    });

    const scores = results.flatMap(result => result.overallScore === null ? [] : [result.overallScore]);
    const countStatus = (status: ComplianceStatus) => results.filter(result => result.status === status).length;
    const eligible = results.filter(result => result.status !== 'UPCOMING');
    const fullyCoveredCount = eligible.filter(result => result.dataCoverage === 'COMPLETE').length;
    const coverageStatus = fullyCoveredCount === eligible.length && eligible.length > 0 ? 'COMPLETE'
        : scores.length > 0 ? 'PARTIAL' : 'MISSING';
    return {
        plannedCount: results.length,
        completedCount: results.filter(result => result.completed).length,
        onTargetCount: countStatus('ON_TARGET'),
        substitutedCount: countStatus('SUBSTITUTED'),
        missedCount: countStatus('MISSED'),
        unlinkedCount: countStatus('COMPLETED_UNLINKED'),
        averageScore: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
        coverageStatus,
        scoredCount: scores.length,
        fullyCoveredCount,
        results,
    };
}
