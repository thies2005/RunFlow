'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { X, CheckCircle2, Circle, ArrowUpRight, Flame, Target as TargetIcon, Clock, MapPin, Download, UploadCloud, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { colorsFor } from './workoutColors';
import { parseStructuredWorkout, summarizeStructuredWorkout, type StructuredWorkoutV2, type StepNode, type StructuredStep } from '@/lib/plans/structured';
import { generateMyWhooshZwoXml } from '@/lib/plans/zwoExporter';
import { fmtDuration, fmtKm, fmtPace } from './metrics';
import type { MockWorkout } from './mockData';
import { calendarDate } from '@/lib/plans/calendar-date';
import { calendarMoveButton } from './CalendarMoveNotice';
import { PlanChangeReviewBar } from './PlanChangeReviewBar';
import { evaluateWorkoutCompliance, type ComplianceActivity, type ComplianceStatus } from '@/lib/metrics/compliance';

const INTERVALS_PUSHED_STORAGE_KEY = 'runflow_intervals_pushed_ids';

function readPushedIntervalsIds(): Set<string> {
    if (typeof window === 'undefined') return new Set();
    try {
        const raw = window.localStorage.getItem(INTERVALS_PUSHED_STORAGE_KEY);
        if (!raw) return new Set();
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return new Set();
        return new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0));
    } catch {
        return new Set();
    }
}

function recordPushedIntervalsId(workoutId: string): void {
    if (typeof window === 'undefined' || !workoutId) return;
    try {
        const ids = readPushedIntervalsIds();
        ids.add(workoutId);
        // Keep bounded to the most recent 250 workout IDs
        const bounded = Array.from(ids).slice(-250);
        window.localStorage.setItem(INTERVALS_PUSHED_STORAGE_KEY, JSON.stringify(bounded));
    } catch {
        // Ignore storage errors (private mode / quota)
    }
}

const COMPLIANCE_STYLE: Record<ComplianceStatus, { label: string; className: string }> = {
    ON_TARGET: { label: 'On target', className: 'border-positive/30 bg-positive/10 text-positive' },
    UNDER: { label: 'Under target', className: 'border-workout-tempo/30 bg-workout-tempo/10 text-workout-tempo' },
    OVER: { label: 'Over target', className: 'border-accent-orange/30 bg-accent-orange/10 text-accent-orange' },
    SUBSTITUTED: { label: 'Substituted', className: 'border-accent-blue/30 bg-accent-blue/10 text-accent-blue' },
    MISSED: { label: 'Missed', className: 'border-negative/30 bg-negative/10 text-negative' },
    COMPLETED_UNLINKED: { label: 'Completed (unlinked)', className: 'border-line bg-background-tertiary text-foreground-muted' },
    INCOMPLETE_DATA: { label: 'Insufficient data', className: 'border-line bg-background-tertiary text-foreground-muted' },
    UPCOMING: { label: 'Upcoming', className: 'border-line bg-background-tertiary text-foreground-muted' },
};

export interface CalendarWorkoutDetailDrawerProps {
    workout: MockWorkout | null;
    linkedActivity?: ComplianceActivity | null;
    goalId?: string | null;
    calendarView?: 'week' | 'month';
    calendarCursor?: string;
    isOpen: boolean;
    onClose: () => void;
    fallbackFocus?: RefObject<HTMLElement | null>;
    onToggleComplete?: (_workoutId: string, _currentCompleted: boolean) => void;
    onMove?: (_workoutId: string, _day: string) => void;
    moveUnavailable?: boolean;
    moveDisabled?: boolean;
    moveNotice?: ReactNode;
    onPlanChanged?: (_goalId: string) => void;
}

