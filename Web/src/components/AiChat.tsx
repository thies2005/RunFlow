'use client';

import { athleteRead } from '@/lib/activities/account';
import { useState, useRef, useEffect, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, MessageSquare, Square, Loader2, AlertCircle, Settings2, Book, Plus, Camera, Menu, SquarePen, X, Zap, Brain, ChevronDown, ChevronRight, GitCompare, Check, Wrench } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import DOMPurify from 'dompurify';
import PromptLibrary from './PromptLibrary';
import ProactiveRunWidget from './chat/ProactiveRunWidget';
import ProactiveCalorieSnapWidget from './chat/ProactiveCalorieSnapWidget';
import MacroLoggedWidget from './chat/MacroLoggedWidget';
import WaterLoggedWidget from './chat/WaterLoggedWidget';
import TimelineNode from './chat/TimelineNode';
import { FoodScannerModal, type ScanResult } from './views/FoodScannerModal';
import { FoodScanResultView } from './views/FoodScanResultView';
import type { CoachVisualCardData } from './chat/CoachVisualCards';

const CoachVisualCards = dynamic(() => import('./chat/CoachVisualCards'), { ssr: false });

interface AiChatProps {
    activityId?: string;
    sessionId?: string;
    mode?: 'page' | 'drawer';
    initialPrompt?: string;
    autoSend?: boolean;
    contextType?: string;
    onOpenSettings?: () => void;
    isPromptLibraryOpen?: boolean;
    onClosePromptLibrary?: () => void;
    onOpenPromptLibrary?: () => void;
    hideInputActions?: boolean;
    onOpenHistory?: () => void;
    onNewChat?: () => void;
    telemetrySummary?: {
        ctl?: number;
        atl?: number;
        tsb?: number;
        vdot?: number;
        goalName?: string;
        daysToRace?: number | null;
    } | null;
}

interface ToolStatusItem {
    id: string;
    name: string;
    label: string;
    status: 'running' | 'done' | 'error';
}

interface AvailableModelOption {
    id: string;
    label: string;
    providerType: string;
    supportsReasoning: boolean;
    tierHint: 'fast' | 'deep' | 'balanced';
}

interface PickerActivity {
    id: string;
    name: string;
    type: string;
    startDate: string;
    distance: number;
}

interface ChatMessage {
    role: 'user' | 'assistant';
    content: string;
    thinking?: string;
    toolStatuses?: ToolStatusItem[];
    cards?: CoachVisualCardData[];
    metadata?: { cards?: CoachVisualCardData[]; confirmedWidgets?: string[] } | null;
}

const getLocalDateString = (): string => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
};

// Helper to separate reasoning from response
const cleanContent = (content: string) => {
    // Remove complete think blocks
    let cleaned = content.replace(/<think>[\s\S]*?<\/think>/g, '');

    // Handle incomplete think block at the end (streaming)
    // If we have an open <think> that isn't closed, we should hide everything after it
    const openThinkIndex = cleaned.indexOf('<think>');
    if (openThinkIndex !== -1) {
        cleaned = cleaned.slice(0, openThinkIndex);
    }

    return cleaned;
};

// Helper to parse streamed meal log data safely
const parseMealLoggedData = (content: string): { mealName: string; calories: number; protein: number; carbs: number; fats: number; items?: Array<{ name: string; calories: number; estimatedGrams?: number }> } | null => {
    try {
        // Primary: match both "<!-- MEAL_LOGGED_WIDGET: {...} -->" (new format with colon)
        // and legacy "<!-- MEAL_LOGGED_WIDGET {...} -->" (old format with space)
        const match = content.match(/<!-- MEAL_LOGGED_WIDGET[:\s]\s*([\s\S]*?)\s*-->/);
        if (match && match[1]) {
            const data = JSON.parse(match[1]);
            // Support both 'name' (new backend) and 'mealName' (legacy) fields
            const mealName = data.mealName || data.name;
            if (mealName && typeof data.calories === 'number') {
                return {
                    mealName,
                    calories: data.calories,
                    protein: data.protein ?? 0,
                    carbs: data.carbs ?? 0,
                    fats: data.fats ?? data.fat ?? 0,
                    items: data.items,
                };
            }
        }

    } catch {
        // Stream might be incomplete, return null and wait for more data
        return null;
    }
    return null;
};

// Helper to parse water logged data
const parseWaterLoggedData = (content: string): { amount: number } | null => {
    try {
        const match = content.match(/<!-- WATER_LOGGED_WIDGET[:\s]\s*([\s\S]*?)\s*-->/);
        if (match && match[1]) {
            const data = JSON.parse(match[1]);
            if (typeof data.amount === 'number') {
                return { amount: data.amount };
            }
        }
    } catch {
        return null;
    }
    return null;
};

// Strip widget comment tags from content for clean markdown rendering
const stripWidgetComments = (content: string): string => {
    return content
        .replace(/<!-- MEAL_LOGGED_WIDGET[:\s][\s\S]*?-->/g, '')
        .replace(/<!-- WATER_LOGGED_WIDGET[:\s][\s\S]*?-->/g, '')
        .trim();
};

const stripErrorPrefix = (message: string): string =>
    message.replace(/^(?:[A-Za-z]*Error:\s*)+/i, '').trim();

const parseRetryAfterSeconds = (rawRetryAfter: unknown, headerValue?: string | null): number | undefined => {
    const candidate = typeof rawRetryAfter === 'number'
        ? rawRetryAfter
        : typeof rawRetryAfter === 'string' && rawRetryAfter.trim()
            ? Number(rawRetryAfter)
            : headerValue && headerValue.trim()
                ? Number(headerValue)
                : NaN;
    if (Number.isFinite(candidate) && candidate > 0) {
        return Math.ceil(candidate);
    }
    return undefined;
};

const formatAiErrorMessage = (
    rawMessage: unknown,
    fallback: string,
    retryAfterSeconds?: number
): string => {
    const cleaned = typeof rawMessage === 'string' ? stripErrorPrefix(rawMessage) : '';
    const base = cleaned || fallback;
    if (retryAfterSeconds && retryAfterSeconds > 0 && !/\b\d+\s*s(?:ec(?:ond)?s?)?\b/i.test(base)) {
        const suffix = /[.!?]$/.test(base) ? ` Try again in ${retryAfterSeconds}s.` : ` (Try again in ${retryAfterSeconds}s)`;
        return `${base}${suffix}`;
    }
    return base;
};

