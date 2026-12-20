'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { format, isSameDay, parseISO, startOfDay, startOfWeek, endOfWeek } from 'date-fns';
import { toLocalCalendarDate } from '@/lib/plans/calendar-date';
import { hasReadinessScore } from '@/lib/readiness/score';
import { getCurrentUtcDayKey } from '@/lib/health/dates';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Pencil,
    Check,
    Activity,
    Zap,
    Flame,
    Dumbbell,
    Moon,
    Bike,
    Waves,
    Target,
    Rocket,
    Link2,
    AlertTriangle,
    ArrowRight,
    X,
} from 'lucide-react';
import type { Workout, ActivityListItem } from '@/lib/types';
import {
    readWorkoutCardStyle,
    readPrimaryLoadMetric,
    EVENT_DASHBOARD_LAYOUT_CHANGE,
    type WorkoutCardStyleMode,
    type PrimaryLoadMetricMode,
} from './TrainingStatusCard';
import { findSmartRescheduleDay } from '@/lib/plans/schedule-utils';
import dynamic from 'next/dynamic';
import { getDisplayActivityName } from '../ActivityList';

const ActivityDetailsModal = dynamic(() => import('../ActivityDetailsModal'), { ssr: false });

export type DashboardWorkout = Workout & {
    scheduledDateLocal?: string | null;
    customName?: string | null;
    plannedTss?: number | null;
    targetPowerWatts?: number | null;
    notes?: string | null;
    sport?: string | null;
    suggestedActivity?: any;
    linkedActivity?: any;
};

interface WorkoutScheduleCardProps {
    weeklyWorkouts: (Workout | DashboardWorkout)[];
    today: string;
    tsb?: number | null;
    workloadRatio?: number | null;
    onEditWorkout: (_workout: Workout) => void;
    onCompleteWorkout: (_workout: Workout) => void;
}