export function CalendarWorkoutDetailDrawer({
    workout,
    linkedActivity,
    goalId,
    calendarView,
    calendarCursor,
    isOpen,
    onClose,
    fallbackFocus,
    onToggleComplete,
    onMove,
    moveUnavailable,
    moveDisabled = false,
    moveNotice,
    onPlanChanged,
}: CalendarWorkoutDetailDrawerProps) {
    const parsedV2: StructuredWorkoutV2 | null = useMemo(() => {
        if (!workout?.structuredSteps) return null;
        return parseStructuredWorkout(workout.structuredSteps, workout.type);
    }, [workout]);

    const dialogRef = useRef<HTMLDialogElement>(null);
    const showDrawer = isOpen && !!workout;
    useEffect(() => {
        if (!showDrawer) return;
        const dialog = dialogRef.current;
        if (!dialog) return;
        const trigger = document.activeElement;
        const fallback = fallbackFocus?.current;
        if (typeof dialog.showModal === 'function') {
            dialog.showModal();
        } else {
            dialog.setAttribute('open', '');
            dialog.querySelector('button')?.focus();
        }
        return () => {
            if (typeof dialog.close === 'function') dialog.close();
            else dialog.removeAttribute('open');
            if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body) {
                trigger.focus();
            } else {
                fallback?.focus();
            }
        };
    }, [showDrawer, fallbackFocus]);

    const reduceButton = useRef<HTMLButtonElement>(null);
    const restoreReduceFocus = useRef(false);
    const [reduction, setReduction] = useState<{ goalId: string; workoutId: string; targetDurationSeconds: number } | null>(null);
    const [pushingIntervals, setPushingIntervals] = useState(false);
    const [alreadyPushedIntervals, setAlreadyPushedIntervals] = useState(false);
    const [intervalsFeedback, setIntervalsFeedback] = useState<{
        tone: 'success' | 'info' | 'error';
        message: string;
    } | null>(null);

    useEffect(() => {
        setReduction(null);
        setPushingIntervals(false);
        setIntervalsFeedback(null);
        setAlreadyPushedIntervals(Boolean(workout?.id && readPushedIntervalsIds().has(workout.id)));
    }, [showDrawer, goalId, workout?.id]);

    useEffect(() => {
        if (!reduction && restoreReduceFocus.current) {
            reduceButton.current?.focus();
            restoreReduceFocus.current = false;
        }
    }, [reduction]);

    const [intervalCompliance, setIntervalCompliance] = useState<{
        adherencePct: number;
        grade: string;
        matchedCount: number;
        scoredCount: number;
        inTargetCount: number;
        totalPlannedWorkSteps: number;
    } | null>(null);
    const [fetchedLinkedActivity, setFetchedLinkedActivity] = useState<ComplianceActivity | null>(null);

    useEffect(() => {
        if (!showDrawer || !workout?.linkedActivityId) {
            setIntervalCompliance(null);
            setFetchedLinkedActivity(null);
            return;
        }
        let cancelled = false;
        fetch(`/api/activities/${workout.linkedActivityId}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (cancelled) return;
                if (data && typeof data === 'object' && typeof data.type === 'string') {
                    setFetchedLinkedActivity({
                        type: data.type,
                        movingTime: typeof data.movingTime === 'number' ? data.movingTime : 0,
                        distance: typeof data.distance === 'number' ? data.distance : 0,
                        runningTss: typeof data.runningTss === 'number' ? data.runningTss : null,
                        bikeTss: typeof data.bikeTss === 'number' ? data.bikeTss : null,
                    });
                } else {
                    setFetchedLinkedActivity(null);
                }
                const ic = data?.intervalCompliance;
                if (ic && typeof ic.adherencePct === 'number') {
                    const pct = ic.adherencePct;
                    const scored = typeof ic.scoredCount === 'number'
                        ? ic.scoredCount
                        : (typeof ic.matchedCount === 'number' ? ic.matchedCount : 0);
                    setIntervalCompliance({
                        adherencePct: pct,
                        grade: pct >= 85 ? 'EXCELLENT' : pct >= 70 ? 'GOOD' : 'FAIR',
                        matchedCount: typeof ic.matchedCount === 'number' ? ic.matchedCount : 0,
                        scoredCount: scored,
                        inTargetCount: typeof ic.inTargetCount === 'number' ? ic.inTargetCount : 0,
                        totalPlannedWorkSteps: typeof ic.totalPlannedWorkSteps === 'number' ? ic.totalPlannedWorkSteps : 0,
                    });
                } else {
                    setIntervalCompliance(null);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setIntervalCompliance(null);
                    setFetchedLinkedActivity(null);
                }
            });
        return () => { cancelled = true; };
    }, [showDrawer, workout?.linkedActivityId]);

    const [returnTo, setReturnTo] = useState('');
    useEffect(() => {
        if (!showDrawer) return;
        const { pathname, search } = window.location;
        const params = new URLSearchParams(search);
        if (calendarView) params.set('view', calendarView);
        if (calendarCursor) params.set('date', calendarCursor);
        setReturnTo(calendarView || calendarCursor ? `${pathname}?${params}` : pathname + search);
    }, [showDrawer, calendarView, calendarCursor]);

    if (!showDrawer || !workout) return null;

    const handlePushIntervals = async () => {
        if (pushingIntervals) return;
        const wasAlreadyPushed = alreadyPushedIntervals;
        setPushingIntervals(true);
        setIntervalsFeedback(null);
        try {
            const res = await fetch('/api/integrations/intervals/push', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ workoutId: workout.id }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || 'Could not push workout to Intervals.icu');
            }
            const isAlready = Boolean(data.alreadyPushed || wasAlreadyPushed);
            const pushedCount = typeof data.pushed === 'number' ? data.pushed : 1;
            const failedCount = typeof data.failed === 'number' ? data.failed : 0;
            if (failedCount > 0) {
                const msg = 'Could not push workout to Intervals.icu';
                setIntervalsFeedback({ tone: 'error', message: msg });
                toast.error(msg);
            } else {
                recordPushedIntervalsId(workout.id);
                setAlreadyPushedIntervals(true);
                if (pushedCount === 0) {
                const msg = 'Already pushed to Intervals.icu';
                setIntervalsFeedback({ tone: 'info', message: msg });
                toast.info(msg);
            } else if (isAlready) {
                const msg = 'Updated in Intervals.icu (already pushed)';
                setIntervalsFeedback({ tone: 'info', message: msg });
                toast.info(msg);
            } else {
                const msg = 'Workout pushed to Intervals.icu';
                setIntervalsFeedback({ tone: 'success', message: msg });
                toast.success(msg);
                }
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Could not push workout to Intervals.icu';
            setIntervalsFeedback({ tone: 'error', message: msg });
            toast.error(msg);
        } finally {
            setPushingIntervals(false);
        }
    };

    const review = reduction?.goalId === goalId && reduction?.workoutId === workout.id ? reduction : null;
    const targetDuration = workout.targetDuration ?? 0;
    const colors = colorsFor(workout.type);
    const effectiveLinkedActivity = linkedActivity ?? fetchedLinkedActivity ?? null;
    const localScheduledIso = workout.scheduledDate
        ? format(calendarDate(workout.scheduledDate), 'yyyy-MM-dd')
        : null;
    const compliance = evaluateWorkoutCompliance({
        scheduledDate: workout.scheduledDate,
        scheduledDateLocal: localScheduledIso,
        sport: workout.sport ?? null,
        workoutType: workout.type,
        isCompleted: workout.completed,
        linkedActivityId: effectiveLinkedActivity ? (workout.linkedActivityId ?? 'linked') : null,
        targetDuration: workout.targetDuration ?? null,
        targetDistance: workout.targetDistance ?? null,
        plannedTss: workout.plannedTss ?? null,
    }, effectiveLinkedActivity, { asOf: format(new Date(), 'yyyy-MM-dd') });
    const showCompliance = compliance.status !== 'UPCOMING' && compliance.status !== 'INCOMPLETE_DATA';
    const complianceBadge = COMPLIANCE_STYLE[compliance.status];
    const dateFormatted = workout.scheduledDate
        ? format(calendarDate(workout.scheduledDate), 'EEEE, MMMM d, yyyy')
        : '';

    const isBike = workout.type === 'RIDE' || workout.sport === 'BIKE';
    const isSwim = workout.type === 'SWIM' || workout.sport === 'SWIM';

    // Primary target display
    let primaryTargetLabel = 'Free / Easy';
    if (isBike) {
        if (workout.targetPowerMinWatts && workout.targetPowerMaxWatts) {
            primaryTargetLabel = `${workout.targetPowerMinWatts}–${workout.targetPowerMaxWatts} W`;
            if (workout.targetFtpPercent) {
                primaryTargetLabel += ` (${workout.targetFtpPercent}% FTP)`;
            }
        } else if (workout.targetPowerWatts) {
            primaryTargetLabel = `${workout.targetPowerWatts} W`;
        }
    } else if (isSwim) {
        if (workout.targetPaceMinSecondsPerKm) {
            primaryTargetLabel = fmtPace(workout.targetPaceMinSecondsPerKm, '100m');
        }
    } else {
        if (workout.targetPaceMinSecondsPerKm && workout.targetPaceMaxSecondsPerKm) {
            primaryTargetLabel = `${fmtPace(workout.targetPaceMinSecondsPerKm, '')}–${fmtPace(workout.targetPaceMaxSecondsPerKm, 'km')}`;
        } else if (workout.targetPaceMinSecondsPerKm) {
            primaryTargetLabel = fmtPace(workout.targetPaceMinSecondsPerKm, 'km');
        }
    }

    return (
        <dialog
            ref={dialogRef}
            className="fixed inset-y-0 right-0 left-auto z-50 m-0 h-full max-h-none w-full max-w-md bg-background-secondary border-l border-line animate-slide-left overflow-hidden"
            aria-modal="true"
            aria-label="Planned Workout Details"
            onCancel={(event) => {
                event.preventDefault();
                onClose();
            }}
        >
            <div className="h-full flex flex-col">
                {/* Header */}
                <div className="p-4 border-b border-line flex items-start justify-between bg-background-tertiary">
                    <div>
                        <div className="flex items-center gap-2 mb-1.5">
                            <span className={`px-2 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wider ${colors.bg} ${colors.text}`}>
                                {workout.type.replace(/_/g, ' ')}
                            </span>
                            <span className="text-[11px] px-2 py-0.5 rounded bg-background border border-line text-foreground-muted font-medium">
                                {workout.phase}
                            </span>
                        </div>
                        <h2 className="text-lg font-bold text-foreground">{workout.name}</h2>
                        <p className="text-xs text-foreground-muted mt-0.5">{dateFormatted}</p>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1.5 rounded-md hover:bg-background text-foreground-muted hover:text-foreground transition-colors"
                        aria-label="Close drawer"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    {/* Completion Status Toggle */}
                    <button
                        onClick={() => onToggleComplete?.(workout.id, workout.completed)}
                        disabled={!onToggleComplete}
                        className={`disabled:opacity-70 w-full flex items-center justify-between p-3 rounded-md border text-sm font-medium transition-colors ${
                            workout.completed
                                ? 'bg-positive/10 border-positive/30 text-positive'
                                : 'bg-background-tertiary border-line text-foreground hover:bg-background'
                        }`}
                    >
                        <span className="flex items-center gap-2">
                            {workout.completed ? (
                                <CheckCircle2 className="w-4 h-4 text-positive" />
                            ) : (
                                <Circle className="w-4 h-4 text-foreground-muted" />
                            )}
                            {workout.completed ? 'Completed' : 'Mark as Complete'}
                        </span>
                        <span className="text-xs text-foreground-muted font-normal">
                            {onToggleComplete ? (workout.completed ? 'Click to uncomplete' : 'Click to complete') : 'Completion editing unavailable'}
                        </span>
                    </button>

                    {showCompliance && (
                        <div className="rounded-md border border-line bg-background p-3 space-y-1.5" data-testid="workout-compliance-summary">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-foreground-muted">Execution compliance</span>
                                <span className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium border font-mono tabular-nums ${complianceBadge.className}`}>
                                    {complianceBadge.label}
                                    {compliance.overallScore !== null ? ` · ${Math.round(compliance.overallScore)}%` : ''}
                                </span>
                            </div>
                            {(compliance.durationPct !== null || compliance.distancePct !== null || compliance.tssPct !== null) && (
                                <div className="flex flex-wrap gap-3 text-xs font-mono tabular-nums text-foreground-muted">
                                    {compliance.durationPct !== null && <span>Duration {Math.round(compliance.durationPct)}%</span>}
                                    {compliance.distancePct !== null && <span>Distance {Math.round(compliance.distancePct)}%</span>}
                                    {compliance.tssPct !== null && <span>Load {Math.round(compliance.tssPct)}%</span>}
                                </div>
                            )}
                            {intervalCompliance && (
                                <div className="pt-1.5 mt-1.5 border-t border-line/60 flex items-center justify-between text-xs">
                                    <span className="text-foreground-muted">
                                        Interval execution ({intervalCompliance.inTargetCount}/{intervalCompliance.scoredCount || intervalCompliance.totalPlannedWorkSteps} in target)
                                    </span>
                                    <span className="font-mono font-semibold text-accent-blue tabular-nums">
                                        {Math.round(intervalCompliance.adherencePct)}% · {intervalCompliance.grade}
                                    </span>
                                </div>
                            )}
                        </div>
                    )}

                    {onMove && (
                        <WorkoutMoveForm
                            key={workout.id}
                            day={format(calendarDate(workout.scheduledDate), 'yyyy-MM-dd')}
                            disabled={moveDisabled}
                            onMove={(day) => onMove(workout.id, day)}
                        />
                    )}
                    {moveUnavailable && <p className="text-sm text-foreground-muted">Move is unavailable for this workout.</p>}
                    {moveNotice}
                    {review && goalId ? (
                        <PlanChangeReviewBar
                            key={`${goalId}:${workout.id}`}
                            goalId={goalId}
                            operation={{ type: 'REDUCE', workoutId: review.workoutId, targetDurationSeconds: review.targetDurationSeconds }}
                            onCancel={() => {
                                restoreReduceFocus.current = true;
                                setReduction(null);
                            }}
                            onChanged={() => onPlanChanged?.(goalId)}
                        />
                    ) : goalId && !workout.completed && (targetDuration > 0 || workout.structuredSteps) ? (
                        <button
                            type="button"
                            ref={reduceButton}
                            className={`${calendarMoveButton} border border-line text-foreground-muted hover:text-foreground`}
                            disabled={moveDisabled}
                            onClick={() => {
                                const duration = targetDuration > 0 || !parsedV2
                                    ? targetDuration
                                    : summarizeStructuredWorkout(parsedV2, null, null, workout.sport).totalDurationSeconds;
                                setReduction({
                                    goalId,
                                    workoutId: workout.id,
                                    targetDurationSeconds: Math.max(60, Math.round(duration * 0.75)),
                                });
                            }}
                        >
                            Reduce 25%
                        </button>
                    ) : null}

                    {/* Target Strip */}
                    <div className="grid grid-cols-2 gap-2.5">
                        <div className="bg-background-tertiary border border-line rounded-md p-2.5">
                            <div className="flex items-center gap-1.5 text-xs text-foreground-muted mb-1">
                                <MapPin className="w-3.5 h-3.5 text-accent-blue" />
                                <span>Volume</span>
                            </div>
                            <div className="text-sm font-bold font-mono text-foreground">
                                {workout.targetDistance ? fmtKm(workout.targetDistance) : workout.targetDuration ? fmtDuration(workout.targetDuration) : '—'}
                            </div>
                        </div>

                        <div className="bg-background-tertiary border border-line rounded-md p-2.5">
                            <div className="flex items-center gap-1.5 text-xs text-foreground-muted mb-1">
                                <TargetIcon className="w-3.5 h-3.5 text-accent-orange" />
                                <span>Target Effort</span>
                            </div>
                            <div className="text-sm font-bold font-mono text-foreground truncate" title={primaryTargetLabel}>
                                {primaryTargetLabel}
                            </div>
                        </div>

                        <div className="bg-background-tertiary border border-line rounded-md p-2.5">
                            <div className="flex items-center gap-1.5 text-xs text-foreground-muted mb-1">
                                <Clock className="w-3.5 h-3.5 text-workout-tempo" />
                                <span>HR Zone</span>
                            </div>
                            <div className="text-sm font-bold font-mono text-foreground">
                                {workout.targetHrZone ? `Zone ${workout.targetHrZone}` : '—'}
                            </div>
                        </div>

                        <div className="bg-background-tertiary border border-line rounded-md p-2.5">
                            <div className="flex items-center gap-1.5 text-xs text-foreground-muted mb-1">
                                <Flame className="w-3.5 h-3.5 text-negative" />
                                <span>Planned TSS</span>
                            </div>
                            <div className="text-sm font-bold font-mono text-foreground">
                                {workout.plannedTss ? workout.plannedTss.toFixed(0) : '—'}
                            </div>
                        </div>
                    </div>

                    {/* Step Structure Preview */}
                    {parsedV2 && parsedV2.steps.length > 0 && (
                        <div className="bg-background-tertiary border border-line rounded-md p-3 space-y-3">
                            <h3 className="text-xs font-semibold text-foreground-muted uppercase tracking-wider">
                                Workout Structure
                            </h3>

                            {/* SVG Mini Bar Profile */}
                            <div className="h-12 w-full bg-background rounded border border-line flex items-end p-1 gap-1 overflow-hidden">
                                {parsedV2.steps.map((node, i) => {
                                    const heightPercent = node.kind === 'repeat' ? 85 : node.kind === 'work' ? 80 : node.kind === 'warmup' || node.kind === 'cooldown' ? 50 : 35;
                                    const barColor = node.kind === 'work' ? 'bg-accent-orange' : node.kind === 'repeat' ? 'bg-negative' : 'bg-accent-blue/60';
                                    return (
                                        <div
                                            key={i}
                                            style={{ height: `${heightPercent}%` }}
                                            className={`flex-1 rounded-t-sm ${barColor} opacity-80 hover:opacity-100 transition-opacity`}
                                            title={node.kind}
                                        />
                                    );
                                })}
                            </div>

                            {/* Step Tree */}
                            <div className="space-y-1.5 text-xs">
                                {parsedV2.steps.map((node, i) => (
                                    <StepNodeRow key={i} node={node} />
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="p-4 border-t border-line bg-background-tertiary space-y-2">
                    {(() => {
                        const summaryParts = [
                            `${workout.name} on ${dateFormatted}`,
                            workout.targetDuration ? `${Math.round(workout.targetDuration / 60)} min` : null,
                            workout.targetDistance ? `${(workout.targetDistance / 1000).toFixed(1)} km` : null,
                            workout.plannedTss ? `${Math.round(workout.plannedTss)} TSS` : null,
                        ].filter(Boolean);
                        const coachPrompt = `Help me prepare for and pace this planned workout: ${summaryParts.join(', ')}.`;
                        return (
                            <Link
                                href={`/chat?prompt=${encodeURIComponent(coachPrompt)}`}
                                onClick={onClose}
                                className="btn-secondary text-xs inline-flex items-center justify-center gap-1.5 w-full py-2"
                            >
                                Ask Coach about this session
                            </Link>
                        );
                    })()}
                    {workout.type !== 'REST' && (
                        <div className="space-y-1.5">
                            {intervalsFeedback && (
                                <div
                                    role="status"
                                    aria-live="polite"
                                    className={`rounded-md border px-3 py-1.5 text-xs font-medium flex items-center gap-2 ${
                                        intervalsFeedback.tone === 'error'
                                            ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                            : intervalsFeedback.tone === 'info'
                                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                                : 'border-positive/40 bg-positive/10 text-positive'
                                    }`}
                                >
                                    {intervalsFeedback.tone !== 'error' && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                                    <span>{intervalsFeedback.message}</span>
                                </div>
                            )}
                            <button
                                type="button"
                                onClick={handlePushIntervals}
                                disabled={pushingIntervals}
                                className={`w-full flex items-center justify-center gap-2 py-2 px-4 rounded-md border font-semibold text-xs transition-colors disabled:opacity-50 ${
                                    alreadyPushedIntervals
                                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                                        : 'border-accent-blue/40 bg-accent-blue/10 text-accent-blue hover:bg-accent-blue/20'
                                }`}
                            >
                                {pushingIntervals ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                ) : alreadyPushedIntervals ? (
                                    <CheckCircle2 className="w-4 h-4" />
                                ) : (
                                    <UploadCloud className="w-4 h-4" />
                                )}
                                {pushingIntervals
                                    ? alreadyPushedIntervals
                                        ? 'Updating in Intervals.icu...'
                                        : 'Pushing to Intervals.icu...'
                                    : alreadyPushedIntervals
                                        ? 'Already pushed · Update in Intervals.icu'
                                        : 'Push to Intervals.icu'}
                            </button>
                        </div>
                    )}
                    {isBike && (
                        <button
                            type="button"
                            onClick={() => {
                                const xml = generateMyWhooshZwoXml({
                                    name: workout.name || 'RunFlow Cycling Workout',
                                    description: workout.name || '',
                                    workoutType: workout.type,
                                    targetDurationSeconds: workout.targetDuration || 3600,
                                    phase: workout.phase,
                                    structuredSteps: parsedV2,
                                });
                                const blob = new Blob([xml], { type: 'application/octet-stream' });
                                const url = URL.createObjectURL(blob);
                                const a = document.createElement('a');
                                a.href = url;
                                a.download = `${(workout.name || workout.type).replace(/[^a-z0-9-_]+/gi, '_')}.zwo`;
                                document.body.appendChild(a);
                                a.click();
                                URL.revokeObjectURL(url);
                                document.body.removeChild(a);
                            }}
                            className="w-full flex items-center justify-center gap-2 py-2 px-4 rounded-md border border-positive/40 bg-positive/10 text-positive font-semibold text-xs hover:bg-positive/20 transition-colors"
                        >
                            <Download className="w-4 h-4" />
                            Export Workout to MyWhoosh (.zwo)
                        </button>
                    )}
                    {goalId && (
                        <Link
                            href={{
                                pathname: `/plan-advanced/${goalId}`,
                                query: { workoutId: workout.id, returnTo },
                            }}
                            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-accent-orange text-white font-semibold text-sm hover:bg-accent-orange/90 transition-colors shadow-sm"
                        >
                            Open in Advanced Plan Studio
                            <ArrowUpRight className="w-4 h-4" />
                        </Link>
                    )}
                </div>
            </div>
        </dialog>
    );
}

function WorkoutMoveForm({
    day,
    disabled,
    onMove,
}: {
    day: string;
    disabled: boolean;
    onMove: (_day: string) => void;
}) {
    const inputId = useId();
    const [draft, setDraft] = useState<string | null>(null);
    const chosenDay = draft ?? day;

    return (
        <form className="flex flex-wrap items-end gap-2 rounded-md border border-line bg-background-tertiary p-3"
            onSubmit={(event) => {
                event.preventDefault();
                if (disabled || !chosenDay || chosenDay === day) return;
                onMove(chosenDay);
                setDraft(null);
            }}>
            <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={inputId} className="text-xs font-medium text-foreground">Move to date</label>
                <input
                    id={inputId}
                    type="date"
                    required
                    value={chosenDay}
                    onChange={(event) => setDraft(event.target.value)}
                    disabled={disabled}
                    className="min-h-9 rounded-md border border-line bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-orange"
                />
            </div>
            <button type="submit"
                className={`${calendarMoveButton} border border-accent-orange/40 text-accent-orange`}
                disabled={disabled || !chosenDay || chosenDay === day}>
                Move workout
            </button>
        </form>
    );
}

function StepNodeRow({ node, depth = 0 }: { node: StepNode; depth?: number }) {
    if (node.kind === 'repeat') {
        return (
            <div className={`space-y-1 ${depth > 0 ? 'ml-3 pl-2 border-l border-line' : ''}`}>
                <div className="font-semibold text-negative flex items-center gap-1.5">
                    <span>{node.times}× Repeat Set</span>
                    {node.setRest && (
                        <span className="text-[10px] text-foreground-muted font-normal font-mono">
                            ({node.setRest.type === 'time' ? `${node.setRest.seconds}s` : ''} rest)
                        </span>
                    )}
                </div>
                {node.steps.map((child, idx) => (
                    <StepNodeRow key={idx} node={child} depth={depth + 1} />
                ))}
            </div>
        );
    }

    const step = node as StructuredStep;
    const dur =
        step.duration.type === 'distance'
            ? `${step.duration.meters}m`
            : step.duration.type === 'time'
            ? `${Math.round(step.duration.seconds / 60)}m`
            : 'Lap press';

    let targetDesc = '';
    if (step.target?.type === 'power') {
        targetDesc = `${step.target.minWatts ?? ''}–${step.target.maxWatts ?? ''}W`;
    } else if (step.target?.type === 'pace') {
        targetDesc = step.target.min ? `${fmtPace(step.target.min)}` : '';
    } else if (step.target?.type === 'rpe') {
        targetDesc = `RPE ${step.target.value}`;
    }

    return (
        <div className={`flex items-center justify-between py-1 px-2 rounded bg-background/50 border border-line/40 ${depth > 0 ? 'ml-3' : ''}`}>
            <div className="flex items-center gap-2 truncate">
                <span className="capitalize font-medium text-foreground">{step.label || step.kind}</span>
                {step.note && <span className="text-[10px] text-foreground-muted truncate">({step.note})</span>}
            </div>
            <div className="flex items-center gap-2 font-mono shrink-0 text-foreground-muted text-[11px]">
                {targetDesc && <span className="text-accent-orange">{targetDesc}</span>}
                <span>{dur}</span>
            </div>
        </div>
    );
}
