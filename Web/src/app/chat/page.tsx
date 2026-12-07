'use client';

import { useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Menu, X, Book, Settings2 } from 'lucide-react';
import { AppTopBar } from '@/components/layout/AppTopBar';
import CoachContextRail from '@/components/chat/CoachContextRail';

const AiChat = dynamic(() => import('@/components/AiChat'), { ssr: false, loading: () => <div className="flex-1 bg-background" /> });
const AiSettingsModal = dynamic(() => import('@/components/AiSettingsModal'), { ssr: false, loading: () => null });
const ChatSidebar = dynamic(() => import('@/components/ChatSidebar'), { ssr: false, loading: () => null });

function ChatContent() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const sessionId = searchParams.get('sessionId') || undefined;
    const [isAiSettingsOpen, setIsAiSettingsOpen] = useState(false);
    const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
    const [isPromptLibraryOpen, setIsPromptLibraryOpen] = useState(false);
    const [resetKey, setResetKey] = useState(0);
    const [queuedPrompt, setQueuedPrompt] = useState<string | undefined>(undefined);

    const handleNewChat = () => {
        setQueuedPrompt(undefined);
        if (!sessionId) {
            setResetKey(prev => prev + 1);
        } else {
            router.push('/chat');
        }
    };

    const handlePlaybookPrompt = (prompt: string) => {
        setQueuedPrompt(prompt);
        setResetKey(prev => prev + 1);
    };

    return (
        <div className="flex flex-col h-[100dvh] bg-background overflow-hidden">
            <AppTopBar className="hidden md:block shrink-0" />
            <div className="flex flex-1 min-h-0 overflow-hidden">
                {/* Desktop Sessions Sidebar */}
                <aside className="hidden md:block w-[252px] flex-shrink-0">
                    <ChatSidebar sessionId={sessionId} onNewChat={handleNewChat} />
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
                            <ChatSidebar sessionId={sessionId} onCloseMobile={() => setIsMobileSidebarOpen(false)} onNewChat={handleNewChat} />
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
                                onClick={() => setIsPromptLibraryOpen(true)}
                                className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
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
                        <button
                            type="button"
                            aria-label="Open prompt library"
                            onClick={() => setIsPromptLibraryOpen(true)}
                            className="topbar-btn p-2 -mr-2"
                        >
                            <Book className="w-5 h-5" aria-hidden="true" />
                        </button>
                    </header>

                    <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                        <AiChat
                            key={resetKey}
                            sessionId={sessionId}
                            initialPrompt={queuedPrompt}
                            autoSend={Boolean(queuedPrompt)}
                            onOpenSettings={() => setIsAiSettingsOpen(true)}
                            isPromptLibraryOpen={isPromptLibraryOpen}
                            onClosePromptLibrary={() => setIsPromptLibraryOpen(false)}
                            onOpenPromptLibrary={() => setIsPromptLibraryOpen(true)}
                        />
                    </div>
                </div>

                {/* Right Live Athlete Context Rail (Desktop XL) */}
                <CoachContextRail
                    onSelectPrompt={handlePlaybookPrompt}
                    className="hidden xl:flex w-[288px] flex-shrink-0"
                />
            </div>

            <AiSettingsModal
                isOpen={isAiSettingsOpen}
                onClose={() => setIsAiSettingsOpen(false)}
            />
        </div>
    );
}

export default function ChatPage() {
    return (
        <Suspense fallback={<div className="flex h-screen items-center justify-center bg-background text-foreground-muted">Loading coach...</div>}>
            <ChatContent />
        </Suspense>
    );
}
