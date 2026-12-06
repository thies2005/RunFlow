import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

interface ScheduleWorkout {
    id: string;
    scheduledDate: string | Date;
    scheduledDateLocal?: string | null;
    revision?: number;
    isCompleted: boolean;
}

interface SchedulePlan {
    id: string;
    planRevision?: number;
    revisionedMoveAvailable?: boolean;
    workouts: ScheduleWorkout[];
}

type RevisionBase = {
    planRevision: number;
    workoutRevision: number;
    day: string;
    isCompleted: boolean;
};

type MoveTarget = { goalId: string; workoutId: string; name: string };
type UndoReceipt = {
    snapshotId: string;
    committedWorkoutRevision: number;
    committedDay: string;
};

type Intent = MoveTarget & { day: string; undo?: UndoReceipt };
type Attempt = { intent: Intent; base: RevisionBase; key: string };
type Feedback =
    | { kind: 'undo'; intent: Intent & { undo: UndoReceipt }; message?: string }
    | { kind: 'conflict'; intent: Intent; current: RevisionBase }
    | { kind: 'retry'; attempt: Attempt; retryAt?: number }
    | { kind: 'notice'; goalId: string; message: string };

export function calendarPlanQuery<Response = { plan: SchedulePlan }>(goalId: string | undefined) {
    return {
        queryKey: ['plan-advanced', goalId] as const,
        queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Response> => {
            const response = await fetch(`/api/plan-advanced/${goalId}`, { cache: 'no-store', signal });
            if (!response.ok) throw new Error('Failed to load plan');
            return response.json();
        },
    };
}