function formatWorkoutDuration(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
    const totalMins = Math.round(seconds / 60);
    if (totalMins >= 60) {
        const h = Math.floor(totalMins / 60);
        const m = totalMins % 60;
        return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    return `${totalMins}m`;
}

function formatWorkoutDistance(meters: number, sport?: string | null, type?: string | null): string {
    if (!Number.isFinite(meters) || meters <= 0) return '';
    const isSwim = (sport || '').toUpperCase().includes('SWIM') || (type || '').toUpperCase().includes('SWIM');
    if (isSwim) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(1)} km`;
}

const CYCLING_WORKOUT_TYPES = new Set(['RIDE', 'LONG_RIDE', 'RIDE_INTERVALS', 'BRICK']);

function getWorkoutIcon(workoutType: string, isCycling: boolean, className = 'w-4 h-4') {
    if (workoutType === 'EASY') return <Activity className={className} />;
    if (workoutType === 'LONG_RUN') return <Rocket className={className} />;
    if (workoutType === 'TEMPO') return <Zap className={className} />;
    if (workoutType === 'INTERVALS') return <Flame className={className} />;
    if (workoutType === 'FARTLEK') return <Zap className={className} />;
    if (workoutType === 'STRENGTH') return <Dumbbell className={className} />;
    if (workoutType === 'REST') return <Moon className={className} />;
    if (isCycling) return <Bike className={className} />;
    if (workoutType === 'SWIM' || workoutType === 'OPEN_WATER_SWIM') return <Waves className={className} />;
    return <Target className={className} />;
}

export default function WorkoutScheduleCard({
    weeklyWorkouts,
    today,
    tsb = null,
    workloadRatio = null,
    onEditWorkout,
    onCompleteWorkout,
}: WorkoutScheduleCardProps) {
    const router = useRouter();
    const queryClient = useQueryClient();

    const [workoutCardStyle, setWorkoutCardStyle] = useState<WorkoutCardStyleMode>('OPTION_C');
    const [primaryLoadMetric, setPrimaryLoadMetric] = useState<PrimaryLoadMetricMode>('TSS');
    const [dismissedAutoLinks, setDismissedAutoLinks] = useState<Set<string>>(new Set());
    const [dismissedAdaptations, setDismissedAdaptations] = useState<Set<string>>(new Set());
    const [selectedActivityForModal, setSelectedActivityForModal] = useState<ActivityListItem | null>(null);
    const [isMutatingId, setIsMutatingId] = useState<string | null>(null);
    const [mutationError, setMutationError] = useState<string | null>(null);

    // Sync layout & metric preferences
    useEffect(() => {
        const syncPrefs = () => {
            setWorkoutCardStyle(readWorkoutCardStyle());
            setPrimaryLoadMetric(readPrimaryLoadMetric());
        };
        syncPrefs();
        window.addEventListener(EVENT_DASHBOARD_LAYOUT_CHANGE, syncPrefs);
        window.addEventListener('runflow-dashboard-layout-change', syncPrefs);
        window.addEventListener('storage', syncPrefs);
        return () => {
            window.removeEventListener(EVENT_DASHBOARD_LAYOUT_CHANGE, syncPrefs);
            window.removeEventListener('runflow-dashboard-layout-change', syncPrefs);
            window.removeEventListener('storage', syncPrefs);
        };
    }, []);

    // Fetch daily readiness score (share queryKey with ReadinessCard to deduplicate request)
    const todayStr = getCurrentUtcDayKey();
    const { data: readinessData } = useQuery({
        queryKey: ['readiness-daily', todayStr],
        queryFn: async () => {
            const res = await fetch(`/api/health/readiness/daily?date=${todayStr}`);
            if (!res.ok) return null;
            return res.json();
        },
        staleTime: 60000,
    });

    const readinessScore: number | null = hasReadinessScore(readinessData) ? readinessData.compositeScore : null;

    // Defensive 7-day filter: strictly the current Monday–Sunday week
    const currentWeekWorkouts = useMemo(() => {
        if (!weeklyWorkouts || weeklyWorkouts.length === 0) return [];
        const now = new Date();
        const start = startOfWeek(now, { weekStartsOn: 1 });
        const end = endOfWeek(now, { weekStartsOn: 1 });
        return weeklyWorkouts.filter((w) => {
            const d = toLocalCalendarDate(w.scheduledDate, (w as DashboardWorkout).scheduledDateLocal);
            return d >= start && d <= end;
        });
    }, [weeklyWorkouts]);

    const activePendingWorkouts = useMemo(() => {
        return currentWeekWorkouts.filter((w) => !w.isCompleted && w.workoutType !== 'REST');
    }, [currentWeekWorkouts]);

    const completedOrRestWorkouts = useMemo(() => {
        return currentWeekWorkouts.filter((w) => w.isCompleted || w.workoutType === 'REST');
    }, [currentWeekWorkouts]);

    const completedNonRest = completedOrRestWorkouts.filter((w) => w.isCompleted && w.workoutType !== 'REST').length;
    const totalNonRest = completedNonRest + activePendingWorkouts.length;

    const todayWorkout = useMemo(
        () =>
            activePendingWorkouts.find((w) =>
                isSameDay(
                    toLocalCalendarDate(w.scheduledDate, (w as DashboardWorkout).scheduledDateLocal),
                    new Date(),
                ),
            ) ?? null,
        [activePendingWorkouts],
    );

    const todayCompletedWorkout = useMemo(
        () =>
            completedOrRestWorkouts.find(
                (w) =>
                    w.isCompleted &&
                    w.workoutType !== 'REST' &&
                    isSameDay(
                        toLocalCalendarDate(w.scheduledDate, (w as DashboardWorkout).scheduledDateLocal),
                        new Date(),
                    ),
            ) ?? null,
        [completedOrRestWorkouts],
    );

    const nextUpcomingWorkout = useMemo(() => {
        const todayStart = startOfDay(new Date());
        return (
            activePendingWorkouts.find(
                (w) =>
                    toLocalCalendarDate(w.scheduledDate, (w as DashboardWorkout).scheduledDateLocal) >= todayStart,
            ) ?? null
        );
    }, [activePendingWorkouts]);

    const isLoadOverload =
        (tsb !== null && tsb !== undefined && tsb <= -30) ||
        (workloadRatio !== null && workloadRatio !== undefined && workloadRatio > 1.5);

    const overloadReason = useMemo(() => {
        const overloadParts: string[] = [];
        if (tsb !== null && tsb !== undefined && tsb <= -30) {
            overloadParts.push(`TSB ${Math.round(tsb)}`);
        }
        if (workloadRatio !== null && workloadRatio !== undefined && workloadRatio > 1.5) {
            overloadParts.push(`ACWR ${workloadRatio.toFixed(2)}`);
        }
        return overloadParts.length > 0 ? `High fatigue load (${overloadParts.join(' · ')})` : 'High fatigue load';
    }, [tsb, workloadRatio]);

    const firstUncompletedIndex = currentWeekWorkouts.findIndex((w: Workout) => !w.isCompleted);

    const invalidateWorkoutQueries = () => {
        queryClient.invalidateQueries({ queryKey: ['dashboard-data'] });
        queryClient.invalidateQueries({ queryKey: ['plan'] });
        queryClient.invalidateQueries({ queryKey: ['plans'] });
        queryClient.invalidateQueries({ queryKey: ['plan-advanced'] });
        queryClient.invalidateQueries({ queryKey: ['calendar'] });
        queryClient.invalidateQueries({ queryKey: ['activities'] });
    };

    // Auto-link action
    const handleAcceptAutoLink = async (workout: Workout, suggestedActivity: any) => {
        setIsMutatingId(workout.id);
        setMutationError(null);
        try {
            const res = await fetch(`/api/mobile/v1/workouts/${workout.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    isCompleted: true,
                    linkedActivityId: suggestedActivity.id,
                }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                setMutationError(body?.error || body?.message || 'Failed to link workout.');
                return;
            }
            invalidateWorkoutQueries();
            setDismissedAutoLinks((prev) => new Set(prev).add(workout.id));
        } catch {
            setMutationError('Network error while linking workout.');
        } finally {
            setIsMutatingId(null);
        }
    };

    const handleDismissAutoLink = (workoutId: string) => {
        setDismissedAutoLinks((prev) => new Set(prev).add(workoutId));
    };

    // Readiness adaptation actions
    const handleReduceWorkout = async (w: Workout) => {
        const dw = w as DashboardWorkout;
        setIsMutatingId(w.id);
        try {
            const patch: Record<string, any> = {};
            if (w.targetDistance) patch.targetDistance = Math.round(w.targetDistance * 0.75);
            if (w.targetDuration) patch.targetDuration = Math.round(w.targetDuration * 0.75);
            if (dw.plannedTss) patch.plannedTss = Math.round(dw.plannedTss * 0.75);
            const adaptReason =
                readinessScore !== null && readinessScore < 65
                    ? `readiness ${readinessScore}`
                    : overloadReason;
            patch.notes = (dw.notes ? `${dw.notes} ` : '') + `(Adapted: reduced -25% for ${adaptReason})`;
            const res = await fetch(`/api/mobile/v1/workouts/${w.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                setMutationError(body?.error || body?.message || 'Failed to reduce workout.');
                return;
            }
            invalidateWorkoutQueries();
            setDismissedAdaptations((prev) => new Set(prev).add(w.id));
        } catch {
            setMutationError('Network error while updating workout.');
        } finally {
            setIsMutatingId(null);
        }
    };

    const handleRescheduleWorkout = async (w: Workout, targetDateKey: string) => {
        setIsMutatingId(w.id);
        try {
            const res = await fetch(`/api/mobile/v1/workouts/${w.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scheduledDate: targetDateKey }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                setMutationError(body?.error || body?.message || 'Failed to reschedule workout.');
                return;
            }
            invalidateWorkoutQueries();
            setDismissedAdaptations((prev) => new Set(prev).add(w.id));
        } catch {
            setMutationError('Network error while rescheduling workout.');
        } finally {
            setIsMutatingId(null);
        }
    };

    const handleDismissAdaptation = (workoutId: string) => {
        setDismissedAdaptations((prev) => new Set(prev).add(workoutId));
    };

    const openActivityModal = (workout: Workout) => {
        const linked = (workout as any).linkedActivity;
        if (linked) {
            setSelectedActivityForModal(linked as ActivityListItem);
        } else if (workout.linkedActivityId) {
            fetch(`/api/activities/${workout.linkedActivityId}`)
                .then((res) => (res.ok ? res.json() : null))
                .then((data) => {
                    if (data?.activity) {
                        setSelectedActivityForModal(data.activity);
                    } else {
                        onEditWorkout(workout);
                    }
                })
                .catch(() => onEditWorkout(workout));
        } else {
            onEditWorkout(workout);
        }
    };

    return (
        <>
            <div className="glass-card p-6 h-full flex flex-col">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 mb-4 shrink-0">
                    <h2 className="text-lg font-semibold text-foreground">This week&apos;s workouts</h2>
                    <span aria-live="polite" className="text-xs font-mono text-foreground-muted">
                        {completedNonRest}/{totalNonRest} workouts completed
                    </span>
                </div>

                {/* Today's Session Hero Slot */}
                <div className="mb-3 rounded-md border border-line bg-surface/60 px-3 py-2 flex items-center justify-between gap-2 text-xs shrink-0">
                    {todayWorkout ? (
                        (() => {
                            const dw = todayWorkout as DashboardWorkout;
                            const todayTitle =
                                dw.customName ||
                                todayWorkout.description ||
                                todayWorkout.workoutType?.replace(/_/g, ' ');
                            const metaParts = [
                                todayWorkout.targetDuration
                                    ? formatWorkoutDuration(todayWorkout.targetDuration)
                                    : todayWorkout.targetDistance
                                    ? formatWorkoutDistance(todayWorkout.targetDistance, dw.sport, todayWorkout.workoutType)
                                    : null,
                                dw.plannedTss ? `${dw.plannedTss} TSS` : null,
                                dw.targetPowerWatts ? `${dw.targetPowerWatts}W` : null,
                            ].filter(Boolean);
                            return (
                                <>
                                    <div className="min-w-0">
                                        <p className="font-semibold text-foreground truncate">
                                            Today · {todayTitle}
                                        </p>
                                        {metaParts.length > 0 && (
                                            <p className="text-[11px] text-foreground-muted font-mono">
                                                {metaParts.join(' · ')}
                                            </p>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => onCompleteWorkout(todayWorkout)}
                                        className="shrink-0 px-2.5 py-1 text-xs font-semibold rounded-md bg-positive/15 text-foreground border border-positive/30 hover:bg-positive/25 flex items-center gap-1 transition-colors"
                                    >
                                        <Check className="w-3.5 h-3.5" />
                                        Complete
                                    </button>
                                </>
                            );
                        })()
                    ) : todayCompletedWorkout ? (
                        (() => {
                            const dw = todayCompletedWorkout as DashboardWorkout;
                            const doneTitle =
                                dw.customName ||
                                todayCompletedWorkout.description ||
                                todayCompletedWorkout.workoutType?.replace(/_/g, ' ');
                            return (
                                <p className="text-foreground truncate flex items-center gap-1.5">
                                    <Check className="w-3.5 h-3.5 text-positive shrink-0" />
                                    <span className="font-semibold">Today · {doneTitle}</span>
                                    <span className="text-positive text-[11px] font-medium">Completed</span>
                                </p>
                            );
                        })()
                    ) : nextUpcomingWorkout ? (
                        (() => {
                            const nextW = nextUpcomingWorkout;
                            const nextDw = nextW as DashboardWorkout;
                            const nextTitle =
                                nextDw.customName ||
                                nextW.description ||
                                nextW.workoutType?.replace(/_/g, ' ');
                            const nextDateLabel = format(
                                toLocalCalendarDate(nextW.scheduledDate, nextDw.scheduledDateLocal),
                                'EEE d',
                            );
                            return (
                                <p className="text-foreground-muted break-words">
                                    Rest day · Next up:{' '}
                                    <span className="text-foreground font-medium">{nextTitle}</span>{' '}
                                    <span className="font-mono whitespace-nowrap">({nextDateLabel})</span>
                                </p>
                            );
                        })()
                    ) : (
                        <p className="text-foreground-muted">
                            Rest day · No upcoming workouts scheduled
                        </p>
                    )}
                </div>

                {mutationError && (
                    <div role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-md border border-negative/30 bg-negative/10 px-3 py-2 text-xs text-negative">
                        <span>{mutationError}</span>
                        <button type="button" onClick={() => setMutationError(null)} className="font-semibold hover:underline" aria-label="Dismiss error">
                            Dismiss
                        </button>
                    </div>
                )}

                <div className="space-y-2 flex-1 min-h-0 max-h-[480px] overflow-y-auto pr-1">
                    {currentWeekWorkouts.length === 0 && (
                        <div className="text-xs text-foreground-muted text-center py-6">
                            No workouts scheduled for this week.
                        </div>
                    )}

                    {/* Pending Active Workouts (2-Line Card Row) */}
                    {activePendingWorkouts.map((workout) => {
                        const dw = workout as DashboardWorkout;
                        const workoutDate = toLocalCalendarDate(workout.scheduledDate, dw.scheduledDateLocal);
                        const isWorkoutToday = workoutDate.toDateString() === today;
                        const originalIndex = currentWeekWorkouts.findIndex((w) => w.id === workout.id);
                        const isNextWorkout = originalIndex === firstUncompletedIndex;
                        const isTodayPending = isWorkoutToday;
                        const isNextPending = !isTodayPending && isNextWorkout;
                        const isCyclingWorkout = CYCLING_WORKOUT_TYPES.has(workout.workoutType) || dw.sport === 'BIKE';

                        const customName = dw.customName;
                        const title = customName || workout.description || workout.workoutType?.replace(/_/g, ' ');

                        const durationStr = workout.targetDuration
                            ? formatWorkoutDuration(workout.targetDuration)
                            : workout.targetDistance
                            ? formatWorkoutDistance(workout.targetDistance, dw.sport, workout.workoutType)
                            : '';

                        const tssStr = dw.plannedTss ? `${dw.plannedTss} TSS` : '';
                        const powerStr = dw.targetPowerWatts ? `${dw.targetPowerWatts}W` : '';
                        const dateLabel = format(workoutDate, 'EEE d');

                        const suggestedActivity = (workout as any).suggestedActivity;
                        const showAutoLink = suggestedActivity && !dismissedAutoLinks.has(workout.id);

                        const showReadinessAdapt =
                            (isTodayPending || isNextPending) &&
                            !dismissedAdaptations.has(workout.id) &&
                            ((readinessScore !== null && readinessScore < 65) || isLoadOverload) &&
                            workout.workoutType !== 'REST';

                        const recommendedRescheduleDay = showReadinessAdapt
                            ? findSmartRescheduleDay(workout as any, currentWeekWorkouts as any, new Date())
                            : null;

                        return (
                            <div
                                key={workout.id}
                                className={`py-2.5 px-3 rounded-lg border transition-all text-xs ${
                                    isTodayPending
                                        ? 'bg-accent-orange/10 border-accent-orange/50 shadow-sm'
                                        : isNextPending
                                        ? 'bg-accent-orange/5 border-accent-orange/30'
                                        : 'bg-surface/50 border-glass-border hover:bg-surface-hover'
                                }`}
                            >
                                {/* Line 1 (Top Row): Date + Today pill + Sport icon + Title + Done button */}
                                <div className="flex items-center flex-wrap gap-2 min-w-0">
                                    <span className="text-xs font-medium text-foreground-muted w-14 shrink-0 font-mono">
                                        {dateLabel}
                                    </span>
                                    {isWorkoutToday && (
                                        <span className="text-[11px] bg-accent-orange/20 text-foreground px-1.5 py-0.5 rounded font-semibold shrink-0">
                                            Today
                                        </span>
                                    )}
                                    <div
                                        className={`w-5 h-5 rounded flex items-center justify-center shrink-0 ${
                                            isTodayPending || isNextPending
                                                ? 'bg-accent-orange/20 text-accent-orange'
                                                : 'bg-background-tertiary text-foreground-muted'
                                        }`}
                                    >
                                        {getWorkoutIcon(workout.workoutType, isCyclingWorkout, 'w-3.5 h-3.5')}
                                    </div>
                                    <span
                                        className="text-sm font-semibold flex-1 min-w-0 break-words leading-snug text-foreground"
                                        title={title}
                                    >
                                        {title}
                                    </span>
                                </div>

                                {/* Line 2 (Bottom Metadata & Secondary Actions Row, indented pl-14) */}
                                <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5 sm:pl-14">
                                    <div className="flex items-center gap-2 text-xs text-foreground-muted font-mono flex-wrap">
                                        {durationStr && <span>{durationStr}</span>}
                                        {tssStr && (
                                            <span className="text-positive">
                                                {durationStr ? '· ' : ''}{tssStr}
                                            </span>
                                        )}
                                        {powerStr && (
                                            <span className="text-accent-orange">
                                                · {powerStr}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => onCompleteWorkout(workout)}
                                            className="shrink-0 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-positive/15 text-foreground border border-positive/30 hover:bg-positive/25 flex items-center gap-1 transition-colors"
                                            title="Open completion and activity linking"
                                        >
                                            <Check className="w-3.5 h-3.5" />
                                            Complete
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onEditWorkout(workout)}
                                            className="p-2 text-foreground-muted hover:text-foreground hover:bg-surface-hover rounded transition-colors"
                                            title="Edit workout"
                                            aria-label={`Edit ${title}`}
                                        >
                                            <Pencil className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>

                                {/* Auto-Link Suggestion Banner (Decision U2) */}
                                {showAutoLink && (
                                    <div className="mt-2 p-2 rounded bg-positive/10 border border-positive/30 flex items-center justify-between gap-2 text-[11px]">
                                        <span className="text-positive truncate flex items-center gap-1.5">
                                            <Link2 className="w-3.5 h-3.5 shrink-0" />
                                            Link &ldquo;{suggestedActivity.name}&rdquo; to this workout?
                                        </span>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            <button
                                                type="button"
                                                disabled={isMutatingId === workout.id}
                                                onClick={() => handleAcceptAutoLink(workout, suggestedActivity)}
                                                className="px-2 py-0.5 rounded bg-positive text-background font-semibold hover:bg-positive/90 transition-colors"
                                            >
                                                Accept
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleDismissAutoLink(workout.id)}
                                                className="p-0.5 text-foreground-muted hover:text-foreground transition-colors"
                                                title="Dismiss"
                                                aria-label="Dismiss activity suggestion"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {/* Readiness < 65 Adaptation Banner (Decision U3 / D2) */}
                                {showReadinessAdapt && (
                                    <div className="mt-2 p-2 rounded bg-accent-orange/10 border border-accent-orange/30 space-y-1.5 text-[11px]">
                                        <div className="flex items-center justify-between text-foreground font-medium">
                                            <span className="flex items-center gap-1.5">
                                                <AlertTriangle className="w-3.5 h-3.5 text-accent-orange shrink-0" />
                                                {readinessScore !== null && readinessScore < 65
                                                    ? `Readiness ${readinessScore}`
                                                    : overloadReason}{' '}
                                                — Adapt {isTodayPending ? "Today's" : 'Next'} Workout:
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => handleDismissAdaptation(workout.id)}
                                                className="p-0.5 text-foreground-secondary hover:text-foreground"
                                                title="Keep Original"
                                                aria-label="Dismiss adaptation suggestion"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                            <button
                                                type="button"
                                                disabled={isMutatingId === workout.id}
                                                onClick={() => handleReduceWorkout(workout)}
                                                className="px-2 py-0.5 rounded bg-accent-orange text-white font-semibold hover:bg-accent-orange/90 transition-colors"
                                            >
                                                Reduce (-25%)
                                            </button>
                                            {recommendedRescheduleDay && (
                                                <button
                                                    type="button"
                                                    disabled={isMutatingId === workout.id}
                                                    onClick={() =>
                                                        handleRescheduleWorkout(workout, recommendedRescheduleDay)
                                                    }
                                                    className="px-2 py-0.5 rounded border border-accent-orange/50 text-foreground hover:bg-accent-orange/15 transition-colors flex items-center gap-1"
                                                >
                                                    Move to{' '}
                                                    {format(parseISO(recommendedRescheduleDay), 'EEE d')}
                                                    <ArrowRight className="w-3 h-3" />
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => handleDismissAdaptation(workout.id)}
                                                className="px-2 py-0.5 rounded text-foreground-secondary hover:text-foreground text-[11px]"
                                            >
                                                Keep Original
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {/* Render Completed / Rest Workouts in Sleek Compact Rows */}
                    {completedOrRestWorkouts.map((workout) => {
                        const dw = workout as DashboardWorkout;
                        const workoutDate = toLocalCalendarDate(workout.scheduledDate, dw.scheduledDateLocal);
                        const isCyclingWorkout = CYCLING_WORKOUT_TYPES.has(workout.workoutType) || dw.sport === 'BIKE';
                        const isRest = workout.workoutType === 'REST';
                        const customName = dw.customName;
                        const title = customName || workout.description || workout.workoutType?.replace(/_/g, ' ');

                        const durationStr = workout.targetDuration
                            ? formatWorkoutDuration(workout.targetDuration)
                            : workout.targetDistance
                            ? formatWorkoutDistance(workout.targetDistance, dw.sport, workout.workoutType)
                            : '';

                        const tssStr = dw.plannedTss ? `${dw.plannedTss} TSS` : '';
                        const dateLabel = format(workoutDate, 'EEE d');
                        const linkedActivity = (workout as any).linkedActivity;
                        const linkedName = linkedActivity
                            ? getDisplayActivityName(linkedActivity)
                            : workout.linkedActivityId
                            ? 'Linked Activity'
                            : null;
                        const linkedKm = linkedActivity?.distance
                            ? formatWorkoutDistance(linkedActivity.distance, dw.sport, linkedActivity.type || workout.workoutType)
                            : null;

                        return (
                            <div
                                key={workout.id}
                                className="group py-2 px-3 rounded-md border border-line/60 bg-surface/30 hover:bg-surface-hover text-xs flex flex-wrap items-start justify-between gap-2 transition-colors"
                            >
                                <div className="flex flex-wrap items-center gap-2 min-w-0 flex-[1_1_14rem]">
                                    <span className="font-mono text-[11px] text-foreground-muted w-14 shrink-0">
                                        {dateLabel}
                                    </span>
                                    <div
                                        className={`w-5 h-5 rounded flex items-center justify-center shrink-0 ${
                                            workout.isCompleted
                                                ? 'bg-positive/10 text-positive'
                                                : 'bg-background-tertiary text-foreground-muted'
                                        }`}
                                    >
                                        {getWorkoutIcon(workout.workoutType, isCyclingWorkout, 'w-3 h-3')}
                                    </div>
                                    <span
                                        className={`font-medium break-words min-w-0 ${
                                            workout.isCompleted ? 'text-foreground' : 'text-foreground-muted'
                                        }`}
                                        title={title}
                                    >
                                        {title}
                                    </span>
                                    {durationStr && !isRest && (
                                        <span className="text-foreground-muted text-[11px] font-mono shrink-0">
                                            · {durationStr}
                                        </span>
                                    )}
                                    {tssStr && !isRest && (
                                        <span className="text-positive/80 text-[11px] font-mono shrink-0 hidden sm:inline">
                                            · {tssStr}
                                        </span>
                                    )}

                                    {/* Linked Activity Subtle Pill */}
                                    {linkedName && (
                                        <button
                                            type="button"
                                            onClick={() => openActivityModal(workout)}
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] bg-positive/10 text-positive hover:bg-positive/20 border border-positive/20 shrink-0 transition-colors"
                                            title="View linked activity details"
                                        >
                                            <Link2 className="w-2.5 h-2.5" />
                                            <span className="truncate max-w-[120px] sm:max-w-[160px]">
                                                {linkedName}
                                            </span>
                                            {linkedKm && <span>· {linkedKm}</span>}
                                        </button>
                                    )}
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => onEditWorkout(workout)}
                                        className="p-1 text-foreground-muted hover:text-foreground hover:bg-background-tertiary rounded transition-opacity"
                                        title={workout.isCompleted ? 'Edit completion or linked activity' : 'Edit workout'}
                                        aria-label={`Edit ${title}`}
                                    >
                                        {workout.isCompleted ? <Link2 className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                                    </button>
                                    {workout.isCompleted ? (
                                        <span className="text-positive text-[11px] font-medium flex items-center gap-1 px-1.5 py-0.5 rounded bg-positive/10 border border-positive/20">
                                            <Check className="w-3 h-3" /> {workout.linkedActivityId ? 'Completed · linked' : 'Completed · manual'}
                                        </span>
                                    ) : (
                                        <span className="text-foreground-muted text-[11px] font-medium px-1 py-0.5">
                                            Rest
                                        </span>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Modal for viewing linked activity details */}
            {selectedActivityForModal && (
                <ActivityDetailsModal
                    isOpen={Boolean(selectedActivityForModal)}
                    onClose={() => setSelectedActivityForModal(null)}
                    activity={selectedActivityForModal}
                />
            )}
        </>
    );
}
