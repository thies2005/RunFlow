'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { X, Sparkles, Minus, Maximize2 } from 'lucide-react';
import AiChat from '@/components/AiChat';

export interface CoachDrawerRequest {
    activityId?: string;
    initialPrompt?: string;
    prompt?: string;
    contextType?: string;
    autoSend?: boolean;
    title?: string;
}

interface CoachDrawerContextValue {
    isOpen: boolean;
    isMinimized: boolean;
    openCoach: (_req?: CoachDrawerRequest) => void;
    closeCoach: () => void;
    minimizeCoach: () => void;
    restoreCoach: () => void;
}

const CoachDrawerContext = createContext<CoachDrawerContextValue>({
    isOpen: false,
    isMinimized: false,
    openCoach: () => {},
    closeCoach: () => {},
    minimizeCoach: () => {},
    restoreCoach: () => {},
});

export function useCoachDrawer() {
    return useContext(CoachDrawerContext);
}

export function CoachDrawerProvider({ children }: { children: React.ReactNode }) {
    const [isOpen, setIsOpen] = useState(false);
    const [isMinimized, setIsMinimized] = useState(false);
    const [request, setRequest] = useState<CoachDrawerRequest>({});
    const [requestNonce, setRequestNonce] = useState(0);

    const openCoach = useCallback((req?: CoachDrawerRequest) => {
        if (req && Object.keys(req).length > 0) {
            setRequest(req);
            setRequestNonce((n) => n + 1);
        }
        setIsOpen(true);
        setIsMinimized(false);
    }, []);

    const closeCoach = useCallback(() => {
        setIsOpen(false);
        setRequest({});
        setIsMinimized(false);
    }, []);

    const minimizeCoach = useCallback(() => {
        setIsMinimized(true);
    }, []);

    const restoreCoach = useCallback(() => {
        setIsOpen(true);
        setIsMinimized(false);
    }, []);

    // Close on Escape (only when expanded)
    useEffect(() => {
        if (!isOpen || isMinimized) return;
        const onKey = (e: KeyboardEvent) => {
            if (!e.defaultPrevented && !e.isComposing && e.key === 'Escape') closeCoach();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen, isMinimized, closeCoach]);

    // Lock body scroll on mobile while drawer is expanded
    useEffect(() => {
        if (!isOpen || isMinimized) return;
        const prev = document.body.style.overflow;
        if (window.innerWidth < 768) {
            document.body.style.overflow = 'hidden';
        }
        return () => {
            document.body.style.overflow = prev;
        };
    }, [isOpen, isMinimized]);

    const expanded = isOpen && !isMinimized;

    return (
        <CoachDrawerContext.Provider
            value={{ isOpen, isMinimized, openCoach, closeCoach, minimizeCoach, restoreCoach }}
        >
            {children}

            {isOpen && (
                <>
                    {/* Backdrop only when expanded */}
                    {expanded && (
                        <div
                            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] transition-opacity"
                            onClick={minimizeCoach}
                            aria-hidden="true"
                        />
                    )}

                    {/* Slide-over drawer kept mounted when minimized so chat & streaming state persist */}
                    <div
                        className={expanded ? 'fixed inset-0 z-50 flex justify-end pointer-events-none' : 'hidden'}
                        hidden={!expanded}
                        role="dialog"
                        aria-modal="true"
                        aria-label={request.title || 'AI Coach'}
                    >
                        <div
                            className="pointer-events-auto relative z-10 flex flex-col w-full max-w-lg h-full bg-background border-l border-glass-border shadow-2xl animate-in slide-in-from-right duration-200"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Drawer Header */}
                            <div className="flex items-center justify-between px-4 py-3 border-b border-glass-border bg-surface/80 backdrop-blur-md shrink-0">
                                <div className="flex items-center gap-2 min-w-0">
                                    <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-purple-500/20 to-indigo-500/20 border border-purple-500/30 flex items-center justify-center shrink-0">
                                        <Sparkles className="w-4 h-4 text-purple-400" />
                                    </div>
                                    <div className="min-w-0">
                                        <h2 className="text-sm font-semibold text-foreground truncate">
                                            {request.title || 'AI Coach'}
                                        </h2>
                                        {request.activityId && (
                                            <p className="text-[11px] text-foreground-muted truncate">
                                                Focused on selected activity
                                            </p>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1">
                                    <button
                                        type="button"
                                        onClick={minimizeCoach}
                                        className="p-1.5 rounded-lg text-foreground-muted hover:text-foreground hover:bg-surface-hover transition-colors"
                                        aria-label="Minimize AI Coach"
                                        title="Minimize (keeps chat open)"
                                    >
                                        <Minus className="w-4 h-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={closeCoach}
                                        className="p-1.5 rounded-lg text-foreground-muted hover:text-foreground hover:bg-surface-hover transition-colors"
                                        aria-label="Close AI Coach"
                                        title="Close"
                                    >
                                        <X className="w-4 h-4" />
                                    </button>
                                </div>
                            </div>

                            {/* Chat Body */}
                            <div className="flex-1 min-h-0 overflow-hidden">
                                <AiChat
                                    key={requestNonce}
                                    activityId={request.activityId}
                                    initialPrompt={request.initialPrompt ?? request.prompt}
                                    contextType={request.contextType}
                                    autoSend={request.autoSend}
                                    mode="drawer"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Minimized floating pill */}
                    {isMinimized && (
                        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-1.5 rounded-full border border-purple-500/35 bg-surface/95 backdrop-blur-md shadow-xl px-3 py-2">
                            <button
                                type="button"
                                onClick={restoreCoach}
                                className="flex items-center gap-2 text-xs font-semibold text-foreground hover:text-purple-400 transition-colors"
                                aria-label="Reopen AI Coach"
                            >
                                <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                                <span>{request.title || 'AI Coach'}</span>
                                <Maximize2 className="w-3 h-3 text-foreground-muted" />
                            </button>
                            <button
                                type="button"
                                onClick={closeCoach}
                                className="ml-1 p-1 rounded-full text-foreground-muted hover:text-foreground hover:bg-surface-hover transition-colors"
                                aria-label="Close AI Coach"
                                title="Close"
                            >
                                <X className="w-3 h-3" />
                            </button>
                        </div>
                    )}
                </>
            )}
        </CoachDrawerContext.Provider>
    );
}