function isDay(value: unknown): value is string {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isRevision(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function calendarMoveBase(plan: SchedulePlan | undefined, workoutId: string): RevisionBase | null {
    if (!plan?.revisionedMoveAvailable || !isRevision(plan.planRevision)) return null;
    const workout = plan.workouts.find((item) => item.id === workoutId);
    if (!isDay(workout?.scheduledDateLocal) || !isRevision(workout.revision)) return null;
    return {
        planRevision: plan.planRevision,
        workoutRevision: workout.revision,
        day: workout.scheduledDateLocal,
        isCompleted: workout.isCompleted,
    };
}

function matchesUndo(base: RevisionBase, receipt: UndoReceipt) {
    return base.workoutRevision === receipt.committedWorkoutRevision && base.day === receipt.committedDay;
}

export interface CalendarMoveFeedback {
    message: string;
    review?: { requestedDay: string; serverDay: string; isCompleted: boolean };
    action?: { label: string; run: () => void };
    dismiss: () => void;
}

export function useRevisionedCalendarMove(plan: SchedulePlan | undefined, goalId: string | undefined) {
    const queryClient = useQueryClient();
    const [feedback, setFeedback] = useState<Feedback | null>(null);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);

    function invalidate(goalId: string) {
        void queryClient.invalidateQueries({ queryKey: calendarPlanQuery(goalId).queryKey });
        void queryClient.invalidateQueries({ queryKey: ['plan'] });
        void queryClient.invalidateQueries({ queryKey: ['goals'] });
    }

    async function run(attempt: Attempt) {
        const { intent, base, key } = attempt;
        const { goalId, workoutId, undo } = intent;
        const { queryKey } = calendarPlanQuery(goalId);
        try {
            const response = await fetch(`/api/plan-advanced/${goalId}/workouts/${workoutId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
                body: JSON.stringify({
                    ...(undo ? { undoSnapshotId: undo.snapshotId } : { scheduledDate: intent.day }),
                    expectedPlanRevision: base.planRevision,
                    expectedWorkoutRevision: base.workoutRevision,
                }),
            });

            if (response.status === 409) {
                const conflict = await response.json().catch(() => null);
                if (conflict?.error === 'REVISION_CONFLICT'
                    && isRevision(conflict.current?.planRevision)
                    && isRevision(conflict.current?.workoutRevision)
                    && isDay(conflict.canonical?.scheduledDate)
                    && typeof conflict.canonical.isCompleted === 'boolean') {
                    setFeedback({
                        kind: 'conflict',
                        intent,
                        current: {
                            ...conflict.current,
                            day: conflict.canonical.scheduledDate,
                            isCompleted: conflict.canonical.isCompleted,
                        },
                    });
                } else {
                    setFeedback({ kind: 'notice', goalId, message: 'The workout changed. Review the refreshed Calendar before trying again.' });
                }
                invalidate(goalId);
                return;
            }

            if (response.status === 429) {
                const retryAfter = response.headers.get('Retry-After');
                const now = Date.now();
                const retryAt = retryAfter
                    ? (/^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter))
                    : Number(response.headers.get('X-RateLimit-Reset')) * 1000;
                setFeedback({ kind: 'retry', attempt, retryAt: retryAt > now ? retryAt : now });
                return;
            }

            // A server error can arrive after the write committed.
            if (response.status >= 500) throw new Error('Workout edit unconfirmed');
            if (!response.ok) {
                const message = response.status === 428
                    ? 'Revisioned Move and Undo are unavailable for this plan.'
                    : undo ? 'The workout move could not be undone.' : 'The workout could not be moved.';
                setFeedback({ kind: 'notice', goalId, message });
                invalidate(goalId);
                return;
            }

            const { workout } = await response.json();
            if (workout?.id !== workoutId || !isRevision(workout.revision)
                || !isRevision(workout.planRevision) || !isDay(workout.scheduledDateLocal)
                || typeof workout.snapshotId !== 'string') throw new Error('Workout edit unconfirmed');

            // A concurrent refresh or an idempotent replay may already have a newer workout.
            queryClient.setQueryData<{ plan: SchedulePlan }>(queryKey, (cached) => {
                if (cached?.plan.planRevision !== base.planRevision) return cached;
                return {
                    ...cached,
                    plan: {
                        ...cached.plan,
                        planRevision: workout.planRevision,
                        workouts: cached.plan.workouts.map((item) => item.id === workoutId
                            ? {
                                ...item,
                                scheduledDate: workout.scheduledDate,
                                scheduledDateLocal: workout.scheduledDateLocal,
                                revision: workout.revision,
                            }
                            : item),
                    },
                };
            });
            setFeedback(undo
                ? { kind: 'notice', goalId, message: `${intent.name} restored to ${workout.scheduledDateLocal}.` }
                : {
                    kind: 'undo',
                    intent: {
                        ...intent,
                        day: base.day,
                        undo: {
                            snapshotId: workout.snapshotId,
                            committedWorkoutRevision: workout.revision,
                            committedDay: workout.scheduledDateLocal,
                        },
                    },
                });
            invalidate(goalId);
        } catch {
            setFeedback({ kind: 'retry', attempt });
        }
    }

    async function exclusively(operation: () => Promise<void>) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        try {
            await operation();
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    function submit(intent: Intent, base: RevisionBase) {
        return exclusively(() => run({ intent, base, key: crypto.randomUUID() }));
    }

    function undoMove(intent: Intent & { undo: UndoReceipt }) {
        return exclusively(async () => {
            let latest: { plan: SchedulePlan };
            try {
                const query = calendarPlanQuery(intent.goalId);
                await queryClient.cancelQueries({ queryKey: query.queryKey, exact: true });
                latest = await queryClient.fetchQuery({ ...query, staleTime: 0, retry: false });
            } catch {
                setFeedback({ kind: 'undo', intent, message: 'Could not refresh the workout. Try Undo again.' });
                return;
            }
            const base = calendarMoveBase(latest.plan, intent.workoutId);
            if (!base) {
                setFeedback({ kind: 'notice', goalId: intent.goalId, message: 'Undo is unavailable for this workout.' });
            } else if (!matchesUndo(base, intent.undo)) {
                setFeedback({ kind: 'conflict', intent, current: base });
            } else {
                await run({ intent, base, key: crypto.randomUUID() });
            }
        });
    }

    let display: CalendarMoveFeedback | undefined;
    const dismiss = () => setFeedback(null);
    const feedbackGoal = feedback?.kind === 'retry' ? feedback.attempt.intent.goalId
        : feedback?.kind === 'notice' ? feedback.goalId : feedback?.intent.goalId;
    if (feedback && feedbackGoal === goalId) {
        if (feedback.kind === 'undo') {
            const { intent, message } = feedback;
            display = {
                message: message ?? `${intent.name} moved to ${intent.undo.committedDay}.`,
                action: { label: 'Undo move', run: () => void undoMove(intent) },
                dismiss,
            };
        } else if (feedback.kind === 'retry') {
            const { attempt, retryAt } = feedback;
            const requestedEdit = attempt.intent.undo ? 'Undo' : `the move to ${attempt.intent.day}`;
            display = {
                message: retryAt === undefined
                    ? `Could not confirm ${requestedEdit}. Retry to check whether it was saved.`
                    : `Too many requests. Retry after ${new Date(retryAt).toLocaleTimeString()}.`,
                action: {
                    label: 'Retry request',
                    run: () => {
                        if (retryAt === undefined || Date.now() >= retryAt) void exclusively(() => run(attempt));
                    },
                },
                dismiss,
            };
        } else if (feedback.kind === 'conflict') {
            const { intent, current } = feedback;
            const latest = calendarMoveBase(plan, intent.workoutId);
            const refreshCaughtUp = (plan?.planRevision ?? -1) >= current.planRevision;
            const reviewed = refreshCaughtUp ? latest : current;
            const canRetry = plan?.revisionedMoveAvailable && reviewed
                && (intent.undo ? matchesUndo(reviewed, intent.undo) : reviewed.day !== intent.day);
            const shown = reviewed ?? current;
            display = {
                message: intent.undo
                    ? (canRetry ? 'The plan changed. Review the current workout before trying Undo again.' : 'The workout changed after the move. Undo is unavailable.')
                    : `${intent.name} changed on the server. Review the dates before trying again.`,
                review: { requestedDay: intent.day, serverDay: shown.day, isCompleted: shown.isCompleted },
                action: canRetry && reviewed
                    ? {
                        label: intent.undo ? 'Apply reviewed Undo' : 'Apply reviewed move',
                        run: () => void submit(intent, reviewed),
                    }
                    : undefined,
                dismiss,
            };
        } else {
            display = { message: feedback.message, dismiss };
        }
    }

    return {
        busy,
        needsResolution: display !== undefined && (feedback?.kind === 'conflict' || feedback?.kind === 'retry'),
        feedback: display,
        showNotice: (goalId: string, message: string) => setFeedback({ kind: 'notice', goalId, message }),
        move: (target: MoveTarget, day: string, base: RevisionBase) => submit({ ...target, day }, base),
    };
}
