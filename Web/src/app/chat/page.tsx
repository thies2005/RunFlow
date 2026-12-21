'use client';

import { athleteRead } from '@/lib/activities/account';
import { useEffect, useRef, useState, Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Activity, Menu, X, Book, Settings2 } from 'lucide-react';
import { AppTopBar } from '@/components/layout/AppTopBar';
import CoachContextRail from '@/components/chat/CoachContextRail';
import { daysUntilRace } from '@/lib/plans/calendar-date';

const AiChat = dynamic(() => import('@/components/AiChat'), { ssr: false, loading: () => <div className="flex-1 bg-background" /> });
const AiSettingsModal = dynamic(() => import('@/components/AiSettingsModal'), { ssr: false, loading: () => null });
const ChatSidebar = dynamic(() => import('@/components/ChatSidebar'), { ssr: false, loading: () => null });

function ChatContent() {
    const { data: session } = useSession();
    const router = useRouter();
    const searchParams = useSearchParams();
    const sessionId = searchParams.get('sessionId') || undefined;
    const urlPrompt = searchParams.get('prompt')?.trim() || undefined;
    const prevUrlPromptRef = useRef<string | undefined>(urlPrompt);
    const [isAiSettingsOpen, setIsAiSettingsOpen] = useState(false);
    const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
    const [isTelemetryOpen, setIsTelemetryOpen] = useState(false);
    const telemetryRef = useRef<HTMLDialogElement>(null);
    const [isPromptLibraryOpen, setIsPromptLibraryOpen] = useState(false);
    const [resetKey, setResetKey] = useState(0);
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
            setResetKey((prev) => prev + 1);
        }
    }, [urlPrompt]);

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

    const { data: dashboardData } = useQuery({
        queryKey: ['coach-dashboard-context', session?.user?.id],
        staleTime: 60_000,
        enabled: !!session?.user?.id,
        queryFn: async () => {
            const res = await fetch('/api/dashboard', athleteRead(session?.user?.id));
            if (!res.ok) throw new Error('Failed to fetch dashboard context');
            return res.json();
        },
    });

    const activeGoal =
        dashboardData?.goals?.goals?.find((g: { isActive?: boolean }) => g.isActive) ??
        dashboardData?.goals?.goals?.[0] ??
        null;

    const telemetrySummary = dashboardData?.stats || activeGoal
        ? {
              ctl: dashboardData?.stats?.ctl,
              atl: dashboardData?.stats?.atl,
              tsb: dashboardData?.stats?.tsb,
              vdot: dashboardData?.stats?.vdot,
              goalName: activeGoal?.name,
              daysToRace: activeGoal?.raceDate ? daysUntilRace(activeGoal.raceDate) : null,
          }
        : null;

    useEffect(() => {
        if (!isTelemetryOpen) return;

        const dialog = telemetryRef.current;
        if (!dialog) return;

        dialog.showModal();
        const desktop = window.matchMedia('(min-width: 1280px)');
        const closeOnDesktop = () => {
            if (desktop.matches) setIsTelemetryOpen(false);
        };
        desktop.addEventListener('change', closeOnDesktop);

        return () => {
            desktop.removeEventListener('change', closeOnDesktop);
            dialog.close();
        };
    }, [isTelemetryOpen]);

    const handleNewChat = () => {
        setAutoSendQueued(false);
        setQueuedPrompt(undefined);
        if (!sessionId) {
            setResetKey(prev => prev + 1);
        } else {
            router.push('/chat');
        }
    };

    const handlePlaybookPrompt = (prompt: string) => {
        setAutoSendQueued(true);
        setQueuedPrompt(prompt);
        setResetKey(prev => prev + 1);
    };

    return (
        <div className="flex flex-col h-[100dvh] bg-background overflow-hidden">
            <AppTopBar className="hidden md:block shrink-0" />
            <div className="flex flex-1 min-h-0 overflow-hidden">
                {/* Desktop Sessions Sidebar */}
                <aside className="hidden md:block w-[252px] flex-shrink-0">
                    <ChatSidebar isAiPending={isAiPending} sessionId={sessionId} onNewChat={handleNewChat} />
                </aside>

                {/* Mobile Sidebar Drawer */}
                {isMobileSidebarOpen && (
                    <div className="fixed inset-0 z-50 md:hidden flex">
                        <div className="fixed inset-0 bg-black/[var(--modal-backdrop-opacity)]" onClick={() => setIsMobileSidebarOpen(false)} />
                        <aside className="relative w-[280px] bg-background-secondary h-full border-r border-line animate-slide-in">
                            <div className="absolute top-2 right-2 z-10">
                                <button
                                    type="button"
                                    aria-label="Close chat history"
                                    onClick={() => setIsMobileSidebarOpen(false)}
                                    className="p-2 text-foreground-muted hover:text-foreground"
                                >
                                    <X className="w-5 h-5" aria-hidden="true" />
                                </button>
                            </div>
                            <ChatSidebar isAiPending={isAiPending} sessionId={sessionId} onCloseMobile={() => setIsMobileSidebarOpen(false)} onNewChat={handleNewChat} />
                        </aside>
                    </div>
                )}

                {/* Center Coaching Workbench */}
                <div className="flex-1 flex flex-col min-w-0 bg-background">
                    {/* Desktop Coach Workbench Header */}
                    <div className="hidden md:flex items-center justify-between gap-4 px-6 py-3 border-b border-line bg-background-secondary/70 shrink-0">
                        <div className="min-w-0">
                            <h1 className="text-base font-semibold text-foreground tracking-tight">Training coach</h1>
                            <p className="text-xs text-foreground-muted">Telemetry-aware workout, load, pacing, and fueling guidance</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                            <button
                                type="button"
                                onClick={() => setIsTelemetryOpen(true)}
                                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs xl:hidden"
                            >
                                <Activity className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" aria-hidden="true" />
                                Telemetry
                            </button>
                            <button
                                type="button"
                                onClick={() => setIsPromptLibraryOpen(true)}
                                disabled={isAiPending}
                                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                <Book className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" aria-hidden="true" />
                                Prompt library
                            </button>
                            <button
                                type="button"
                                onClick={() => setIsAiSettingsOpen(true)}
                                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                            >
                                <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                                AI settings
                            </button>
                        </div>
                    </div>

                    {/* Mobile Header */}
                    <header className="topbar md:hidden flex items-center justify-between p-4 pt-[max(1rem,env(safe-area-inset-top))] sticky top-0 z-50">
                        <button
                            type="button"
                            aria-label="Open chat history"
                            onClick={() => setIsMobileSidebarOpen(true)}
                            className="topbar-btn p-2 -ml-2"
                        >
                            <Menu className="w-5 h-5" aria-hidden="true" />
                        </button>
                        <span className="font-semibold text-sm text-[color:var(--topbar-fg)]">Coach</span>
                        <div className="flex items-center gap-1">
                            <button
                                type="button"
                                onClick={() => setIsTelemetryOpen(true)}
                                className="topbar-btn px-2 py-1 text-xs font-medium"
                            >
                                Telemetry
                            </button>
                            <button
                                type="button"
                                aria-label="Open prompt library"
                                onClick={() => setIsPromptLibraryOpen(true)}
                                disabled={isAiPending}
                                className="topbar-btn p-2 -mr-2 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                <Book className="w-5 h-5" aria-hidden="true" />
                            </button>
                        </div>
                    </header>

                    <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                        <AiChat
                            key={resetKey}
                            sessionId={sessionId}
                            initialPrompt={queuedPrompt}
                            autoSend={autoSendQueued}
                            telemetrySummary={telemetrySummary}
                            onOpenSettings={() => setIsAiSettingsOpen(true)}
                            isPromptLibraryOpen={isPromptLibraryOpen}
                            onClosePromptLibrary={() => setIsPromptLibraryOpen(false)}
                            onOpenPromptLibrary={() => setIsPromptLibraryOpen(true)}
                        />
                    </div>
                </div>

                {/* Right Live Athlete Context Rail (Desktop XL) */}
                <CoachContextRail
                    isAiPending={isAiPending}
                    onSelectPrompt={handlePlaybookPrompt}
                    className="hidden xl:flex w-[288px] flex-shrink-0"
                />
            </div>

            {isTelemetryOpen && (
                <dialog
                    ref={telemetryRef}
                    aria-label="Athlete telemetry"
                    onCancel={(event) => {
                        event.preventDefault();
                        setIsTelemetryOpen(false);
                    }}
                    onClick={(event) => {
                        if (event.target === event.currentTarget) setIsTelemetryOpen(false);
                    }}
                    className="fixed inset-0 left-auto m-0 h-dvh max-h-dvh w-[min(100%,22rem)] max-w-full border-l border-line bg-background-secondary p-0 open:flex open:flex-col backdrop:bg-black/50 xl:hidden"
                >
                    <div className="relative flex h-full min-h-0 flex-col">
                        <button
                            type="button"
                            onClick={() => setIsTelemetryOpen(false)}
                            aria-label="Close athlete telemetry"
                            className="absolute right-3 top-3 z-10 rounded-md p-1.5 text-foreground-muted hover:bg-surface-hover hover:text-foreground"
                        >
                            <X className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <CoachContextRail
                            isAiPending={isAiPending}
                            onSelectPrompt={(prompt) => {
                                handlePlaybookPrompt(prompt);
                                setIsTelemetryOpen(false);
                            }}
                            className="min-h-0"
                        />
                    </div>
                </dialog>
            )}

            <AiSettingsModal
                isOpen={isAiSettingsOpen}
                onClose={() => setIsAiSettingsOpen(false)}
            />
        </div>
    );
}

export default function ChatPage() {
    const { data: session } = useSession();
    if (!session?.user?.id) return null;
    return (
        <Suspense fallback={<div className="flex h-screen items-center justify-center bg-background text-foreground-muted">Loading coach...</div>}>
            <ChatContent />
        </Suspense>
    );
}
