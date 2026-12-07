'use client';

import { useRouter } from 'next/navigation';
import { differenceInDays } from 'date-fns';
import { RefreshCw, AlertCircle, Target, LinkIcon, SlidersHorizontal } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { Session } from 'next-auth';
import { signIn } from 'next-auth/react';
import { useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { RaceCountdown, ActivityList, Footer, MinimalistPillsMenu, UserAvatar } from '@/components';
import { AppTopBar } from '@/components/layout/AppTopBar';
import TrainingStatusCard, { readDashboardLayoutMode, hydrateUiPreferencesFromServer, EVENT_DASHBOARD_LAYOUT_CHANGE, type DashboardStatusLayoutMode } from '@/components/dashboard/TrainingStatusCard';
import WorkoutScheduleCard from '@/components/dashboard/WorkoutScheduleCard';
import { UserMetricsProvider } from '@/components/providers/UserMetricsProvider';
import { interpretTsb } from '@/lib/metrics/fitness';
import type { Workout, Goal, ActivityListItem, AnalyticsStats, SuggestedRaceActivity } from '@/lib/types';
import RaceResultModal from '@/components/RaceResultModal';
import CustomizeDashboardDrawer, { type DashboardSaveStatus } from '@/components/dashboard/CustomizeDashboardDrawer';
import {
    normalizeDashboardCustomization,
    readLocalDashboardCustomization,
    writeLocalDashboardCustomization,
    type DashboardCustomization,
} from '@/lib/preferences/dashboard';

interface DashboardViewProps {
    session: Session | null;
    statsData: AnalyticsStats | null;
    recentActivities: ActivityListItem[];
    activeGoal: Goal | undefined;
    incompleteGoal?: Goal | null;
    weeklyWorkouts: Workout[];
    syncStatus: { totalActivities?: number; syncInProgress?: boolean } | null;
    syncMutation: UseMutationResult<any, Error, void, unknown>;
    isLoading: boolean;
    error: Error | null;
    onEditWorkout: (_workout: Workout, _complete?: boolean) => void;
    onInvalidateQueries: () => void;
    showHeader?: boolean;
}

export function DashboardView({
    session,
    statsData,
    recentActivities,
    activeGoal,
    incompleteGoal,
    weeklyWorkouts,
    syncStatus,
    syncMutation,
    isLoading,
    error,
    onEditWorkout,
    onInvalidateQueries,
    showHeader = true,
}: DashboardViewProps) {
    const router = useRouter();
    const queryClient = useQueryClient();
    const hasError = error || syncMutation.error;
    const [raceResultModal, setRaceResultModal] = useState<{
        goal: Goal;
        suggestedActivity: SuggestedRaceActivity | null;
        mode: 'suggest' | 'review' | 'pick';
    } | null>(null);

    const planTileGoal: Goal | null = activeGoal || incompleteGoal || null;
    const [hideNoPlanReminder, setHideNoPlanReminder] = useState<boolean>(() => {
        if (typeof window === 'undefined') return false;
        return localStorage.getItem('runflow_hide_no_plan_prompt') === 'true';
    });
    const [dashboardLayoutMode, setDashboardLayoutMode] = useState<DashboardStatusLayoutMode>('COMBINED_STRIP');

    useEffect(() => {
        setDashboardLayoutMode(readDashboardLayoutMode());
        const syncNoPlanPref = () => {
            setHideNoPlanReminder(localStorage.getItem('runflow_hide_no_plan_prompt') === 'true');
            setDashboardLayoutMode(readDashboardLayoutMode());
        };
        window.addEventListener('runflow-plan-reminder-change', syncNoPlanPref);
        window.addEventListener(EVENT_DASHBOARD_LAYOUT_CHANGE, syncNoPlanPref);
        window.addEventListener('storage', syncNoPlanPref);
        return () => {
            window.removeEventListener('runflow-plan-reminder-change', syncNoPlanPref);
            window.removeEventListener(EVENT_DASHBOARD_LAYOUT_CHANGE, syncNoPlanPref);
            window.removeEventListener('storage', syncNoPlanPref);
        };
    }, []);

    const [customization, setCustomization] = useState(normalizeDashboardCustomization);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [saveStatus, setSaveStatus] = useState<DashboardSaveStatus>('saved');
    const latestEdit = useRef<DashboardCustomization | null>(null);
    const saveQueue = useRef(Promise.resolve());
    const serverPreferences = statsData?.uiPreferences;
    const accountKey = session?.user?.id ?? session?.user?.email ?? null;

    useEffect(() => {
        if (serverPreferences) hydrateUiPreferencesFromServer(serverPreferences);
        if (latestEdit.current) return;

        const local = readLocalDashboardCustomization(accountKey);
        const hydrated = normalizeDashboardCustomization({
            density: serverPreferences?.dashboardDensity ?? local.density,
            widgets: serverPreferences?.dashboardWidgets ?? local.widgets,
        });
        setCustomization(hydrated);
        if (serverPreferences?.dashboardDensity || serverPreferences?.dashboardWidgets) {
            writeLocalDashboardCustomization(hydrated, accountKey);
        }
    }, [serverPreferences, accountKey]);

    function saveCustomization(next: DashboardCustomization) {
        latestEdit.current = next;
        setCustomization(next);
        const savedLocally = writeLocalDashboardCustomization(next, accountKey);
        if (!session?.user) {
            latestEdit.current = null;
            setSaveStatus(savedLocally ? 'saved' : 'failed');
            return;
        }

        setSaveStatus('saving');
        // Serialize writes so a slower request cannot overwrite a newer layout.
        saveQueue.current = saveQueue.current.then(async () => {
            if (latestEdit.current !== next) return;
            try {
                const response = await fetch('/api/settings/profile', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        uiPreferences: { dashboardDensity: next.density, dashboardWidgets: next.widgets },
                    }),
                });
                if (!response.ok) throw new Error('Dashboard preferences save failed');
                queryClient.setQueryData<{ stats: AnalyticsStats }>(['dashboard-data'], (data) => data && ({
                    ...data,
                    stats: {
                        ...data.stats,
                        uiPreferences: {
                            ...data.stats.uiPreferences,
                            dashboardDensity: next.density,
                            dashboardWidgets: next.widgets,
                        },
                    },
                }));
                if (latestEdit.current === next) {
                    latestEdit.current = null;
                    setSaveStatus('saved');
                }
            } catch {
                if (latestEdit.current === next) setSaveStatus('failed');
            }
        });
    }

    const enabledWidgets = customization.widgets.filter(({ visible }) => visible);
    const showPlanReminder = isLoading || planTileGoal || !hideNoPlanReminder;
    const visibleWidgets = enabledWidgets.filter(({ id }) =>
        id !== 'plan' || showPlanReminder || enabledWidgets.length === 1
    );
    const isDualBoxes = dashboardLayoutMode === 'DUAL_BOXES';
    const columnCount = visibleWidgets.reduce((count, { id }) => {
        if (id === 'recent_activities') return count;
        return count + (id === 'training_status' && isDualBoxes ? 2 : 1);
    }, 0);
    const gridColsClass = columnCount >= 4 ? 'md:grid-cols-2 xl:grid-cols-4'
        : columnCount === 3 ? 'md:grid-cols-2 lg:grid-cols-3'
        : columnCount === 2 ? 'md:grid-cols-2'
        : 'grid-cols-1';

    return (
        <div className="min-h-screen bg-background">
            <UserMetricsProvider stats={statsData}>
                {showHeader && <AppTopBar />}

                {hasError && (() => {
                    const errMsg = syncMutation.error?.message || error?.message || '';
                    const isAuthError = errMsg.toLowerCase().includes('authenticate') ||
                        errMsg.toLowerCase().includes('token') ||
                        errMsg.includes('400') || errMsg.includes('401');
                    return (
                        <div className="bg-negative/10 border-b border-negative/20 py-3 px-4">
                            <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center gap-2 text-negative">
                                <div className="flex items-center gap-2 flex-1">
                                    <AlertCircle className="w-5 h-5 flex-shrink-0" />
                                    <span className="text-sm">
                                        {isAuthError ? 'Strava connection lost. Please reconnect to resume syncing.' : (errMsg || 'An error occurred')}
                                    </span>
                                </div>
                                <div className="flex items-center gap-2">
                                    {isAuthError && (
                                        <button
                                            type="button"
                                            onClick={() => signIn('strava', { callbackUrl: window.location.href })}
                                            className="btn-primary px-4 py-1.5 text-sm flex items-center gap-2"
                                        >
                                            <LinkIcon className="w-4 h-4" />
                                            Reconnect Strava
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => { onInvalidateQueries(); syncMutation.reset(); }}
                                        className="text-sm underline hover:no-underline"
                                    >
                                        {isAuthError ? 'Dismiss' : 'Retry'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                <main data-density={customization.density} className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
                    <div className="dashboard-cockpit-header mb-5 pb-4 border-b border-line">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                                <div className="flex items-baseline gap-3 flex-wrap">
                                    <h1 className="text-2xl sm:text-3xl font-bold text-foreground tracking-tight truncate">
                                        {activeGoal?.name || 'Training cockpit'}
                                    </h1>
                                    <span suppressHydrationWarning className="text-xs sm:text-sm font-mono tabular-nums text-foreground-muted">
                                        {new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                                    </span>
                                </div>
                                <p className="text-xs sm:text-sm text-foreground-muted mt-1 font-mono tabular-nums">
                                    {syncStatus?.totalActivities
                                        ? `${syncStatus.totalActivities} synced activities`
                                        : 'Sync Strava or log a session to populate your training load'}
                                </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                                <button
                                    type="button"
                                    aria-haspopup="dialog"
                                    className="btn-secondary flex min-h-10 items-center gap-2 px-3 py-2 text-sm"
                                    onClick={() => setDrawerOpen(true)}
                                >
                                    <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                                    Customize
                                </button>
                                <div className="sm:hidden shrink-0">
                                    <MinimalistPillsMenu
                                        trigger={
                                            <div className="rounded-full border border-line">
                                                <UserAvatar
                                                    image={session?.user?.image}
                                                    name={session?.user?.name}
                                                    className="w-10 h-10"
                                                />
                                            </div>
                                        }
                                    />
                                </div>
                            </div>
                        </div>
                    </div>

                    {!isLoading && (statsData || activeGoal) && (() => {
                        const showPlanSummary = visibleWidgets.some(({ id }) => id === 'plan');
                        const showTrainingSummary = visibleWidgets.some(({ id }) => id === 'training_status');
                        const showRunMetrics = showTrainingSummary && dashboardLayoutMode !== 'CYCLING_HERO';

                        const NON_RUN_TYPES = new Set([
                            'RIDE',
                            'LONG_RIDE',
                            'RIDE_INTERVALS',
                            'BRICK',
                            'SWIM',
                            'OPEN_WATER_SWIM',
                            'STRENGTH',
                            'REST',
                        ]);

                        const parsedRaceDate = activeGoal?.raceDate ? new Date(activeGoal.raceDate) : null;
                        const hasValidRaceDate = parsedRaceDate !== null && Number.isFinite(parsedRaceDate.getTime());
                        const raceDays = hasValidRaceDate ? differenceInDays(parsedRaceDate, new Date()) : null;

                        const plannedRunKm = weeklyWorkouts.reduce((sum, w) => {
                            const wType = String(w.workoutType || '').toUpperCase();
                            if (NON_RUN_TYPES.has(wType)) return sum;
                            return sum + (w.targetDistance && w.targetDistance > 0 ? w.targetDistance / 1000 : 0);
                        }, 0);
                        const actualKm = typeof statsData?.currentWeekMileage === 'number' ? statsData.currentWeekMileage : 0;
                        const volumePct = plannedRunKm > 0 ? Math.min(100, Math.round((actualKm / plannedRunKm) * 100)) : null;
                        const formattedPlannedKm = plannedRunKm > 0
                            ? (plannedRunKm < 10 ? plannedRunKm.toFixed(1) : plannedRunKm.toFixed(0))
                            : null;

                        const hasCtlAtl = typeof statsData?.ctl === 'number' && Number.isFinite(statsData.ctl)
                            && typeof statsData?.atl === 'number' && Number.isFinite(statsData.atl);
                        const hasLoadHistory = hasCtlAtl && (
                            statsData.ctl > 0
                            || statsData.atl > 0
                            || (syncStatus?.totalActivities ?? 0) > 0
                        );
                        const tsbVal = hasLoadHistory && typeof statsData?.tsb === 'number' && Number.isFinite(statsData.tsb)
                            ? Math.round(statsData.tsb)
                            : null;
                        const tsbMeta = tsbVal !== null ? interpretTsb(tsbVal) : null;

                        const cells: React.ReactNode[] = [];

                        if (showPlanSummary && hasValidRaceDate && raceDays !== null) {
                            cells.push(
                                <div key="countdown" className="px-4 py-3.5 min-w-0">
                                    <div className="flex items-center justify-between gap-2 text-xs text-foreground-muted">
                                        <span className="truncate">Race countdown</span>
                                        <span className="font-mono tabular-nums text-[var(--accent-cobalt)] shrink-0 whitespace-nowrap">
                                            {raceDays > 0 ? 'Active' : raceDays === 0 ? 'Today' : 'Past'}
                                        </span>
                                    </div>
                                    <div className="mt-1 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-foreground">
                                        {raceDays > 0 ? `${raceDays} ${raceDays === 1 ? 'day' : 'days'}` : raceDays === 0 ? 'Race day' : 'Completed'}
                                    </div>
                                    <div className="mt-1 text-xs text-foreground-muted font-mono tabular-nums truncate">
                                        {parsedRaceDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                                    </div>
                                </div>
                            );
                        }

                        if (showRunMetrics) {
                            cells.push(
                                <div key="volume" className="px-4 py-3.5 min-w-0">
                                    <div className="flex items-center justify-between gap-2 text-xs text-foreground-muted">
                                        <span className="truncate">Weekly run</span>
                                        {volumePct !== null && (
                                            <span className="font-mono tabular-nums text-[var(--accent-cobalt)] shrink-0 whitespace-nowrap">
                                                {volumePct}%
                                            </span>
                                        )}
                                    </div>
                                    <div className="mt-1 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-foreground">
                                        {actualKm.toFixed(1)}
                                        <span className="text-xs font-normal text-foreground-muted ml-1">
                                            {formattedPlannedKm ? `/ ${formattedPlannedKm} km` : 'km'}
                                        </span>
                                    </div>
                                    {volumePct !== null ? (
                                        <div className="mt-2 h-1.5 w-full rounded-[2px] bg-background-tertiary overflow-hidden">
                                            <div
                                                className="h-full rounded-[2px] bg-[var(--accent-cobalt)] transition-all"
                                                style={{ width: `${volumePct}%` }}
                                            />
                                        </div>
                                    ) : (
                                        <div className="mt-1 text-xs text-foreground-muted font-mono tabular-nums truncate">
                                            Current week total
                                        </div>
                                    )}
                                </div>
                            );

                            cells.push(
                                <div key="fitness" className="px-4 py-3.5 min-w-0">
                                    <div className="flex items-center justify-between gap-2 text-xs text-foreground-muted">
                                        <span className="truncate">Run fitness</span>
                                        {typeof statsData?.marathonShape?.shape === 'number' && Number.isFinite(statsData.marathonShape.shape) && (
                                            <span className="font-mono tabular-nums text-positive shrink-0 whitespace-nowrap">
                                                {Math.round(statsData.marathonShape.shape)}% shape
                                            </span>
                                        )}
                                    </div>
                                    <div className="mt-1 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-foreground">
                                        {typeof statsData?.vdot === 'number' && statsData.vdot > 0 ? statsData.vdot.toFixed(1) : '—'}
                                        <span className="text-xs font-normal text-foreground-muted ml-1">VDOT</span>
                                    </div>
                                    <div className="mt-1 text-xs text-foreground-muted font-mono tabular-nums truncate">
                                        {typeof statsData?.effectiveVO2max === 'number' && statsData.effectiveVO2max > 0
                                            ? `VO2max ${statsData.effectiveVO2max.toFixed(1)}`
                                            : 'Aerobic performance index'}
                                    </div>
                                </div>
                            );
                        }

                        if (showTrainingSummary) {
                            cells.push(
                                <div key="load" className="px-4 py-3.5 min-w-0">
                                    <div className="flex items-center justify-between gap-2 text-xs text-foreground-muted">
                                        <span className="truncate">Load balance</span>
                                        <span className="font-mono tabular-nums text-foreground-muted shrink-0 whitespace-nowrap">TSB</span>
                                    </div>
                                    <div className={`mt-1 text-xl sm:text-2xl font-semibold font-mono tabular-nums ${tsbMeta?.color ?? 'text-foreground'}`}>
                                        {tsbVal !== null ? (tsbVal > 0 ? `+${tsbVal}` : `${tsbVal}`) : '—'}
                                    </div>
                                    <div className="mt-1 text-xs text-foreground-muted font-mono tabular-nums truncate">
                                        {hasLoadHistory && statsData
                                            ? `CTL ${Math.round(statsData.ctl)} · ATL ${Math.round(statsData.atl)}`
                                            : 'No load history yet'}
                                    </div>
                                </div>
                            );
                        }

                        if (cells.length === 0) return null;

                        const stripColsClass = cells.length >= 4
                            ? 'grid-cols-2 lg:grid-cols-4'
                            : cells.length === 3
                                ? 'grid-cols-1 sm:grid-cols-3'
                                : cells.length === 2
                                    ? 'grid-cols-2'
                                    : 'grid-cols-1';

                        return (
                            <section
                                aria-label="Training summary"
                                className={`alpine-kpi-strip grid ${stripColsClass} lg:divide-x divide-line mb-6 overflow-hidden`}
                            >
                                {cells.map((cell, idx) => (
                                    <div
                                        key={idx}
                                        className={[
                                            cells.length >= 4 && idx >= 2 ? 'border-t lg:border-t-0 border-line' : '',
                                            cells.length >= 4 && idx % 2 === 1 ? 'border-l lg:border-l-0 border-line' : '',
                                            cells.length === 3 && idx > 0 ? 'border-t sm:border-t-0 sm:border-l border-line' : '',
                                            cells.length === 2 && idx === 1 ? 'border-l border-line' : '',
                                        ].filter(Boolean).join(' ')}
                                    >
                                        {cell}
                                    </div>
                                ))}
                            </section>
                        );
                    })()}

                    <div className={`dashboard-widget-grid grid grid-cols-1 ${gridColsClass} gap-6 items-stretch`}>
                        {visibleWidgets.map(({ id }) => {
                            switch (id) {
                                case 'schedule':
                                    return (
                                        <div key={id} className="dashboard-widget">
                                            <WorkoutScheduleCard
                                                weeklyWorkouts={weeklyWorkouts}
                                                today={new Date().toDateString()}
                                                onEditWorkout={(w) => onEditWorkout(w, false)}
                                                onCompleteWorkout={(w) => onEditWorkout(w, true)}
                                            />
                                        </div>
                                    );
                                case 'plan':
                                    return (
                                        <div key={id} className="dashboard-widget">
                                            {isLoading ? (
                                                <div className="h-full flex flex-col items-center justify-center glass-card p-8 min-h-[300px]">
                                                    <div className="w-8 h-8 rounded-full border-4 border-accent-orange border-t-transparent animate-spin mb-4"></div>
                                                    <p className="text-foreground-muted text-sm">Loading plan...</p>
                                                </div>
                                            ) : planTileGoal ? (
                                                <RaceCountdown
                                                    goal={planTileGoal}
                                                    weeklyWorkouts={weeklyWorkouts}
                                                    statsData={statsData}
                                                    className="h-full"
                                                    isIncompleteArchived={!activeGoal && !!incompleteGoal}
                                                    onSelectRace={(goal, activity, mode) => {
                                                        setRaceResultModal({
                                                            goal,
                                                            suggestedActivity: activity,
                                                            mode,
                                                        });
                                                    }}
                                                />
                                            ) : hideNoPlanReminder ? (
                                                <div className="glass-card h-full p-6">
                                                    <h2 className="text-lg font-semibold">Training Plan</h2>
                                                    <p className="mt-2 text-sm text-foreground-muted">No active training plan.</p>
                                                </div>
                                            ) : (
                                                <div className="h-full flex flex-col items-center justify-center glass-card p-8 text-center">
                                                    <div className="w-16 h-16 rounded-full bg-accent-orange/10 flex items-center justify-center mb-4">
                                                        <Target className="w-8 h-8 text-accent-orange" />
                                                    </div>
                                                    <h3 className="text-xl font-semibold text-foreground mb-2">No Active Training Plan</h3>
                                                    <p className="text-foreground-muted mb-6 text-sm">
                                                        You don&apos;t have an active training plan yet. Create one when you&apos;re ready to start training!
                                                    </p>
                                                    <div className="flex flex-wrap items-center justify-center gap-3">
                                                        <button
                                                            onClick={() => router.push('/onboarding?step=4')}
                                                            className="btn-primary py-2 px-6"
                                                        >
                                                            Create Training Plan
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                localStorage.setItem('runflow_hide_no_plan_prompt', 'true');
                                                                setHideNoPlanReminder(true);
                                                                window.dispatchEvent(new Event('runflow-plan-reminder-change'));
                                                            }}
                                                            className="px-4 py-2 rounded-md text-xs font-medium border border-line text-foreground-muted hover:text-foreground hover:bg-surface-hover transition-colors"
                                                        >
                                                            Hide Reminder
                                                        </button>
                                                    </div>
                                                    <p className="text-[11px] text-foreground-muted mt-3">
                                                        You can always create or reopen a plan from your Profile menu → Training Plan.
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    );
                                case 'training_status':
                                    return (
                                        <div key={id} className={`dashboard-widget ${isDualBoxes ? 'md:col-span-2' : ''} h-full flex flex-col`}>
                                            <TrainingStatusCard />
                                        </div>
                                    );
                                case 'recent_activities':
                                    return (
                                        <section key={id} className="dashboard-widget col-span-full">
                                            <div className="dashboard-widget-heading flex flex-wrap items-center justify-between gap-2 mb-4">
                                                <h2 className="text-xl font-semibold text-foreground">Recent Activities</h2>
                                                <div className="flex items-center gap-3">
                                                    <button
                                                        type="button"
                                                        onClick={() => syncMutation.mutate()}
                                                        disabled={syncStatus?.syncInProgress || syncMutation.isPending}
                                                        className="btn-secondary flex items-center gap-2 py-2 px-4 disabled:opacity-50"
                                                    >
                                                        <RefreshCw className={`w-4 h-4 ${syncStatus?.syncInProgress || syncMutation.isPending ? 'animate-spin' : ''}`} />
                                                        {syncMutation.isPending ? 'Starting...' : syncStatus?.syncInProgress ? 'Syncing...' : 'Sync'}
                                                    </button>
                                                    <button onClick={() => router.push('/activities')} className="btn-secondary py-2 px-4">
                                                        View All
                                                    </button>
                                                </div>
                                            </div>
                                            <ActivityList
                                                activities={recentActivities}
                                                isLoading={isLoading}
                                                userHrMax={statsData?.hrMax || 185}
                                                vdotCorrectionFactor={statsData?.vdotCorrectionFactor || 1.0}
                                            />
                                        </section>
                                    );
                            }
                        })}
                    </div>
                </main>

                {showHeader && <Footer />}
            </UserMetricsProvider>

            {drawerOpen && (
                <CustomizeDashboardDrawer
                    customization={customization}
                    saveStatus={saveStatus}
                    onChange={saveCustomization}
                    onClose={() => setDrawerOpen(false)}
                    onRetry={() => saveCustomization(customization)}
                />
            )}

            {raceResultModal && (
                <RaceResultModal
                    isOpen={!!raceResultModal}
                    onClose={() => setRaceResultModal(null)}
                    goal={raceResultModal.goal}
                    suggestedActivity={raceResultModal.suggestedActivity}
                    initialMode={raceResultModal.mode}
                />
            )}
        </div>
    );
}

export default DashboardView;
