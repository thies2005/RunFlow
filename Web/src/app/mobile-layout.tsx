'use client';

import { useState, useCallback, useEffect, useRef, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Activity, Settings, X } from 'lucide-react';

import { MobileSwipeLayout } from '@/components/navigation';
import CoachContextRail from '@/components/chat/CoachContextRail';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useAnalyticsPageData } from '@/hooks/useAnalyticsPageData';
import { daysUntilRace } from '@/lib/plans/calendar-date';
import type { Workout } from '@/lib/types';

const DashboardView = dynamic(() => import('@/components/views/DashboardView'), {
    ssr: false,
    loading: () => <div className="h-full w-full bg-background" />,
});
const CalendarView = dynamic(() => import('@/components/views/CalendarView').then(m => ({ default: m.CalendarView })), {
    ssr: false,
    loading: () => <div className="h-full w-full bg-background" />,
});
const AnalyticsView = dynamic(() => import('@/components/views/AnalyticsView'), {
    ssr: false,
    loading: () => <div className="h-full w-full bg-background" />,
});
const HealthView = dynamic(() => import('@/components/views/HealthView'), { ssr: false });
const AiChat = dynamic(() => import('@/components/AiChat'), { ssr: false, loading: () => <div className="flex-1 bg-background" /> });
const ChatSidebar = dynamic(() => import('@/components/ChatSidebar'), { ssr: false, loading: () => null });
const AiSettingsModal = dynamic(() => import('@/components/AiSettingsModal'), { ssr: false, loading: () => null });
const EditWorkoutModal = dynamic(() => import('@/components/EditWorkoutModal'), { ssr: false, loading: () => null });
const ShapeCalibrationModal = dynamic(() => import('@/components/ShapeCalibrationModal'), { ssr: false, loading: () => null });

interface MobileChatPaneProps {
    isSidebarOpen: boolean;
    onOpenSidebar: () => void;
    onCloseSidebar: () => void;
    isPromptLibraryOpen: boolean;
    onOpenPromptLibrary: () => void;
    onClosePromptLibrary: () => void;
    onOpenSettings: () => void;
    chatResetKey: number;
    onIncrementResetKey: () => void;
    telemetrySummary?: {
        ctl?: number;
        atl?: number;
        tsb?: number;
        vdot?: number;
        goalName?: string;
        daysToRace?: number | null;
    } | null;
}

