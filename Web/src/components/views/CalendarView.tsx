'use client';

import { athleteRead } from '@/lib/activities/account';
import { useSession } from 'next-auth/react';
import { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { addMonths, endOfDay, endOfWeek, format, startOfMonth, startOfWeek, subMonths, addDays, subDays } from 'date-fns';
import { PencilRuler, CalendarRange, AlertCircle } from 'lucide-react';
import { toast } from 'sonner';
import * as TrainingStatusCardModule from '@/components/dashboard/TrainingStatusCard';
import { EVENT_DASHBOARD_LAYOUT_CHANGE } from '@/components/dashboard/TrainingStatusCard';

export type CalendarWeeksMode = '4_WEEKS' | 'FULL_MONTH';

export function readCalendarWeeksMode(): CalendarWeeksMode {
    if (typeof (TrainingStatusCardModule as any).readCalendarWeeksMode === 'function') {
        return (TrainingStatusCardModule as any).readCalendarWeeksMode();
    }
    if (typeof window === 'undefined') return '4_WEEKS';
    try {
        const raw = localStorage.getItem('runflow_calendar_weeks_v1');
        if (raw === '4_WEEKS' || raw === 'FULL_MONTH') return raw;
    } catch {}
    return '4_WEEKS';
}
import {
    DndContext,
    useSensor,
    useSensors,
    PointerSensor,
    TouchSensor,
    KeyboardSensor,
    type KeyboardSensorOptions,
    type Activators,
    DragEndEvent,
} from '@dnd-kit/core';
import { CalendarToolbar, type CalendarViewMode } from '@/components/Calendar/CalendarToolbar';
import { MonthlyView } from '@/components/Calendar/MonthlyView';
import { WeeklyView, type CalendarStatusTagItem } from '@/components/Calendar/WeeklyView';
import { CalendarStatusRebalanceModal } from '@/components/Calendar/CalendarStatusRebalanceModal';
import { SummaryStats } from '@/components/Calendar/SummaryStats';
import { buildDays, buildWeeks, buildMonth, fillFitness, type FitnessHistoryPoint } from '@/components/Calendar/metrics';
import type { MockActivity, MockWorkout, WorkoutType } from '@/components/Calendar/mockData';
import { SeasonTimelineCard } from '@/components/plan/SeasonTimelineCard';
import { analyzeSeason, type SeasonGoal } from '@/lib/plans/season';
import type { ActivityListItem, ActivitiesResponse } from '@/lib/types';
import dynamic from 'next/dynamic';
const CalendarWorkoutDetailDrawer = dynamic(
    () => import('@/components/Calendar/CalendarWorkoutDetailDrawer').then((m) => ({ default: m.CalendarWorkoutDetailDrawer })),
    { ssr: false, loading: () => null },
);
import { CalendarMoveNotice } from '@/components/Calendar/CalendarMoveNotice';
import { calendarMoveBase, calendarPlanQuery, useRevisionedCalendarMove } from '@/components/Calendar/useRevisionedCalendarMove';
import { calendarDate } from '@/lib/plans/calendar-date';

// Enter opens the focused workout. Space keeps the existing keyboard drag gesture.
class CalendarKeyboardSensor extends KeyboardSensor {
    static activators: Activators<KeyboardSensorOptions> = KeyboardSensor.activators.map((activator) => ({
        ...activator,
        handler(event, options, context) {
            const node = context.active.activatorNode.current ?? context.active.node.current;
            if (!node || event.target !== node) return false;
            if (event.key === 'Enter') {
                event.preventDefault();
                if (!event.repeat) node.click();
                return false;
            }
            return activator.handler(event, options, context);
        },
    }));
}

const ActivityDetailsModal = dynamic(() => import('@/components/ActivityDetailsModal'), {
    ssr: false,
    loading: () => null,
});

/**
 * Live training calendar view.
 *
 * Fetches real activities (/api/activities) and the active training plan's
 * workouts (/api/plan-advanced/[goalId]) and renders the Runalyze/TrainingPeaks-
 * style weekly + monthly calendar with planned-vs-actual, TRIMP load shading,
 * and CTL/ATL/TSB fitness metrics.
 */

interface PlanWorkout {
    id: string;
    scheduledDate: string | Date;
    scheduledDateLocal?: string | null;
    revision?: number;
    workoutType: string;
    sport?: string | null;
    phase: string;
    targetDistance: number | null;
    targetDuration: number | null;
    plannedTss: number | null;
    targetPaceMinSecondsPerKm?: number | null;
    targetPaceMaxSecondsPerKm?: number | null;
    targetPowerWatts?: number | null;
    targetPowerMinWatts?: number | null;
    targetPowerMaxWatts?: number | null;
    targetFtpPercent?: number | null;
    targetHrZone?: number | null;
    targetHrMinBpm?: number | null;
    targetHrMaxBpm?: number | null;
    structuredSteps?: unknown;
    isCompleted: boolean;
    linkedActivityId: string | null;
    customName: string | null;
    displayDesc: string | null;
}

interface PlanResponse {
    plan: {
        id: string;
        workouts: PlanWorkout[];
        planRevision?: number;
        requireWorkoutRevisions?: boolean;
        revisionedMoveAvailable?: boolean;
    };
}

interface CalendarGoal extends SeasonGoal {
    deletedAt?: string | Date | null;
    subGoals?: CalendarGoal[];
}

interface GoalsResponse {
    goals: CalendarGoal[];
}

interface CalendarViewProps {
    /** Reserved for parity with other views (DashboardView, etc.). The calendar
     *  always renders its own toolbar; the shell-provided header is separate. */
    showHeader?: boolean;
}

export function CalendarView({ showHeader: _showHeader = true }: CalendarViewProps) {
    const queryClient = useQueryClient();
    const { data: session } = useSession();
    const [mode, setMode] = useState<CalendarViewMode>('week');
    const [cursor, setCursor] = useState<Date>(() => startOfWeek(new Date(), { weekStartsOn: 1 }));
    const [calendarWeeksMode, setCalendarWeeksMode] = useState<CalendarWeeksMode>('4_WEEKS');

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const view = params.get('view');
        if (view === 'week' || view === 'month') setMode(view);
        const date = params.get('date');
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
            const parsedDate = calendarDate(date);
            if (format(parsedDate, 'yyyy-MM-dd') === date) setCursor(parsedDate);
        }
    }, []);

    useEffect(() => {
        const syncPrefs = () => {
            setCalendarWeeksMode(readCalendarWeeksMode());
        };
        syncPrefs();
        window.addEventListener(EVENT_DASHBOARD_LAYOUT_CHANGE, syncPrefs);
        window.addEventListener('storage', syncPrefs);
        return () => {
            window.removeEventListener(EVENT_DASHBOARD_LAYOUT_CHANGE, syncPrefs);
            window.removeEventListener('storage', syncPrefs);
        };
    }, []);

    const is4Weeks = calendarWeeksMode === '4_WEEKS';

    // Modals / Detail Drawer state
    const calendarContent = useRef<HTMLDivElement>(null);
    const [selection, setSelection] = useState<{ goalId: string; workoutId: string } | null>(null);
    const [selectedActivity, setSelectedActivity] = useState<ActivityListItem | null>(null);
    const [isActivityModalOpen, setIsActivityModalOpen] = useState(false);
    const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);

    // DnD Sensors
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
        useSensor(CalendarKeyboardSensor),
    );

    // 1. Active goal (to know which plan's workouts to fetch)
    const { data: goalsData, isPending: goalsLoading, isError: goalsError, refetch: refetchGoals } = useQuery<GoalsResponse>({
        queryKey: ['plans', 'parentOnly'],
        queryFn: async () => {
            const res = await fetch('/api/plans?parentOnly=true', athleteRead(session?.user?.id));
            if (!res.ok) throw new Error('Failed to load plans');
            return res.json();
        },
    });

    const activeGoal = useMemo(() => {
        const goals = goalsData?.goals ?? [];
        return goals.find((g) => g.isActive && !g.deletedAt) ?? null;
    }, [goalsData]);

    const today = format(new Date(), 'yyyy-MM-dd');
    const season = useMemo(() => {
        const goals = (goalsData?.goals ?? []).flatMap(goal => [goal, ...(goal.subGoals ?? [])]);
        return analyzeSeason(goals.filter(goal => !goal.deletedAt), { asOf: today });
    }, [goalsData, today]);

    // 2. Plan workouts (planned training) — only if there's an active goal
    const { data: planData, isPending: planLoading, isError: planError, refetch: refetchPlan } = useQuery<PlanResponse>({
        ...calendarPlanQuery<PlanResponse>(activeGoal?.id),
        // Workout links can change in the Android app while this view is idle.
        staleTime: 0,
        refetchOnWindowFocus: true,
        enabled: !!activeGoal?.id,
    });

    const plan = planData?.plan;
    const revisionedMove = useRevisionedCalendarMove(plan, activeGoal?.id);
    const isEnrolled = plan?.requireWorkoutRevisions === true || plan?.revisionedMoveAvailable === true;

    // Reuse a single bounded window for adjacent periods. Jump to the cursor
    // for distant history instead of downloading every intervening year.
    const todayAnchor = useMemo(() => new Date(), []);
    const anchor = cursor >= subMonths(todayAnchor, 3) && cursor <= addMonths(todayAnchor, 1)
        ? todayAnchor : cursor;
    const from = useMemo(() => startOfWeek(subMonths(anchor, 6), { weekStartsOn: 1 }), [anchor]);
    const to = useMemo(() => endOfWeek(addMonths(anchor, 3), { weekStartsOn: 1 }), [anchor]);

    const { data: activitiesData, isPending: activitiesLoading, isError: activitiesError, refetch: refetchActivities } = useQuery<{ activities: ActivityListItem[] }>({
        queryKey: ['activities', 'calendar', from.toISOString(), to.toISOString()],
        staleTime: 0,
        refetchOnWindowFocus: true,
        queryFn: async ({ signal }) => {
            const params = new URLSearchParams({
                limit: '1000',
                startDate: from.toISOString(),
                endDate: to.toISOString(),
            });
            const activities: ActivityListItem[] = [];
            let total: number | undefined;
            do {
                params.set('offset', String(activities.length));
                const res = await fetch(`/api/activities?${params}`, athleteRead(session?.user?.id, signal));
                if (!res.ok) throw new Error('Failed to load activities');
                const page: ActivitiesResponse = await res.json();
                if (total !== undefined && total !== page.total) throw new Error('Activity history changed while loading');
                total = page.total;
                if (!page.activities.length && activities.length < total) {
                    throw new Error('Activity history changed while loading');
                }
                activities.push(...page.activities);
            } while (activities.length < total);
            if (new Set(activities.map(a => a.id)).size !== activities.length) {
                throw new Error('Activity history changed while loading');
            }
            return { activities };
        },
    });

    const { data: statusTagsData } = useQuery<{ tags?: CalendarStatusTagItem[] }>({
        queryKey: ['calendar-status-tags'],
        staleTime: 30_000,
        queryFn: async () => {
            const res = await fetch('/api/calendar/status-tags', athleteRead(session?.user?.id));
            if (!res.ok) return { tags: [] };
            return res.json();
        },
    });
    const statusTags = statusTagsData?.tags ?? [];

    const { data: fitnessHistoryData } = useQuery<{ fitnessTrend?: FitnessHistoryPoint[] }>({
        queryKey: ['calendar-fitness-history'],
        staleTime: 60_000,
        queryFn: async () => {
            const res = await fetch('/api/analytics/history?range=6_MONTHS', athleteRead(session?.user?.id));
            if (!res.ok) throw new Error('Failed to load fitness history');
            return res.json();
        },
    });

    // Map live API shapes onto the calendar's internal types.
    const activities = useMemo<MockActivity[]>(() => {
        const raw = activitiesData?.activities ?? [];
        return raw.map((a) => ({
            id: a.id,
            name: a.name ?? 'Activity',
            type: normalizeType(a.trainingType ?? a.type),
            sport: (a as unknown as { sport?: string }).sport ?? (() => {
                const upper = (a.type ?? '').toUpperCase();
                if (upper.includes('RIDE')) return 'BIKE';
                if (upper.includes('SWIM')) return 'SWIM';
                if (upper === 'RUN' || upper === 'VIRTUALRUN' || upper === 'TRAIL_RUN' || upper === 'VIRTUAL_RUN') return 'RUN';
                if (upper.includes('STRENGTH') || upper.includes('WEIGHT') || upper === 'WORKOUT') return 'STRENGTH';
                return 'OTHER';
            })(),
            startDate: a.startDate as string,
            distance: a.distance ?? 0,
            duration: a.movingTime ?? 0,
            averageHr: a.averageHr ?? null,
            trimp: a.load?.trimp ?? a.trimp ?? null,
            tss: a.load?.tss ?? a.runningTss ?? null,
            vdot: a.estimatedVdot ?? null,
            totalElevation: a.totalElevation ?? null,
            averageWatts: (a as unknown as { averageWatts?: number }).averageWatts ?? null,
            npWatts: (a as unknown as { npWatts?: number }).npWatts ?? null,
            bikeTss: a.load
                ? (a.type === 'RIDE' || a.type === 'VIRTUAL_RIDE' ? a.load.tss : null)
                : a.bikeTss ?? null,
            hrZone1Time: (a as unknown as { hrZone1Time?: number | null }).hrZone1Time ?? null,
            hrZone2Time: (a as unknown as { hrZone2Time?: number | null }).hrZone2Time ?? null,
            hrZone3Time: (a as unknown as { hrZone3Time?: number | null }).hrZone3Time ?? null,
            hrZone4Time: (a as unknown as { hrZone4Time?: number | null }).hrZone4Time ?? null,
            hrZone5Time: (a as unknown as { hrZone5Time?: number | null }).hrZone5Time ?? null,
            hrZone6Time: (a as unknown as { hrZone6Time?: number | null }).hrZone6Time ?? null,
            hrZone7Time: (a as unknown as { hrZone7Time?: number | null }).hrZone7Time ?? null,
            powerZone1Time: (a as unknown as { powerZone1Time?: number | null }).powerZone1Time ?? null,
            powerZone2Time: (a as unknown as { powerZone2Time?: number | null }).powerZone2Time ?? null,
            powerZone3Time: (a as unknown as { powerZone3Time?: number | null }).powerZone3Time ?? null,
            powerZone4Time: (a as unknown as { powerZone4Time?: number | null }).powerZone4Time ?? null,
            powerZone5Time: (a as unknown as { powerZone5Time?: number | null }).powerZone5Time ?? null,
            powerZone6Time: (a as unknown as { powerZone6Time?: number | null }).powerZone6Time ?? null,
            powerZone7Time: (a as unknown as { powerZone7Time?: number | null }).powerZone7Time ?? null,
        }));
    }, [activitiesData]);

    const workouts = useMemo<MockWorkout[]>(() => {
        const raw = planData?.plan?.workouts ?? [];
        return raw.map((w) => ({
            id: w.id,
            name: w.displayDesc ?? w.customName ?? w.workoutType.replace(/_/g, ' '),
            type: normalizeType(w.workoutType),
            sport: w.sport ?? null,
            phase: (w.phase as MockWorkout['phase']) ?? 'BASE',
            scheduledDate: w.scheduledDateLocal
                // Local midnight keeps the same day in both the calendar grid and its workout pills.
                ? `${w.scheduledDateLocal}T00:00:00`
                : typeof w.scheduledDate === 'string' ? w.scheduledDate : new Date(w.scheduledDate).toISOString(),
            targetDistance: w.targetDistance ?? null,
            targetDuration: w.targetDuration ?? null,
            plannedTss: w.plannedTss ?? null,
            targetPaceMinSecondsPerKm: w.targetPaceMinSecondsPerKm ?? null,
            targetPaceMaxSecondsPerKm: w.targetPaceMaxSecondsPerKm ?? null,
            targetPowerWatts: w.targetPowerWatts ?? null,
            targetPowerMinWatts: w.targetPowerMinWatts ?? null,
            targetPowerMaxWatts: w.targetPowerMaxWatts ?? null,
            targetFtpPercent: w.targetFtpPercent ?? null,
            targetHrZone: w.targetHrZone ?? null,
            targetHrMinBpm: w.targetHrMinBpm ?? null,
            targetHrMaxBpm: w.targetHrMaxBpm ?? null,
            structuredSteps: w.structuredSteps,
            linkedActivityId: w.linkedActivityId ?? null,
            completed: w.isCompleted ?? false,
        }));
    }, [planData]);

    const selectedWorkout = selection && selection.goalId === activeGoal?.id
        ? workouts.find((workout) => workout.id === selection.workoutId) ?? null
        : null;

    async function moveWorkout(workoutId: string, day: string) {
        const workout = workouts.find((item) => item.id === workoutId);
        if (!activeGoal || !workout || revisionedMove.busy || revisionedMove.needsResolution) return;
        const goalId = activeGoal.id;
        const base = calendarMoveBase(plan, workoutId);
        if (isEnrolled && !base) {
            toast.error('Move is unavailable for this workout.');
            return;
        }
        if (day === (base?.day ?? format(calendarDate(workout.scheduledDate), 'yyyy-MM-dd'))) return;

        if (base) {
            await revisionedMove.move({ goalId, workoutId, name: workout.name }, day, base);
            return;
        }

        try {
            const res = await fetch(`/api/plan-advanced/${goalId}/workouts/${workoutId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scheduledDate: `${day}T12:00:00.000Z` }),
            });
            if (!res.ok) throw new Error('Failed to reschedule workout');
            if (selectedWorkout?.id === workoutId) revisionedMove.showNotice(goalId, 'Workout rescheduled');
            else toast.success('Workout rescheduled');
            void queryClient.invalidateQueries({ queryKey: ['plan-advanced', goalId] });
            void queryClient.invalidateQueries({ queryKey: ['plan'] });
            void queryClient.invalidateQueries({ queryKey: ['goals'] });
        } catch {
            if (selectedWorkout?.id === workoutId) revisionedMove.showNotice(goalId, 'Failed to reschedule workout');
            else toast.error('Failed to reschedule workout');
        }
    }

    function handleDragEnd({ active, over }: DragEndEvent) {
        const overId = over?.id.toString();
        if (overId?.startsWith('day-')) void moveWorkout(active.id.toString(), overId.slice(4));
    }

    // Toggle workout completion status from drawer
    async function handleToggleComplete(workoutId: string, currentCompleted: boolean) {
        if (!activeGoal?.id || isEnrolled) return;
        try {
            const res = await fetch(`/api/plan-advanced/${activeGoal.id}/workouts/${workoutId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    isCompleted: !currentCompleted,
                    completedAt: !currentCompleted ? new Date().toISOString() : null,
                }),
            });
            if (!res.ok) throw new Error('Failed to update status');
            revisionedMove.showNotice(activeGoal.id, currentCompleted ? 'Workout marked incomplete' : 'Workout marked complete');
            const { queryKey } = calendarPlanQuery(activeGoal.id);
            queryClient.setQueryData<PlanResponse>(queryKey, (cached) => cached && ({
                ...cached,
                plan: {
                    ...cached.plan,
                    workouts: cached.plan.workouts.map((workout) => workout.id === workoutId
                        ? { ...workout, isCompleted: !currentCompleted }
                        : workout),
                },
            }));
            void queryClient.invalidateQueries({ queryKey });
            void queryClient.invalidateQueries({ queryKey: ['plan'] });
            void queryClient.invalidateQueries({ queryKey: ['goals'] });
        } catch {
            revisionedMove.showNotice(activeGoal.id, 'Failed to update workout status');
        }
    }

    const handleWorkoutClick = useCallback((w: MockWorkout) => {
        if (activeGoal) setSelection({ goalId: activeGoal.id, workoutId: w.id });
    }, [activeGoal]);

    const handleActivityClick = useCallback(
        (a: MockActivity) => {
            const rawAct = activitiesData?.activities?.find((act) => act.id === a.id);
            if (rawAct) {
                setSelectedActivity(rawAct);
                setIsActivityModalOpen(true);
            }
        },
        [activitiesData],
    );

    // Build the day/week/month aggregations + fitness curve.
    const days = useMemo(() => buildDays(activities, workouts, from, to), [activities, workouts, from, to]);
    const allWeeks = useMemo(
        () => fillFitness(buildWeeks(days, from, to), {
            initialCtl: 0,
            initialAtl: 0,
            history: fitnessHistoryData?.fitnessTrend ?? [],
        }),
        [days, from, to, fitnessHistoryData],
    );

    const visibleWeeks = useMemo(() => {
        if (is4Weeks) {
            const startMon = startOfWeek(cursor, { weekStartsOn: 1 });
            startMon.setHours(0, 0, 0, 0);
            const endSun = addDays(startMon, 27);
            endSun.setHours(23, 59, 59, 999);
            return allWeeks.filter((w) => w.weekStart >= startMon && w.weekStart <= endSun).slice(0, 4);
        }
        const monthStart = startOfMonth(cursor);
        const leadWeeks = startOfWeek(monthStart, { weekStartsOn: 1 });
        const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
        const end = endOfWeek(monthEnd, { weekStartsOn: 1 });
        return allWeeks.filter((w) => w.weekStart >= leadWeeks && w.weekStart <= end);
    }, [cursor, allWeeks, is4Weeks]);

    const monthEntry = useMemo(
        () => buildMonth(days, cursor.getFullYear(), cursor.getMonth()),
        [days, cursor],
    );

    const label = useMemo(() => {
        if (!is4Weeks && mode === 'month') return monthEntry.label;
        if (visibleWeeks.length === 0) return '';
        const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
        return `${fmt(visibleWeeks[0].weekStart)} – ${fmt(visibleWeeks[visibleWeeks.length - 1].weekEnd)}`;
    }, [mode, monthEntry, visibleWeeks, is4Weeks]);

    const period = useMemo(() => {
        if (is4Weeks || mode === 'week') {
            return {
                trimp: visibleWeeks.reduce((s, w) => s + w.trimp, 0),
                tss: visibleWeeks.reduce((s, w) => s + w.tss, 0),
                plannedTss: visibleWeeks.reduce((s, w) => s + w.plannedTss, 0),
                distance: visibleWeeks.reduce((s, w) => s + w.distance, 0),
                runDistance: visibleWeeks.reduce((s, w) => s + w.runDistance, 0),
                bikeDistance: visibleWeeks.reduce((s, w) => s + w.bikeDistance, 0),
                bikeDuration: visibleWeeks.reduce((s, w) => s + w.bikeDuration, 0),
                avgVdot: avgOrNull(visibleWeeks.map((w) => w.avgVdot)),
            };
        }
        return monthEntry;
    }, [is4Weeks, mode, visibleWeeks, monthEntry]);

    const fitness = useMemo(() => {
        if (visibleWeeks.length === 0) return undefined;
        const now = new Date();
        const currentWeekEntry = visibleWeeks.find((w) => now >= w.weekStart && now <= endOfDay(w.weekEnd));
        if (currentWeekEntry) {
            const todayKey = format(now, 'yyyy-MM-dd');
            const history = fitnessHistoryData?.fitnessTrend ?? [];
            const todayPoint = history.find((p) => p.date === todayKey)
                ?? [...history].reverse().find((p) => p.date <= todayKey);
            if (todayPoint) {
                const c = Math.round(todayPoint.ctl);
                const a = Math.round(todayPoint.atl);
                return {
                    ...currentWeekEntry,
                    ctl: c,
                    atl: a,
                    tsb: c - a,
                };
            }
            return currentWeekEntry;
        }
        return visibleWeeks[visibleWeeks.length - 1];
    }, [visibleWeeks, fitnessHistoryData]);

    const hasAnyData = activities.length > 0 || workouts.length > 0;
    const loadingTotals = goalsLoading || (!!activeGoal?.id && planLoading) || activitiesLoading;
    const hasQueryError = goalsError || planError || activitiesError;
    const moveNotice = revisionedMove.feedback
        ? <CalendarMoveNotice feedback={revisionedMove.feedback} busy={revisionedMove.busy} />
        : null;
    const canMoveSelected = !!selectedWorkout && (!isEnrolled || !!calendarMoveBase(plan, selectedWorkout.id));

    return (
        <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
            <div className="h-full flex flex-col bg-background text-foreground">
                <CalendarToolbar
                    mode={mode}
                    onModeChange={setMode}
                    label={label}
                    onPrev={() => setCursor((c) => (is4Weeks ? subDays(c, 28) : subMonths(c, 1)))}
                    onNext={() => setCursor((c) => (is4Weeks ? addDays(c, 28) : addMonths(c, 1)))}
                    onToday={() => setCursor(is4Weeks ? startOfWeek(new Date(), { weekStartsOn: 1 }) : startOfMonth(new Date()))}
                    actions={(
                        <>
                            <button
                                type="button"
                                onClick={() => setIsStatusModalOpen(true)}
                                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-line text-foreground hover:border-[var(--accent-cobalt)]/50 hover:bg-[var(--accent-cobalt-soft)] transition-colors"
                                title="Log sick, injured, or travel blocks and rebalance plan"
                            >
                                <CalendarRange className="w-3.5 h-3.5" />
                                Status &amp; Rebalance
                            </button>
                            <Link href={activeGoal ? `/plan-advanced/${activeGoal.id}?import=csv` : '/onboarding?step=4'} className="px-2.5 py-1.5 rounded-md text-xs font-medium border border-line text-foreground hover:border-[var(--accent-cobalt)]/50 hover:bg-[var(--accent-cobalt-soft)] transition-colors">
                                Import plan
                            </Link>
                            {activeGoal && (
                                <>
                                    <Link
                                        href={`/plan-advanced/${activeGoal.id}`}
                                        className="flex items-center gap-1.5 ml-1 px-2.5 py-1.5 rounded-md text-xs font-medium border border-line text-foreground hover:border-[var(--accent-cobalt)]/50 hover:bg-[var(--accent-cobalt-soft)] transition-colors"
                                        title="Open this plan in the advanced editor"
                                    >
                                        <PencilRuler className="w-3.5 h-3.5" />
                                        Advanced Editor
                                    </Link>
                                </>
                            )}
                        </>
                    )}
                />
                {!hasQueryError && (loadingTotals ? (
                    <div className="alpine-kpi-strip min-h-40 lg:min-h-20 shrink-0" role="status">
                        <span className="sr-only">Loading calendar totals…</span>
                    </div>
                ) : <SummaryStats period={period} fitness={fitness} />)}
                {!selectedWorkout && moveNotice}

                <div ref={calendarContent} tabIndex={-1} role="region" aria-label="Training calendar" className="flex-1 overflow-auto">
                    {loadingTotals ? (
                        <div className="flex items-center justify-center h-full text-foreground-muted text-sm">
                            <div className="w-5 h-5 border-2 border-foreground/20 border-t-foreground rounded-full animate-spin mr-2" />
                            Loading your training history…
                        </div>
                    ) : hasQueryError ? (
                        <div className="flex flex-col items-center justify-center h-full px-6 text-center">
                            <div className="max-w-sm rounded-md border border-negative/30 bg-negative/10 p-5 space-y-3">
                                <AlertCircle className="w-8 h-8 text-negative mx-auto" />
                                <p className="text-sm font-medium text-foreground">Could not load your training calendar</p>
                                <p className="text-xs text-foreground-muted">
                                    We couldn&apos;t fetch your activities or training plan. Please try again.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (goalsError) void refetchGoals();
                                        if (planError) void refetchPlan();
                                        if (activitiesError) void refetchActivities();
                                    }}
                                    className="px-4 py-2 rounded-md text-xs font-semibold bg-negative text-white hover:bg-negative/90 transition-colors"
                                >
                                    Retry
                                </button>
                            </div>
                        </div>
                    ) : !hasAnyData ? (
                        <div className="flex flex-col items-center justify-center h-full text-foreground-muted text-sm gap-2 px-6 text-center">
                            <p>No activities or planned workouts found for this period.</p>
                            <p className="text-xs text-foreground-muted">
                                Sync your Strava activities or create a training plan to populate the calendar.
                            </p>
                        </div>
                    ) : mode === 'month' ? (
                        <MonthlyView
                            month={cursor}
                            days={days}
                            weeksCount={is4Weeks ? 4 : undefined}
                            statusTags={statusTags}
                            onWorkoutClick={handleWorkoutClick}
                            onActivityClick={handleActivityClick}
                        />
                    ) : (
                        <WeeklyView
                            weeks={visibleWeeks}
                            statusTags={statusTags}
                            onWorkoutClick={handleWorkoutClick}
                            onActivityClick={handleActivityClick}
                        />
                    )}
                </div>

                {season.events.length > 0 && (
                    <div className="px-4 py-3">
                        <SeasonTimelineCard season={season} />
                    </div>
                )}

                {/* Workout Detail Slide-over Drawer */}
                {selectedWorkout && (
                <CalendarWorkoutDetailDrawer
                    workout={selectedWorkout}
                    linkedActivity={
                        selectedWorkout?.linkedActivityId
                            ? (activitiesData?.activities ?? []).find((a) => a.id === selectedWorkout.linkedActivityId) ?? null
                            : null
                    }
                    calendarView={mode}
                    calendarCursor={format(cursor, 'yyyy-MM-dd')}
                    goalId={activeGoal?.id}
                    isOpen={!!selectedWorkout}
                    onClose={() => setSelection(null)}
                    fallbackFocus={calendarContent}
                    onToggleComplete={isEnrolled ? undefined : handleToggleComplete}
                    onMove={canMoveSelected ? moveWorkout : undefined}
                    moveUnavailable={!!selectedWorkout && isEnrolled && !canMoveSelected}
                    moveDisabled={revisionedMove.busy || revisionedMove.needsResolution}
                    moveNotice={moveNotice}
                    onPlanChanged={(goalId) => {
                        void queryClient.invalidateQueries({ queryKey: calendarPlanQuery(goalId).queryKey });
                        void queryClient.invalidateQueries({ queryKey: ['plan'] });
                        void queryClient.invalidateQueries({ queryKey: ['goals'] });
                    }}
                />
                )}

                <CalendarStatusRebalanceModal
                    isOpen={isStatusModalOpen}
                    onClose={() => setIsStatusModalOpen(false)}
                    goalId={activeGoal?.id ?? null}
                    statusTags={statusTags}
                    onChanged={() => {
                        void queryClient.invalidateQueries({ queryKey: ['calendar-status-tags'] });
                        if (activeGoal?.id) {
                            void queryClient.invalidateQueries({ queryKey: calendarPlanQuery(activeGoal.id).queryKey });
                        }
                        void queryClient.invalidateQueries({ queryKey: ['plan'] });
                        void queryClient.invalidateQueries({ queryKey: ['plans'] });
                        void queryClient.invalidateQueries({ queryKey: ['dashboard-data'] });
                        void queryClient.invalidateQueries({ queryKey: ['goals'] });
                    }}
                />

                {/* Activity Details Modal */}
                {isActivityModalOpen && selectedActivity && (
                <ActivityDetailsModal
                    isOpen={isActivityModalOpen}
                    onClose={() => {
                        setIsActivityModalOpen(false);
                        setSelectedActivity(null);
                    }}
                    activity={selectedActivity}
                />
                )}
            </div>
        </DndContext>
    );
}