import ErrorBoundary from '@/components/ErrorBoundary';

function AiChatInner({ activityId, sessionId, mode = 'page', initialPrompt, autoSend = false, onOpenSettings, isPromptLibraryOpen, onClosePromptLibrary, onOpenPromptLibrary, hideInputActions = false, onOpenHistory, onNewChat, telemetrySummary = null }: AiChatProps) {
    const router = useRouter();
    const queryClient = useQueryClient();
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [input, setInput] = useState(!autoSend && initialPrompt ? initialPrompt : '');
    const [isStreaming, setIsStreaming] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isPromptLibraryOpenLocal, setIsPromptLibraryOpenLocal] = useState(false);
    const [showFoodScanner, setShowFoodScanner] = useState(false);
    const [scanResult, setScanResult] = useState<ScanResult | null>(null);
    const [showPlusMenu, setShowPlusMenu] = useState(false);
    const [chatMode, setChatMode] = useState<'fast' | 'deep'>('fast');
    const [selectedModel, setSelectedModel] = useState<string>('');
    const [attachedWorkouts, setAttachedWorkouts] = useState<PickerActivity[]>([]);
    const [showWorkoutPicker, setShowWorkoutPicker] = useState(false);
    const [expandedThinking, setExpandedThinking] = useState<Record<number, boolean>>({});

    useEffect(() => {
        try {
            const saved = window.localStorage.getItem('runflow_ai_chat_mode');
            if (saved === 'deep') setChatMode('deep');
        } catch {
            // Ignore storage errors in restricted environments
        }
    }, []);

    const handleModeChange = (nextMode: 'fast' | 'deep') => {
        setChatMode(nextMode);
        try {
            window.localStorage.setItem('runflow_ai_chat_mode', nextMode);
        } catch {
            // Ignore storage errors
        }
    };

    const isLibraryOpen = isPromptLibraryOpen !== undefined ? isPromptLibraryOpen : isPromptLibraryOpenLocal;
    const closeLibrary = onClosePromptLibrary || (() => setIsPromptLibraryOpenLocal(false));
    const openLibrary = onOpenPromptLibrary || (() => setIsPromptLibraryOpenLocal(true));

    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const isNearBottomRef = useRef(true);
    const abortControllerRef = useRef<AbortController | null>(null);
    const autoSentRef = useRef(false);

    const { data: session } = useSession();
    const retryRef = useRef<{ body: string; message: string; start: number } | null>(null);
    const activeSessionIdRef = useRef<string | undefined>(sessionId);

    // Reset state (and abort any in-flight stream) whenever the user navigates to a different session or New Chat
    useEffect(() => {
        if (sessionId !== activeSessionIdRef.current) {
            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
                abortControllerRef.current = null;
            }
            activeSessionIdRef.current = sessionId;
            retryRef.current = null;
            setMessages([]);
            setError(null);
            setAttachedWorkouts([]);
            setExpandedThinking({});
            setIsStreaming(false);
        }
    }, [sessionId]);

    // Cleanup: Abort only on unmount (manual aborts are handled in send/newChat)
    useEffect(() => {
        return () => {
            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
            }
        };
    }, []);

    // Check if AI is enabled
    const { data: settingsData, isLoading: settingsLoading, isError: settingsError } = useQuery({
        queryKey: ['ai-settings'],
        queryFn: async () => {
            const res = await fetch('/api/ai/settings');
            if (!res.ok) throw new Error('Failed to fetch settings');
            return res.json();
        },
    });

    // Fetch Chat History
    const { data: historyData, isLoading: historyLoading } = useQuery({
        queryKey: ['chat-history', activityId, sessionId, session?.user?.id],
        staleTime: 0,
        queryFn: async () => {
            const params = new URLSearchParams();
            if (activityId) params.append('activityId', activityId);
            if (sessionId) params.append('sessionId', sessionId);

            const res = await fetch(`/api/ai/chat/history?${params.toString()}`);
            if (!res.ok) throw new Error('Failed to fetch history');
            return res.json();
        },
        enabled: !!settingsData && (!!sessionId || !!activityId),
    });

    // A cached conversation may have been approved or undone in another tab.
    // Update just the receipts, preserving any local or interrupted response.
    const proposals = useMemo(() => {
        const latest = new Map<string, CoachVisualCardData>();
        for (const message of (historyData?.messages ?? []) as ChatMessage[]) {
            if (message.role !== 'assistant') continue;
            for (const card of message.metadata?.cards ?? []) {
                if (card.type === 'plan_change_proposal' && typeof card.data?.proposalHash === 'string' && card.data.receiptId) {
                    latest.set(card.data.proposalHash, card);
                }
            }
        }
        return latest;
    }, [historyData]);

    // Load history into messages on initial load or session switch; never overwrite active/aborted local stream messages
    useEffect(() => {
        if (!historyData?.messages || isStreaming) return;
        const isSessionSwitch = activeSessionIdRef.current !== sessionId;
        setMessages((prev) => {
            if (isSessionSwitch || prev.length === 0) {
                return historyData.messages;
            }
            return prev;
        });
        activeSessionIdRef.current = sessionId;
    }, [historyData, isStreaming, sessionId]);

    const adminAllowed = settingsData?.settings?.adminAllowed;
    const aiEnabled = settingsData?.settings?.aiEnabled;

    // Permission checks & available models
    const accessActivityLogs = settingsData?.settings?.accessActivityLogs;
    const accessActivityHistory = settingsData?.settings?.accessActivityHistory;
    const accessNutritionLogs = settingsData?.settings?.accessNutritionLogs;
    const availableModels: AvailableModelOption[] = useMemo(
        () => (Array.isArray(settingsData?.availableModels) ? settingsData.availableModels : []),
        [settingsData?.availableModels]
    );
    const modeDefaults: { fast?: string | null; deep?: string | null } = settingsData?.modeDefaults ?? {};

    // Clear stale selectedModel if tier/BYOK settings change
    useEffect(() => {
        if (selectedModel && !availableModels.some((m) => m.id === selectedModel)) {
            setSelectedModel('');
        }
    }, [selectedModel, availableModels]);

    const { data: pickerActivities = [], isLoading: pickerLoading } = useQuery({
        queryKey: ['chat-picker-activities', session?.user?.id],
        queryFn: async () => {
            const res = await fetch('/api/activities?limit=20', athleteRead(session?.user?.id));
            if (!res.ok) return [];
            const json = await res.json();
            return Array.isArray(json.activities) ? (json.activities as PickerActivity[]) : [];
        },
        enabled: showWorkoutPicker && Boolean(accessActivityHistory || accessActivityLogs),
        staleTime: 2 * 60 * 1000,
    });

    const toggleAttachedWorkout = (act: PickerActivity) => {
        setAttachedWorkouts((prev) => {
            const exists = prev.some((w) => w.id === act.id);
            if (exists) return prev.filter((w) => w.id !== act.id);
            if (prev.length >= 2) return [prev[1], act];
            return [...prev, act];
        });
    };

    // --- PROACTIVE WIDGET DATA FETCHING ---
    const { data: recentActivity } = useQuery({
        queryKey: ['proactiveActivity', accessActivityLogs, session?.user?.id],
        queryFn: async () => {
            if (!accessActivityLogs) return null;
            const res = await fetch('/api/activities?limit=5', athleteRead(session?.user?.id));
            if (!res.ok) return null;
            const data = await res.json();
            if (data.activities && data.activities.length > 0) {
                const mostRecent = data.activities[0];
                const activityDate = new Date(mostRecent.startDate);
                const today = new Date();
                if (
                    activityDate.getDate() === today.getDate() &&
                    activityDate.getMonth() === today.getMonth() &&
                    activityDate.getFullYear() === today.getFullYear()
                ) {
                    return mostRecent;
                }
            }
            return null;
        },
        enabled: accessActivityLogs,
        staleTime: 5 * 60 * 1000,
        refetchInterval: 5 * 60 * 1000,
    });

    const { data: nutritionTargetData } = useQuery({
        queryKey: ['proactiveNutrition', accessNutritionLogs, session?.user?.id],
        queryFn: async () => {
            if (!accessNutritionLogs) return null;
            const targetRes = await fetch('/api/health/nutrition/target');
            if (!targetRes.ok) return null;
            const target = await targetRes.json();
            const historyRes = await fetch('/api/health/nutrition/log/history');
            let consumed = 0;
            if (historyRes.ok) {
                const historyData = await historyRes.json();
                const todayStr = getLocalDateString();
                const todayLogs = Array.isArray(historyData?.[todayStr]) ? historyData[todayStr] : [];
                consumed = todayLogs.reduce((acc: number, log: { calories?: number }) => acc + (log.calories || 0), 0);
            }
            if (target) {
                return {
                    ...target,
                    remainingCalories: Math.max(0, target.dailyCalories - consumed),
                };
            }
            return null;
        },
        enabled: accessNutritionLogs,
        staleTime: 5 * 60 * 1000,
        refetchInterval: 5 * 60 * 1000,
    });
    // --------------------------------------

    const handleScroll = () => {
        const el = scrollContainerRef.current;
        if (!el) return;
        isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    };

    // Keep pinned to bottom via instant scrollTop only while near the bottom
    useEffect(() => {
        const el = scrollContainerRef.current;
        if (el && isNearBottomRef.current) {
            el.scrollTop = el.scrollHeight;
        }
    }, [messages, isStreaming]);

    const handleStop = () => {
        abortControllerRef.current?.abort();
    };

    const handleSend = async (e?: React.FormEvent | React.MouseEvent | null, overrideText?: string, retry = false) => {
        if (e) e.preventDefault();

        const previous = retry ? retryRef.current : null;
        const userMessage = previous?.message ?? (overrideText || input).trim();
        if (!userMessage || isStreaming || abortControllerRef.current) return;

        const workoutsToSend = attachedWorkouts;
        isNearBottomRef.current = true;
        if (!previous) {
            setInput('');
            setAttachedWorkouts([]);
        }
        setError(null);
        setShowWorkoutPicker(false);
        setMessages((prev) => [...(previous ? prev.slice(0, previous.start) : prev), { role: 'user', content: userMessage }]);
        setIsStreaming(true);

        const controller = new AbortController();
        abortControllerRef.current = controller;
        let resolvedSessionId = sessionId ?? activeSessionIdRef.current;

        const markToolsStopped = (prev: ChatMessage[]) => {
            const last = prev[prev.length - 1];
            if (last?.role === 'assistant' && !last.content && !last.thinking && !(last.cards && last.cards.length > 0)) {
                return prev.slice(0, -1);
            }
            if (last?.role === 'assistant' && last.toolStatuses?.some((t) => t.status === 'running')) {
                const updated = [...prev];
                updated[updated.length - 1] = {
                    ...last,
                    toolStatuses: last.toolStatuses.map((t) => (t.status === 'running' ? { ...t, status: 'error' as const } : t)),
                };
                return updated;
            }
            return prev;
        };

        try {
            const effectiveModelOverride =
                (selectedModel && availableModels.some((m) => m.id === selectedModel) ? selectedModel : '') ||
                modeDefaults[chatMode] ||
                undefined;
            const body = previous?.body ?? JSON.stringify({
                message: userMessage,
                activityId,
                activityIds: workoutsToSend.length > 0 ? workoutsToSend.map((w) => w.id) : undefined,
                sessionId: resolvedSessionId,
                clientLocalDate: getLocalDateString(),
                mode: chatMode,
                modelOverride: effectiveModelOverride,
                ...(session?.user?.id && { requestId: crypto.randomUUID(), athleteId: session.user.id }),
            });
            retryRef.current = previous ?? (session?.user?.id ? { body, message: userMessage, start: messages.length } : null);
            const response = await fetch('/api/ai/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                signal: controller.signal,
            });

            if (!response.ok) {
                let errorData: { error?: unknown; message?: unknown; retryAfterSeconds?: unknown; retryAfter?: unknown } | null = null;
                if (typeof response.text === 'function') {
                    const rawBody = await response.text().catch(() => '');
                    if (rawBody) {
                        try {
                            errorData = JSON.parse(rawBody);
                        } catch {
                            errorData = null;
                        }
                    }
                } else if (typeof response.json === 'function') {
                    errorData = await response.json().catch(() => null);
                }
                const retryAfter = parseRetryAfterSeconds(
                    errorData?.retryAfterSeconds ?? errorData?.retryAfter,
                    response.headers?.get?.('retry-after')
                );
                const message = formatAiErrorMessage(
                    errorData?.error ?? errorData?.message,
                    `Failed to send message (${response.status})`,
                    retryAfter
                );
                throw new Error(message);
            }

            if (controller.signal.aborted) return;
            setMessages((prev) => [...prev, { role: 'assistant', content: '' }]);

            const reader = response.body?.getReader();
            if (!reader) throw new Error('No response body');

            const decoder = new TextDecoder();
            let receivedDone = false;
            let buffer = '';

            const processSseLine = (line: string) => {
                const trimmed = line.trim();
                if (trimmed === 'data: [DONE]') {
                    receivedDone = true;
                    return;
                }
                if (!trimmed || !trimmed.startsWith('data: ')) return;

                try {
                    const json = JSON.parse(trimmed.slice(6));

                    // Handle new session creation
                    if (json.sessionId && !controller.signal.aborted && activeSessionIdRef.current !== json.sessionId) {
                        activeSessionIdRef.current = json.sessionId;
                        resolvedSessionId = json.sessionId;
                        if (mode === 'page') {
                            router.replace(`/chat?sessionId=${json.sessionId}`, { scroll: false });
                        }
                        queryClient.invalidateQueries({ queryKey: ['chat-sessions'] });
                    }

                    if (json.thinking) {
                        setMessages((prev) => {
                            const updated = [...prev];
                            const lastIdx = updated.length - 1;
                            const lastMsg = updated[lastIdx];
                            if (lastMsg?.role === 'assistant') {
                                updated[lastIdx] = {
                                    ...lastMsg,
                                    thinking: (lastMsg.thinking || '') + json.thinking,
                                };
                            }
                            return updated;
                        });
                    }
                    if (json.toolStatus) {
                        const ts = json.toolStatus as ToolStatusItem;
                        setMessages((prev) => {
                            const updated = [...prev];
                            const lastIdx = updated.length - 1;
                            const lastMsg = updated[lastIdx];
                            if (lastMsg?.role === 'assistant') {
                                const existing = lastMsg.toolStatuses || [];
                                const matchIdx = existing.findIndex((t) => t.id === ts.id);
                                const nextStatuses =
                                    matchIdx >= 0
                                        ? existing.map((t, idx) => (idx === matchIdx ? ts : t))
                                        : [...existing, ts];
                                updated[lastIdx] = { ...lastMsg, toolStatuses: nextStatuses };
                            }
                            return updated;
                        });
                    }
                    if (Array.isArray(json.confirmedWidgets)) {
                        if (json.confirmedWidgets.length) {
                            queryClient.invalidateQueries({ queryKey: ['daily-health'] });
                            queryClient.invalidateQueries({ queryKey: ['proactiveNutrition'] });
                        }
                        setMessages((prev) => {
                            const last = prev[prev.length - 1];
                            if (last?.role !== 'assistant') return prev;
                            return [...prev.slice(0, -1), {
                                ...last, metadata: { ...last.metadata, confirmedWidgets: json.confirmedWidgets },
                            }];
                        });
                    }
                    if (json.card) {
                        const card = json.card as CoachVisualCardData;
                        setMessages((prev) => {
                            const updated = [...prev];
                            const lastIdx = updated.length - 1;
                            const lastMsg = updated[lastIdx];
                            if (lastMsg?.role === 'assistant') {
                                updated[lastIdx] = {
                                    ...lastMsg,
                                    cards: [...(lastMsg.cards || []), card],
                                };
                            }
                            return updated;
                        });
                    }
                    if (json.token) {
                        setMessages((prev) => {
                            const updated = [...prev];
                            const lastIdx = updated.length - 1;
                            const lastMsg = updated[lastIdx];
                            if (lastMsg?.role === 'assistant') {
                                updated[lastIdx] = {
                                    ...lastMsg,
                                    content: lastMsg.content + json.token,
                                };
                            }
                            return updated;
                        });
                    }
                    if (json.error) {
                        const retryAfter = parseRetryAfterSeconds(json.retryAfterSeconds ?? json.retryAfter);
                        throw new Error(
                            formatAiErrorMessage(json.error, 'AI response failed. Please try again.', retryAfter)
                        );
                    }
                } catch (e) {
                    // Re-throw intentional errors (from json.error above)
                    // Only swallow JSON parse errors from malformed SSE lines
                    if (e instanceof SyntaxError) {
                        console.warn('[AI CHAT] Malformed SSE line:', trimmed);
                    } else {
                        throw e;
                    }
                }
            };

            while (true) {
                const { done, value } = await reader.read();
                if (controller.signal.aborted) throw new DOMException('Stopped', 'AbortError');
                if (done) {
                    buffer += decoder.decode();
                    if (buffer.trim()) {
                        for (const line of buffer.split('\n')) {
                            processSseLine(line);
                        }
                    }
                    break;
                }

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    processSseLine(line);
                }
            }

            setMessages(markToolsStopped);

            if (!receivedDone) {
                setError('The response was interrupted. Check your history and any logged items before retrying.');
            } else {
                retryRef.current = null;
            }
            if (resolvedSessionId) {
                queryClient.invalidateQueries({ queryKey: ['chat-history', activityId, resolvedSessionId] });
            }
        } catch (err) {
            if (abortControllerRef.current !== controller) return;
            if ((err as Error).name === 'AbortError') {
                retryRef.current = null;
                setMessages(markToolsStopped);
                return;
            }
            setError(formatAiErrorMessage((err as Error)?.message, 'Failed to send message'));
            setMessages(markToolsStopped);
        } finally {
            if (abortControllerRef.current === controller) {
                setIsStreaming(false);
                abortControllerRef.current = null;
            }
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const handleSendRef = useRef(handleSend);
    handleSendRef.current = handleSend;

    useEffect(() => {
        const waitingForHistory = Boolean((sessionId || activityId) && historyLoading);
        if (
            autoSend &&
            initialPrompt &&
            !autoSentRef.current &&
            !settingsLoading &&
            !waitingForHistory &&
            aiEnabled &&
            adminAllowed !== false
        ) {
            autoSentRef.current = true;
            void handleSendRef.current(null, initialPrompt);
        }
    }, [autoSend, initialPrompt, settingsLoading, sessionId, activityId, historyLoading, aiEnabled, adminAllowed]);

    if (settingsError) {
        return <p role="alert" className="p-4 text-sm text-negative">Unable to load AI access settings. Please try again later.</p>;
    }

    // Full chat view (shared across page and drawer modes)
    if (settingsLoading || (historyLoading && aiEnabled && messages.length === 0)) {
        return (
            <div className="flex-1 flex items-center justify-center">
                <Loader2 className="w-8 h-8 text-accent-orange animate-spin" />
            </div>
        );
    }

    if (!aiEnabled || adminAllowed === false) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center p-6">
                <div className="glass-card border-l-[3px] border-l-[var(--accent-cobalt)] max-w-md w-full p-6 text-left">
                    <div className="flex items-center gap-2.5 mb-2">
                        <MessageSquare className="w-5 h-5 text-[var(--accent-cobalt)] shrink-0" aria-hidden="true" />
                        <h2 className="text-base font-semibold text-foreground">
                            {adminAllowed ? 'Configure AI coaching' : 'AI coaching access pending'}
                        </h2>
                    </div>
                    <p className="text-sm text-foreground-muted mb-5 leading-relaxed">
                        {adminAllowed
                            ? 'Connect your preferred provider to analyze workouts, adjust training load, and plan race fueling using your live telemetry.'
                            : 'AI coaching requires administrator approval for this account. Review your access status or request enablement below.'}
                    </p>
                    <button
                        type="button"
                        onClick={onOpenSettings}
                        className="btn-primary px-4 py-2.5 text-sm inline-flex items-center gap-2"
                    >
                        <Settings2 className="w-4 h-4" aria-hidden="true" />
                        {adminAllowed ? 'Set up AI coaching' : 'View AI access'}
                    </button>
                </div>

                {telemetrySummary && (
                    <div className="glass-card p-4 mt-4 max-w-md w-full text-xs space-y-2">
                        <p className="font-semibold text-foreground">Live telemetry snapshot</p>
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 font-mono tabular-nums text-foreground-muted">
                            <div className="whitespace-nowrap">
                                CTL / ATL / TSB:{' '}
                                <span className="text-foreground font-medium whitespace-nowrap">
                                    {typeof telemetrySummary.ctl === 'number' ? Math.round(telemetrySummary.ctl) : '—'} /{' '}
                                    {typeof telemetrySummary.atl === 'number' ? Math.round(telemetrySummary.atl) : '—'} /{' '}
                                    {typeof telemetrySummary.tsb === 'number'
                                        ? `${telemetrySummary.tsb > 0 ? '+' : ''}${Math.round(telemetrySummary.tsb)}`
                                        : '—'}
                                </span>
                            </div>
                            <div>
                                VDOT:{' '}
                                <span className="text-foreground font-medium">
                                    {typeof telemetrySummary.vdot === 'number' && telemetrySummary.vdot > 0
                                        ? telemetrySummary.vdot.toFixed(1)
                                        : '—'}
                                </span>
                            </div>
                        </div>
                        {telemetrySummary.goalName && (
                            <p className="text-foreground-muted">
                                Active goal:{' '}
                                <span className="text-foreground font-medium">{telemetrySummary.goalName}</span>
                                {typeof telemetrySummary.daysToRace === 'number' && telemetrySummary.daysToRace >= 0
                                    ? ` (${telemetrySummary.daysToRace}d)`
                                    : ''}
                            </p>
                        )}
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="flex-1 flex flex-col relative min-h-0">
            <PromptLibrary
                isOpen={isLibraryOpen}
                onClose={closeLibrary}
                onSelectPrompt={(text) => setInput(text)}
            />

            {/* Chat Messages */}
            <div
                ref={scrollContainerRef}
                onScroll={handleScroll}
                className={`flex-1 overflow-y-auto overscroll-y-contain p-4 space-y-4 min-h-0 ${messages.length === 0 ? 'flex flex-col justify-center' : ''}`}
                style={{ touchAction: 'pan-y', WebkitOverflowScrolling: 'touch' }}
            >
                <div className="max-w-5xl mx-auto w-full">
                    {messages.length === 0 ? (
                        <div className="flex flex-col p-4 sm:p-6">
                            <div className="mb-6 text-left border-b border-line pb-5">
                                <h2 className="text-lg font-semibold text-foreground tracking-tight">
                                    Start a coaching review
                                </h2>
                                <p className="text-xs sm:text-sm text-foreground-muted mt-1 max-w-xl">
                                    Ask about recent sessions, CTL/ATL load balance, race pacing, or log a post-workout meal.
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-4">
                                    {[
                                        {
                                            title: 'Workout analysis',
                                            desc: 'Pacing, HR drift & aerobic efficiency',
                                            prompt: 'Analyze my most recent workout',
                                        },
                                        {
                                            title: 'Training load check',
                                            desc: 'Weekly volume, CTL/ATL & fatigue risk',
                                            prompt: 'How is my training load this week?',
                                        },
                                        {
                                            title: 'Race pacing & taper',
                                            desc: 'Target splits from VDOT & shape',
                                            prompt: 'Build a pacing strategy for my active race goal',
                                        },
                                        {
                                            title: 'Post-run fueling',
                                            desc: 'Log a meal or review daily macros',
                                            prompt: 'Log a post-run meal',
                                        },
                                    ].map((item) => (
                                        <button
                                            key={item.title}
                                            type="button"
                                            onClick={() => handleSend(null, item.prompt)}
                                            className="glass-card glass-card-hover px-3.5 py-3 text-left transition-colors cursor-pointer"
                                        >
                                            <p className="text-xs sm:text-sm font-semibold text-foreground">{item.title}</p>
                                            <p className="text-xs text-foreground-muted mt-0.5">{item.desc}</p>
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Contextual Suggestions Timeline */}
                            {mode === 'page' && (accessActivityLogs || accessNutritionLogs) && (recentActivity || nutritionTargetData) && (
                                <div className="mb-8 max-w-2xl">
                                    {accessActivityLogs && recentActivity && (
                                        <TimelineNode dotColor="timeline-dot-blue" lineColor="var(--glass-border)">
                                            <p className="text-xs font-bold text-accent-blue mb-3">You Just Finished</p>
                                            <ProactiveRunWidget activity={recentActivity} onAutoFillChat={(text) => handleSend(null, text)} />
                                        </TimelineNode>
                                    )}

                                    {accessNutritionLogs && nutritionTargetData && (
                                        <TimelineNode dotColor="timeline-dot-gray" lineColor="var(--glass-border)">
                                            <p className="text-xs font-bold text-foreground-muted mb-3">Post-Run Fuel</p>
                                            <ProactiveCalorieSnapWidget targetData={nutritionTargetData} onOpenScanner={() => setShowFoodScanner(true)} />
                                        </TimelineNode>
                                    )}
                                </div>
                            )}
                        </div>
                    ) : (
                        <>
                            {messages.map((msg, i) => {
                                const cleanedContent = cleanContent(msg.content);
                                const isThinking = isStreaming && i === messages.length - 1 && msg.role === 'assistant' && msg.content && !cleanedContent;
                                return (
                                    <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                                        <div className={`max-w-[85%] rounded-md px-4 py-3 ${msg.role === 'user' ? 'bg-[var(--primary-button-bg)] text-[var(--primary-button-fg)]' : 'glass-card text-foreground'}`}>
                                            <div className="text-sm sm:text-base leading-relaxed markdown-content">
                                                {isThinking ? (
                                                    <div className="flex items-center gap-2 text-foreground-muted italic">
                                                        <Loader2 className="w-3 h-3 animate-spin" />
                                                        <span>Thinking...</span>
                                                    </div>
                                                ) : (() => {
                                                    // A marker in prose alone cannot prove a diary write succeeded.
                                                    const confirmed = msg.role === 'assistant' ? msg.metadata?.confirmedWidgets ?? [] : [];
                                                    const displayContent = stripWidgetComments(cleanedContent);
                                                    const msgCards = (msg.cards?.length ? msg.cards : (msg.metadata?.cards ?? [])).map(card =>
                                                        card.type === 'plan_change_proposal' && typeof card.data?.proposalHash === 'string'
                                                            ? proposals.get(card.data.proposalHash) ?? card : card);
                                                    const runningTools = (msg.toolStatuses || []).filter((t) => t.status === 'running');
                                                    const doneTools = (msg.toolStatuses || []).filter((t) => t.status === 'done');
                                                    const isThinkingExpanded = expandedThinking[i] ?? (isStreaming && i === messages.length - 1 && !displayContent);
                                                    return (
                                                        <>
                                                            {msg.role === 'assistant' && (runningTools.length > 0 || doneTools.length > 0) && (
                                                                <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
                                                                    {runningTools.map((t) => (
                                                                        <span key={t.id} className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-background-tertiary border border-line text-foreground-muted">
                                                                            <Loader2 className="w-3 h-3 animate-spin text-accent-orange" />
                                                                            <span>{t.label}</span>
                                                                        </span>
                                                                    ))}
                                                                    {runningTools.length === 0 && doneTools.length > 0 && (
                                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-background-tertiary/70 border border-line/70 text-[11px] text-foreground-muted">
                                                                            <Wrench className="w-3 h-3 text-emerald-400" />
                                                                            <span>Used {doneTools.length} {doneTools.length === 1 ? 'tool' : 'tools'}</span>
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            )}
                                                            {msg.role === 'assistant' && msg.thinking && (
                                                                <div className="mb-2.5 rounded-md border border-line/80 bg-background-tertiary/60 text-xs">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setExpandedThinking((prev) => ({ ...prev, [i]: !isThinkingExpanded }))}
                                                                        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-left text-foreground-muted hover:text-foreground transition-colors"
                                                                    >
                                                                        {isThinkingExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                                                        <Brain className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" />
                                                                        <span className="font-medium">Coach reasoning</span>
                                                                    </button>
                                                                    {isThinkingExpanded && (
                                                                        <div className="px-3 pb-2.5 pt-1 text-foreground-muted whitespace-pre-wrap border-t border-line/60 max-h-60 overflow-y-auto font-mono text-[11px] leading-relaxed">
                                                                            {msg.thinking}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            )}
                                                            {msg.role === 'assistant' && msgCards.length > 0 && (
                                                                <CoachVisualCards cards={msgCards} />
                                                            )}
                                                            {displayContent && (
                                                                <ReactMarkdown
                                                                    remarkPlugins={[remarkGfm]}
                                                                    rehypePlugins={[rehypeSanitize]}
                                                                    components={{
                                                                        h1: ({ node: _node, ...props }) => <h1 className="text-lg font-bold mb-2 border-b border-line pb-1" {...props} />,
                                                                        h2: ({ node: _node, ...props }) => <h2 className="text-md font-bold mb-2" {...props} />,
                                                                        h3: ({ node: _node, ...props }) => <h3 className="text-sm font-bold mb-1" {...props} />,
                                                                        p: ({ node: _node, ...props }) => <p className="mb-3 last:mb-0 leading-relaxed" {...props} />,
                                                                        ul: ({ node: _node, ...props }) => <ul className="list-disc ml-5 mb-3 space-y-1" {...props} />,
                                                                        ol: ({ node: _node, ...props }) => <ol className="list-decimal ml-5 mb-3 space-y-1" {...props} />,
                                                                        li: ({ node: _node, ...props }) => <li className="pl-1" {...props} />,
                                                                        pre: ({ node: _node, ...props }) => <pre className="bg-background-tertiary p-3 rounded-md my-3 overflow-x-auto border border-line font-mono" {...props} />,
                                                                        code: ({ node: _node, ...props }) => <code className="bg-background-tertiary rounded-sm px-1.5 py-0.5 font-mono text-xs" {...props} />,
                                                                        table: ({ node: _node, ...props }) => <div className="overflow-x-auto my-4"><table className="min-w-full divide-y divide-line border border-line rounded-md" {...props} /></div>,
                                                                        thead: ({ node: _node, ...props }) => <thead className="bg-background-tertiary" {...props} />,
                                                                        th: ({ node: _node, ...props }) => <th className="px-3 py-2 text-left text-xs font-semibold text-foreground-muted" {...props} />,
                                                                        td: ({ node: _node, ...props }) => <td className="px-3 py-2 text-sm text-foreground-muted border-t border-line" {...props} />,
                                                                        blockquote: ({ node: _node, ...props }) => <blockquote className="border-l-4 border-line-strong pl-4 py-1 my-3 bg-background-tertiary italic" {...props} />,
                                                                        a: ({ node: _node, ...props }) => <a className="text-accent-blue hover:underline" target="_blank" rel="noopener noreferrer" {...props} />,
                                                                    }}
                                                                >
                                                                    {DOMPurify.sanitize(displayContent)}
                                                                </ReactMarkdown>
                                                            )}
                                                            {confirmed.map((marker, index) => {
                                                                const meal = parseMealLoggedData(marker);
                                                                if (meal) return <MacroLoggedWidget key={index} {...meal} onEditMacros={() => router.push('/health')} />;
                                                                const water = parseWaterLoggedData(marker);
                                                                return water && <WaterLoggedWidget key={index} {...water} />;
                                                            })}
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                            {isStreaming && i === messages.length - 1 && msg.role === 'assistant' && !msg.content && (
                                                <Loader2 className="w-4 h-4 animate-spin text-foreground-muted" />
                                            )}
                                            {isStreaming && i === messages.length - 1 && msg.role === 'assistant' && cleanedContent && (
                                                <span className="inline-block w-1 h-4 bg-accent-orange ml-1" />
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </>
                    )}
                </div>
            </div>

            {error && (
                <div className={mode === 'drawer' ? 'px-3 mb-2' : 'px-4 sm:px-0 mb-2'}>
                    <div
                        role="alert"
                        className="mx-auto p-3 bg-negative/10 border border-negative/30 rounded-md flex items-start justify-between gap-2 text-negative text-sm max-w-5xl w-full"
                    >
                        <div className="flex items-start gap-2 min-w-0">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                            <span className="break-words">{error}</span>
                            {retryRef.current && (
                                <button type="button" className="underline font-semibold shrink-0"
                                    onClick={() => handleSend(null, undefined, true)}>Retry</button>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => setError(null)}
                            aria-label="Dismiss error"
                            className="p-0.5 rounded-sm hover:bg-negative/20 transition-colors shrink-0"
                        >
                            <X className="w-4 h-4" aria-hidden="true" />
                        </button>
                    </div>
                </div>
            )}

            <div className={`z-20 mt-auto ${mode === 'drawer' ? 'pb-3 px-3' : 'pb-2 sm:pb-6 px-4 sm:px-0'}`}>
                <div className="max-w-5xl mx-auto space-y-1.5">
                    {attachedWorkouts.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 px-1">
                            {attachedWorkouts.map((w, idx) => (
                                <span
                                    key={w.id}
                                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-background-secondary border border-line text-xs text-foreground max-w-full"
                                >
                                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${idx === 0 ? 'bg-[var(--accent-orange)]' : 'bg-[var(--accent-cobalt)]'}`} />
                                    <span className="truncate max-w-[180px]">{w.name}</span>
                                    <span className="text-[11px] font-mono text-foreground-muted shrink-0">{(w.distance / 1000).toFixed(1)}km</span>
                                    <button
                                        type="button"
                                        onClick={() => toggleAttachedWorkout(w)}
                                        aria-label={`Remove ${w.name}`}
                                        className="text-foreground-muted hover:text-foreground ml-0.5"
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </span>
                            ))}
                        </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                        {/* Fast / Deep Mode Toggle */}
                        <div className="inline-flex items-center rounded-md bg-background-secondary border border-line p-0.5 text-xs" role="group" aria-label="Coaching depth">
                            <button
                                type="button"
                                onClick={() => handleModeChange('fast')}
                                aria-pressed={chatMode === 'fast'}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors ${
                                    chatMode === 'fast'
                                        ? 'bg-background-tertiary text-foreground font-medium'
                                        : 'text-foreground-muted hover:text-foreground'
                                }`}
                            >
                                <Zap className="w-3 h-3 text-amber-400" aria-hidden="true" />
                                Fast
                            </button>
                            <button
                                type="button"
                                onClick={() => handleModeChange('deep')}
                                aria-pressed={chatMode === 'deep'}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors ${
                                    chatMode === 'deep'
                                        ? 'bg-background-tertiary text-foreground font-medium'
                                        : 'text-foreground-muted hover:text-foreground'
                                }`}
                            >
                                <Brain className="w-3 h-3 text-[var(--accent-cobalt)]" aria-hidden="true" />
                                Deep
                            </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                            {/* Model Picker */}
                            {availableModels.length > 0 && (
                                <select
                                    aria-label="AI model"
                                    value={selectedModel}
                                    onChange={(e) => setSelectedModel(e.target.value)}
                                    className="max-w-[150px] sm:max-w-[200px] truncate rounded-md bg-background-secondary border border-line px-2 py-1 text-xs text-foreground focus:outline-hidden focus:border-accent-orange"
                                >
                                    <option value="">Auto ({chatMode === 'deep' ? (modeDefaults.deep?.split('/').pop() || 'Deep') : (modeDefaults.fast?.split('/').pop() || 'Fast')})</option>
                                    {availableModels.map((m) => (
                                        <option key={m.id} value={m.id}>
                                            {m.label}
                                        </option>
                                    ))}
                                </select>
                            )}

                            {/* Attach / Compare Workouts Button (available in both page and drawer modes) */}
                            {(accessActivityHistory || accessActivityLogs) && (
                                <div className="relative">
                                    <button
                                        type="button"
                                        onClick={() => setShowWorkoutPicker((v) => !v)}
                                        aria-label="Attach or compare workouts"
                                        aria-expanded={showWorkoutPicker}
                                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-xs transition-colors ${
                                            attachedWorkouts.length > 0
                                                ? 'bg-accent-orange/15 border-accent-orange/40 text-foreground'
                                                : 'bg-background-secondary border-line text-foreground-muted hover:text-foreground'
                                        }`}
                                    >
                                        <GitCompare className="w-3.5 h-3.5" aria-hidden="true" />
                                        <span className="hidden sm:inline">Compare</span>
                                        {attachedWorkouts.length > 0 && (
                                            <span className="font-mono text-[11px]">({attachedWorkouts.length})</span>
                                        )}
                                    </button>

                                    {showWorkoutPicker && (
                                        <>
                                            <div className="fixed inset-0 z-10" onClick={() => setShowWorkoutPicker(false)} />
                                            <div className="absolute bottom-9 right-0 w-72 max-h-64 overflow-y-auto bg-background-secondary border border-line rounded-md p-2 z-20 shadow-lg">
                                                <div className="flex items-center justify-between px-1.5 pb-1.5 mb-1 border-b border-line text-xs">
                                                    <span className="font-semibold text-foreground">Attach up to 2 workouts</span>
                                                    <span className="text-[11px] text-foreground-muted">{attachedWorkouts.length}/2</span>
                                                </div>
                                                {pickerLoading ? (
                                                    <div className="flex items-center justify-center py-4">
                                                        <Loader2 className="w-4 h-4 animate-spin text-foreground-muted" />
                                                    </div>
                                                ) : pickerActivities.length === 0 ? (
                                                    <p className="text-xs text-foreground-muted px-2 py-3">No recent activities found.</p>
                                                ) : (
                                                    <div className="space-y-0.5">
                                                        {pickerActivities.map((act) => {
                                                            const selected = attachedWorkouts.some((w) => w.id === act.id);
                                                            return (
                                                                <button
                                                                    key={act.id}
                                                                    type="button"
                                                                    onClick={() => toggleAttachedWorkout(act)}
                                                                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-left text-xs transition-colors ${
                                                                        selected
                                                                            ? 'bg-accent-orange/15 text-foreground'
                                                                            : 'hover:bg-background-tertiary text-foreground-muted'
                                                                    }`}
                                                                >
                                                                    <div className="min-w-0">
                                                                        <p className="truncate font-medium text-foreground">{act.name}</p>
                                                                        <p className="text-[11px] font-mono text-foreground-muted">
                                                                            {act.startDate.slice(0, 10)} · {(act.distance / 1000).toFixed(1)}km
                                                                        </p>
                                                                    </div>
                                                                    {selected && <Check className="w-3.5 h-3.5 text-accent-orange shrink-0" />}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="bg-background-secondary rounded-md p-1.5 flex items-end gap-1.5 border border-line">
                    {!hideInputActions && (
                        <div className="relative">
                            <button
                                type="button"
                                onClick={() => setShowPlusMenu(!showPlusMenu)}
                                aria-label="Chat actions" aria-expanded={showPlusMenu}
                                className="w-10 h-10 rounded-md bg-background-tertiary flex items-center justify-center text-foreground-muted hover:text-foreground transition-colors flex-shrink-0"
                            >
                                <Plus className="w-5 h-5" aria-hidden="true" />
                            </button>
                            {showPlusMenu && (
                                <>
                                    <div className="fixed inset-0 z-10" onClick={() => setShowPlusMenu(false)} />
                                    <div className="absolute bottom-14 left-0 w-48 bg-background-secondary border border-line rounded-md p-2 z-20 flex flex-col gap-1">
                                        {onNewChat && (
                                            <button
                                                onClick={() => { onNewChat(); setShowPlusMenu(false); }}
                                                className="flex items-center gap-3 px-3 py-2.5 rounded-md hover:bg-background-tertiary text-sm text-foreground-muted transition-colors text-left"
                                            >
                                                <SquarePen className="w-4 h-4 text-foreground-muted" />
                                                New Chat
                                            </button>
                                        )}
                                        <button
                                            onClick={() => { setShowFoodScanner(true); setShowPlusMenu(false); }}
                                            className="flex items-center gap-3 px-3 py-2.5 rounded-md hover:bg-background-tertiary text-sm text-foreground-muted transition-colors text-left"
                                        >
                                            <Camera className="w-4 h-4 text-foreground-muted" />
                                            Calorie Snap
                                        </button>
                                        <button
                                            onClick={() => { openLibrary(); setShowPlusMenu(false); }}
                                            className="flex items-center gap-3 px-3 py-2.5 rounded-md hover:bg-background-tertiary text-sm text-foreground-muted transition-colors text-left"
                                        >
                                            <Book className="w-4 h-4 text-foreground-muted" />
                                            Prompt Library
                                        </button>
                                        {onOpenHistory && (
                                            <button
                                                onClick={() => { onOpenHistory(); setShowPlusMenu(false); }}
                                                className="flex items-center gap-3 px-3 py-2.5 rounded-md hover:bg-background-tertiary text-sm text-foreground-muted transition-colors text-left"
                                            >
                                                <Menu className="w-4 h-4 text-foreground-muted" />
                                                Chat History
                                            </button>
                                        )}
                                    </div>
                                </>
                            )}
                        </div>
                    )}

                    <textarea
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder="Message Coach..."
                        aria-label="Message Coach"
                        rows={1}
                        className="flex-1 min-w-0 bg-transparent border-0 px-3 py-2 text-base sm:text-sm text-foreground placeholder:text-foreground-muted focus:outline-hidden resize-none [field-sizing:content] [min-block-size:2.5lh] [max-block-size:9lh]"
                    />

                    {isStreaming ? (
                        <button
                            type="button"
                            aria-label="Stop response"
                            onClick={handleStop}
                            className="w-10 h-10 rounded-md bg-negative flex items-center justify-center text-white transition-opacity flex-shrink-0 hover:opacity-90"
                        >
                            <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            aria-label="Send message"
                            onClick={(e) => handleSend(e)}
                            disabled={!input.trim()}
                            className="w-10 h-10 rounded-md bg-[var(--primary-button-bg)] text-[var(--primary-button-fg)] flex items-center justify-center disabled:opacity-40 transition-opacity flex-shrink-0 disabled:cursor-not-allowed hover:opacity-90"
                        >
                            <Send className="w-5 h-5" aria-hidden="true" />
                        </button>
                    )}
                    </div>
                </div>
            </div>

            {showFoodScanner && (
                <FoodScannerModal
                    isOpen={showFoodScanner}
                    onClose={() => setShowFoodScanner(false)}
                    onScanComplete={(result) => {
                        setShowFoodScanner(false);
                        setScanResult(result);
                    }}
                />
            )}

            {scanResult && (
                <FoodScanResultView
                    isOpen={!!scanResult}
                    result={scanResult}
                    onClose={() => setScanResult(null)}
                    onLogSuccess={() => {
                        queryClient.invalidateQueries({ queryKey: ['daily-health'] });
                        queryClient.invalidateQueries({ queryKey: ['proactiveNutrition'] });
                        const loggedSummary = `<!-- MEAL_LOGGED_WIDGET: ${JSON.stringify({
                            name: scanResult.mealName,
                            calories: scanResult.totalCalories,
                            protein: scanResult.totalProtein,
                            carbs: scanResult.totalCarbs,
                            fats: scanResult.totalFats,
                            items: scanResult.items,
                        })} -->`;
                        setMessages((prev) => [
                            ...prev,
                            {
                                role: 'assistant',
                                content: `Logged **${scanResult.mealName}** (${scanResult.totalCalories} kcal) to your nutrition log.\n\n${loggedSummary}`,
                            },
                        ]);
                    }}
                />
            )}
        </div>
    );
}

export default function AiChat(props: AiChatProps) {
    return (
        <ErrorBoundary componentName="AiChat" showRetry>
            <AiChatInner {...props} />
        </ErrorBoundary>
    );
}