function MobileChatPane({
    isSidebarOpen,
    onOpenSidebar,
    onCloseSidebar,
    isPromptLibraryOpen,
    onOpenPromptLibrary,
    onClosePromptLibrary,
    onOpenSettings,
    chatResetKey,
    onIncrementResetKey,
    telemetrySummary = null,
}: MobileChatPaneProps) {
    const router = useRouter();
    const searchParams = useSearchParams();
    const sessionId = searchParams.get('sessionId') || undefined;
    const urlPrompt = searchParams.get('prompt')?.trim() || undefined;
    const prevUrlPromptRef = useRef<string | undefined>(urlPrompt);
    const [isTelemetryOpen, setIsTelemetryOpen] = useState(false);
    const [queuedPrompt, setQueuedPrompt] = useState<string | undefined>(urlPrompt);
    const [autoSendQueued, setAutoSendQueued] = useState(false);

    useEffect(() => {
        if (!urlPrompt) {
            prevUrlPromptRef.current = undefined;
            return;
        }
        if (urlPrompt !== prevUrlPromptRef.current) {
            prevUrlPromptRef.current = urlPrompt;
            setAutoSendQueued(false);
            setQueuedPrompt(urlPrompt);
            onIncrementResetKey();
        }
    }, [urlPrompt, onIncrementResetKey]);

    const { data: aiSettingsData } = useQuery<{ settings?: { aiEnabled: boolean; adminAllowed?: boolean } | null }>({
        queryKey: ['ai-settings'],
        staleTime: 60_000,
        queryFn: async () => {
            const res = await fetch('/api/ai/settings');
            if (!res.ok) throw new Error('Failed to fetch settings');
            return res.json();
        },
    });
    const aiSettings = aiSettingsData?.settings;
    const isAiPending = aiSettingsData !== undefined
        ? !aiSettings?.aiEnabled || aiSettings.adminAllowed === false
        : false;

    const handleNewChat = useCallback(() => {
        setAutoSendQueued(false);
        setQueuedPrompt(undefined);
        if (sessionId) {
            router.replace('/chat', { scroll: false });
        }
        onIncrementResetKey();
    }, [sessionId, router, onIncrementResetKey]);

    useEffect(() => {
        if (!isSidebarOpen && !isTelemetryOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                if (isTelemetryOpen) setIsTelemetryOpen(false);
                else if (isSidebarOpen) onCloseSidebar();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isSidebarOpen, isTelemetryOpen, onCloseSidebar]);

    const handleSelectPlaybook = useCallback((prompt: string) => {
        setIsTelemetryOpen(false);
        setAutoSendQueued(true);
        setQueuedPrompt(prompt);
        onIncrementResetKey();
    }, [onIncrementResetKey]);

    const historyDrawer = isSidebarOpen ? (
        <div
            className="fixed inset-0 z-[60] flex"
            role="dialog"
            aria-modal="true"
            aria-label="Chat history"
        >
            <div className="fixed inset-0 bg-black/50" onClick={onCloseSidebar} />
            <aside className="relative z-10 w-[280px] max-w-[85vw] bg-background-secondary h-full border-r border-line flex flex-col">
                <div className="flex items-center justify-between px-3 py-2.5 border-b border-line shrink-0">
                    <span className="text-xs font-semibold text-foreground">Chat history</span>
                    <button
                        type="button"
                        aria-label="Close chat history"
                        onClick={onCloseSidebar}
                        className="p-1.5 rounded text-foreground-muted hover:text-foreground hover:bg-background-tertiary transition-colors"
                    >
                        <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                </div>
                <div className="flex-1 min-h-0">
                    <ChatSidebar
                        isAiPending={isAiPending}
                        sessionId={sessionId}
                        onCloseMobile={onCloseSidebar}
                        onNewChat={handleNewChat}
                    />
                </div>
            </aside>
        </div>
    ) : null;

    const telemetryDrawer = isTelemetryOpen ? (
        <div
            className="fixed inset-0 z-[60] flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-label="Athlete telemetry"
        >
            <div className="fixed inset-0 bg-black/50" onClick={() => setIsTelemetryOpen(false)} />
            <aside className="relative z-10 w-[300px] max-w-[88vw] bg-background-secondary h-full border-l border-line flex flex-col">
                <div className="flex items-center justify-between px-4 py-2.5 border-b border-line shrink-0">
                    <span className="text-xs font-semibold text-foreground">Athlete telemetry</span>
                    <button
                        type="button"
                        aria-label="Close athlete telemetry"
                        onClick={() => setIsTelemetryOpen(false)}
                        className="p-1.5 rounded text-foreground-muted hover:text-foreground hover:bg-background-tertiary transition-colors"
                    >
                        <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                </div>
                <CoachContextRail
                    isAiPending={isAiPending}
                    onSelectPrompt={handleSelectPlaybook}
                    className="flex flex-1 min-h-0 border-l-0"
                />
            </aside>
        </div>
    ) : null;

    return (
        <div className="flex flex-col h-full w-full bg-background overflow-hidden">
            <div className="topbar flex items-center justify-between px-4 py-2.5 shrink-0 border-b border-line">
                <button
                    type="button"
                    onClick={onOpenSidebar}
                    className="topbar-btn px-2 py-1 text-xs font-medium"
                    aria-label="Open chat history"
                >
                    History
                </button>
                <span className="text-sm font-semibold text-[color:var(--topbar-fg)]">Coach</span>
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={() => setIsTelemetryOpen(true)}
                        className="topbar-btn inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[var(--accent-cobalt)]"
                        aria-label="Open athlete telemetry"
                    >
                        <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                        Telemetry
                    </button>
                    <button
                        type="button"
                        onClick={onOpenPromptLibrary}
                        disabled={isAiPending}
                        className="topbar-btn px-2 py-1 text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed"
                        aria-label="Open prompt library"
                    >
                        Prompts
                    </button>
                    <Link href="/settings" aria-label="Settings" className="p-1.5 text-foreground-muted hover:text-foreground">
                        <Settings className="w-4 h-4" aria-hidden="true" />
                    </Link>
                </div>
            </div>
            {historyDrawer && (typeof document !== 'undefined' ? createPortal(historyDrawer, document.body) : historyDrawer)}
            {telemetryDrawer && (typeof document !== 'undefined' ? createPortal(telemetryDrawer, document.body) : telemetryDrawer)}
            <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                <AiChat
                    key={chatResetKey}
                    sessionId={sessionId}
                    initialPrompt={queuedPrompt}
                    autoSend={autoSendQueued}
                    telemetrySummary={telemetrySummary}
                    onOpenSettings={onOpenSettings}
                    isPromptLibraryOpen={isPromptLibraryOpen}
                    onClosePromptLibrary={onClosePromptLibrary}
                    onOpenPromptLibrary={onOpenPromptLibrary}
                />
            </div>
        </div>
    );
}

export function MobileLayout() {
    const { data: session, status } = useSession();
    const router = useRouter();

    const [activePath, setActivePath] = useState(() => (typeof window !== 'undefined' ? window.location.pathname : '/'));
    const [isMobileChatSidebarOpen, setIsMobileChatSidebarOpen] = useState(false);
    const [isPromptLibraryOpen, setIsPromptLibraryOpen] = useState(false);
    const [isAiSettingsOpen, setIsAiSettingsOpen] = useState(false);
    const [chatResetKey, setChatResetKey] = useState(0);

    const normalizedPath = activePath === '/plan' ? '/calendar' : activePath;
    const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => new Set([normalizedPath]));

    useEffect(() => {
        setVisitedTabs((visited) => visited.has(normalizedPath) ? visited : new Set([...visited, normalizedPath]));
    }, [normalizedPath]);
    const isAnalyticsPath = activePath === '/analytics';

    const {
        statsData: dashboardStats,
        recentActivities,
        activeGoal,
        incompleteGoal,
        weeklyWorkouts,
        syncStatus,
        syncMutation,
        isLoading: isDashboardLoading,
        error: dashboardError,
        editingWorkout,
        initialComplete,
        openEditWorkout,
        closeEditWorkout,
        invalidateAll,
    } = useDashboardData({ status, userId: session?.user?.id });

    const {
        activitiesData,
        userData,
        statsData: analyticsStatsData,
        cyclingData,
        timeRange,
        setTimeRange,
        isCalibrationOpen,
        setIsCalibrationOpen,
        recalculateMutation,
        analyticsMetrics,
    } = useAnalyticsPageData({ status, enabled: isAnalyticsPath || visitedTabs.has('/analytics') });

    // === AUTH GUARDS ===
    // Redirects must run in an effect — calling router.push() during render
    // triggers a "Cannot update a component while rendering a different
    // component" error (Router state update inside MobileLayout render).
    const shouldRedirectToLogin = status === 'unauthenticated';
    const shouldRedirectToOnboarding =
        status === 'authenticated' && !isDashboardLoading && !activeGoal && !incompleteGoal &&
        (typeof window === 'undefined' || localStorage.getItem('runflow_onboarding_dismissed') !== 'true');

    useEffect(() => {
        if (shouldRedirectToLogin) {
            router.push('/login');
        } else if (shouldRedirectToOnboarding) {
            try {
                localStorage.setItem('runflow_onboarding_dismissed', 'true');
            } catch {
                // ignore storage errors
            }
            router.push('/onboarding?step=4');
        }
    }, [router, shouldRedirectToLogin, shouldRedirectToOnboarding]);

    if (shouldRedirectToLogin || shouldRedirectToOnboarding) {
        return null;
    }

    // === RENDER ===

    return (
        <Suspense fallback={<div className="fixed inset-0 bg-background" />}>
            <MobileSwipeLayout
                onPathChange={setActivePath}
            >
                {/* Dashboard View - always index 0 */}
                <div className="h-full w-full">
                    {visitedTabs.has('/') && (
                        <DashboardView
                            session={session}
                            statsData={dashboardStats}
                            recentActivities={recentActivities}
                            activeGoal={activeGoal}
                            incompleteGoal={incompleteGoal}
                            weeklyWorkouts={weeklyWorkouts}
                            syncStatus={syncStatus}
                            syncMutation={syncMutation}
                            isLoading={isDashboardLoading}
                            error={dashboardError}
                            onEditWorkout={openEditWorkout}
                            onInvalidateQueries={invalidateAll}
                            showHeader={false}
                        />
                    )}
                </div>

                {/* Calendar View - always index 1 */}
                <div className="h-full w-full">
                    {visitedTabs.has('/calendar') && (
                        <CalendarView showHeader={false} />
                    )}
                </div>

                {/* Analytics View - always index 2 */}
                <div className="h-full w-full">
                    {visitedTabs.has('/analytics') && (
                        <AnalyticsView
                            runalyzeMetrics={analyticsMetrics.runalyzeMetrics}
                            vo2TrendData={analyticsMetrics.vo2TrendData}
                            shapeTrendData={analyticsMetrics.shapeTrendData}
                            fitnessData={analyticsMetrics.fitnessData}
                            combinedData={analyticsMetrics.combinedData}
                            trainingPaces={analyticsMetrics.trainingPaces}
                            userData={userData}
                            activitiesData={activitiesData}
                            cyclingData={cyclingData}
                            timeRange={timeRange}
                            setTimeRange={setTimeRange}
                            onRecalculate={() => recalculateMutation.mutate()}
                            isRecalculating={recalculateMutation.isPending}
                            onOpenCalibration={() => setIsCalibrationOpen(true)}
                            showHeader={false}
                        />
                    )}
                </div>
                <div className="h-full w-full">
                    {visitedTabs.has('/health') && <HealthView showHeader={false} />}
                </div>

                {/* Coach View - always index 4 */}
                <div className="h-full w-full">
                    {visitedTabs.has('/chat') && (
                        <MobileChatPane
                            isSidebarOpen={isMobileChatSidebarOpen}
                            onOpenSidebar={() => setIsMobileChatSidebarOpen(true)}
                            onCloseSidebar={() => setIsMobileChatSidebarOpen(false)}
                            isPromptLibraryOpen={isPromptLibraryOpen}
                            onOpenPromptLibrary={() => setIsPromptLibraryOpen(true)}
                            onClosePromptLibrary={() => setIsPromptLibraryOpen(false)}
                            onOpenSettings={() => setIsAiSettingsOpen(true)}
                            chatResetKey={chatResetKey}
                            onIncrementResetKey={() => setChatResetKey(prev => prev + 1)}
                            telemetrySummary={
                                dashboardStats || activeGoal
                                    ? {
                                          ctl: dashboardStats?.ctl,
                                          atl: dashboardStats?.atl,
                                          tsb: dashboardStats?.tsb,
                                          vdot: dashboardStats?.vdot,
                                          goalName: activeGoal?.name,
                                          daysToRace: activeGoal?.raceDate ? daysUntilRace(activeGoal.raceDate) : null,
                                      }
                                    : null
                            }
                        />
                    )}
                </div>
            </MobileSwipeLayout>

            {/* Modals */}
            <AiSettingsModal
                isOpen={isAiSettingsOpen}
                onClose={() => setIsAiSettingsOpen(false)}
            />

            <EditWorkoutModal
                key={editingWorkout?.id ?? 'new'}
                isOpen={!!editingWorkout}
                onClose={closeEditWorkout}
                // M-06 fix: WorkoutWithLinkedActivity extends Workout, safe cast
                workout={editingWorkout as Workout | null}
                goalId={activeGoal?.id}
                initialComplete={initialComplete}
            />

            <ShapeCalibrationModal
                isOpen={isCalibrationOpen}
                onClose={() => setIsCalibrationOpen(false)}
                currentFactor={analyticsMetrics.runalyzeMetrics.calibrationFactor}
                effectiveVO2max={analyticsMetrics.runalyzeMetrics.effectiveVO2max}
                rawVO2max={analyticsMetrics.runalyzeMetrics.rawVO2max}
                vdotCorrectionFactor={analyticsMetrics.runalyzeMetrics.vdotCorrectionFactor}
                effectiveVo2maxCorrectionFactor={analyticsStatsData?.effectiveVo2maxCorrectionFactor || 1.0}
                shapePercent={analyticsMetrics.runalyzeMetrics.shape}
                activities={activitiesData?.activities || []}
            />
        </Suspense>
    );
}

export default MobileLayout;