/** Map an activity training type / plan workout type onto the calendar's union. */
function normalizeType(t: string): WorkoutType {
    const u = (t || '').toUpperCase();
    const known = new Set([
        'EASY', 'LONG_RUN', 'TEMPO', 'INTERVALS', 'FARTLEK', 'REPETITIONS',
        'RECOVERY', 'RACE', 'REST', 'RIDE', 'SWIM', 'STRENGTH', 'CROSS_TRAIN',
        'OTHER', 'BRICK', 'OPEN_WATER_SWIM', 'LONG_RIDE', 'RIDE_INTERVALS',
        'SWIM_DRILL', 'TRANSITION_PRACTICE', 'DOUBLE_DAY',
    ]);
    if (known.has(u as WorkoutType)) return u as WorkoutType;
    if (u === 'RUN' || u === 'VIRTUALRUN') return 'EASY';
    if (u === 'RIDE' || u === 'VIRTUAL_RIDE' || u === 'CYCLING') return 'RIDE';
    if (u === 'SWIM') return 'SWIM';
    if (u === 'WALK' || u === 'HIKE') return 'EASY';
    if (u === 'WORKOUT') return 'STRENGTH';
    return 'OTHER';
}

function avgOrNull(values: (number | null)[]): number | null {
    const valid = values.filter((v): v is number => v != null);
    if (valid.length === 0) return null;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
}
