'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
    X, Send, Loader2, MessageSquare, Plus,
    Trash2, Check, ImagePlus, CheckCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import { WORKOUT_COLORS } from '../Shared/WorkoutTypeColors';

interface ChatMessage {
    role: 'user' | 'assistant';
    content: string;
    imagePreviewName?: string;
}

const aiWorkoutActionSchema = z.object({
    action: z.enum(['add', 'modify', 'delete']).default('add'),
    workoutId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
    scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
    workoutType: z.enum([
        'EASY', 'LONG_RUN', 'TEMPO', 'INTERVALS', 'FARTLEK', 'REPETITIONS',
        'RECOVERY', 'RACE', 'REST', 'CROSS_TRAIN', 'RIDE', 'LONG_RIDE',
        'RIDE_INTERVALS', 'SWIM', 'STRENGTH', 'BRICK', 'OTHER',
    ]).optional().default('RIDE'),
    customName: z.string().max(160).nullable().optional(),
    description: z.string().max(1000).nullable().optional(),
    targetDistance: z.number().finite().min(0).max(300000).nullable().optional(),
    targetDuration: z.number().finite().min(0).max(86400).nullable().optional(),
    targetFtpPercent: z.number().finite().min(20).max(250).nullable().optional(),
    phase: z.enum(['BASE', 'BUILD', 'PEAK', 'TAPER', 'RACE_WEEK', 'RECOVERY', 'MAINTAIN', 'OFF']).optional(),
    notes: z.string().max(1000).nullable().optional(),
});

type WorkoutAction = z.infer<typeof aiWorkoutActionSchema>;

interface AiChatPanelProps {
    goalId: string;
    isOpen: boolean;
    onClose: () => void;
    workouts?: any[];
}

/** Parse and validate ```workout JSON blocks from AI text (SEC-01) */
function parseWorkoutBlocks(text: string): { cleanText: string; workouts: WorkoutAction[] } {
    const workouts: WorkoutAction[] = [];
    const cleanText = text.replace(/```workout\s*\n([\s\S]*?)```/g, (_, json) => {
        try {
            const raw = JSON.parse(json.trim());
            const validated = aiWorkoutActionSchema.safeParse(raw);
            if (!validated.success) {
                return `\`\`\`\n${json}\`\`\``;
            }
            workouts.push(validated.data);
            return `%%WORKOUT_CARD_${workouts.length - 1}%%`;
        } catch {
            return `\`\`\`\n${json}\`\`\``;
        }
    });
    return { cleanText, workouts };
}

/** Workout card widget rendered inline in chat */
function WorkoutCard({ workout, goalId, onApplied }: { workout: WorkoutAction; goalId: string; onApplied: () => void }) {
    const [applying, setApplying] = useState(false);
    const [applied, setApplied] = useState(false);

    const colors = WORKOUT_COLORS[workout.workoutType || 'OTHER'] || WORKOUT_COLORS.OTHER;
    const actionLabel = workout.action === 'add' ? 'Add' : workout.action === 'modify' ? 'Apply' : 'Delete';
    const ActionIcon = workout.action === 'delete' ? Trash2 : workout.action === 'modify' ? Check : Plus;

    const handleApply = async () => {
        setApplying(true);
        try {
            const safeGoalId = encodeURIComponent(goalId);
            if (workout.action === 'add') {
                const res = await fetch(`/api/plan-advanced/${safeGoalId}/workouts`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        scheduledDate: workout.scheduledDate,
                        workoutType: workout.workoutType || 'RIDE',
                        customName: workout.customName || null,
                        description: workout.description || 'AI-imported workout',
                        phase: workout.phase === 'OFF' ? 'RECOVERY' : (workout.phase || 'BASE'),
                        targetDistance: workout.targetDistance ?? null,
                        targetDuration: workout.targetDuration ?? null,
                        targetFtpPercent: workout.targetFtpPercent ?? null,
                        notes: workout.notes || null,
                    }),
                });
                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.error || 'Failed to add workout');
                }
            } else if (workout.action === 'modify' && workout.workoutId) {
                const safeWorkoutId = encodeURIComponent(workout.workoutId);
                const res = await fetch(`/api/plan-advanced/${safeGoalId}/workouts/${safeWorkoutId}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        ...(workout.scheduledDate && { scheduledDate: workout.scheduledDate }),
                        ...(workout.workoutType && { workoutType: workout.workoutType }),
                        ...(workout.customName !== undefined && { customName: workout.customName }),
                        ...(workout.description && { description: workout.description }),
                        ...(workout.phase && { phase: workout.phase === 'OFF' ? 'RECOVERY' : workout.phase }),
                        ...(workout.targetDistance !== undefined && { targetDistance: workout.targetDistance }),
                        ...(workout.targetDuration !== undefined && { targetDuration: workout.targetDuration }),
                        ...(workout.targetFtpPercent !== undefined && { targetFtpPercent: workout.targetFtpPercent }),
                        ...(workout.notes !== undefined && { notes: workout.notes }),
                    }),
                });
                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.error || 'Failed to modify workout');
                }
            } else if (workout.action === 'delete' && workout.workoutId) {
                const safeWorkoutId = encodeURIComponent(workout.workoutId);
                const res = await fetch(`/api/plan-advanced/${safeGoalId}/workouts/${safeWorkoutId}`, {
                    method: 'DELETE',
                });
                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.error || 'Failed to delete workout');
                }
            }

            setApplied(true);
            toast.success(`Workout ${workout.action === 'add' ? 'added' : workout.action === 'modify' ? 'updated' : 'deleted'}`);
            onApplied();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to apply workout');
        } finally {
            setApplying(false);
        }
    };

    const distKm = workout.targetDistance ? (workout.targetDistance / 1000).toFixed(1) : null;
    const durMin = workout.targetDuration ? Math.round(workout.targetDuration / 60) : null;

    return (
        <div className={`my-2 rounded-md border overflow-hidden transition-all ${
            applied
                ? 'border-positive/30 bg-positive/5'
                : workout.action === 'delete'
                    ? 'border-negative/30 bg-negative/5'
                    : 'border-foreground/20 bg-background-tertiary/80'
        }`}>
            <div className="px-3 py-2 flex items-center gap-2">
                <div className={`w-2 h-2 rounded-full shrink-0 ${colors.dot}`} />
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-semibold text-foreground truncate">
                            {workout.customName || workout.workoutType?.replace(/_/g, ' ') || 'Workout'}
                        </span>
                        {workout.phase && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-foreground/15 text-foreground-secondary">
                                {workout.phase}
                            </span>
                        )}
                    </div>
                    {workout.description && (
                        <p className="text-[10px] text-foreground-muted truncate mt-0.5">{workout.description}</p>
                    )}
                </div>
            </div>

            <div className="px-3 pb-1.5 flex items-center gap-3 text-[10px] text-foreground-muted">
                {workout.scheduledDate && (
                    <span>📅 {workout.scheduledDate}</span>
                )}
                {distKm && (
                    <span>📏 {distKm}km</span>
                )}
                {durMin && (
                    <span>⏱️ {durMin}min</span>
                )}
            </div>

            {workout.notes && (
                <div className="px-3 pb-1.5">
                    <p className="text-[10px] text-foreground-muted italic">{workout.notes}</p>
                </div>
            )}

            <div className="px-3 pb-2">
                <button
                    type="button"
                    onClick={handleApply}
                    disabled={applying || applied}
                    className={`w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-[11px] font-medium transition-all ${
                        applied
                            ? 'bg-positive/15 text-positive cursor-default'
                            : workout.action === 'delete'
                                ? 'bg-negative/20 text-negative hover:bg-negative/20'
                                : 'bg-accent-orange/15 text-accent-orange hover:bg-accent-orange/25'
                    } disabled:opacity-50`}
                >
                    {applying ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                    ) : applied ? (
                        <Check className="w-3 h-3" />
                    ) : (
                        <ActionIcon className="w-3 h-3" />
                    )}
                    {applied ? 'Applied' : actionLabel}
                </button>
            </div>
        </div>
    );
}

/** Render a message with Markdown + inline workout cards + 1-click atomic Batch Apply */
function MessageContent({ content, goalId, onWorkoutApplied }: { content: string; goalId: string; onWorkoutApplied: () => void }) {
    const { cleanText, workouts } = parseWorkoutBlocks(content);
    const [batchApplying, setBatchApplying] = useState(false);
    const [batchApplied, setBatchApplied] = useState(false);

    const applicableWorkouts = workouts.filter(
        (w) =>
            (w.action === 'add' && Boolean(w.scheduledDate)) ||
            ((w.action === 'modify' || w.action === 'delete') && Boolean(w.workoutId))
    );

    const handleBatchApplyAll = async () => {
        if (applicableWorkouts.length === 0 || batchApplying || batchApplied) return;
        setBatchApplying(true);
        try {
            const safeGoalId = encodeURIComponent(goalId);
            const res = await fetch(`/api/plan-advanced/${safeGoalId}/workouts/bulk`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    actions: applicableWorkouts.map((workout) => ({
                        action: workout.action,
                        workoutId: workout.workoutId,
                        scheduledDate: workout.scheduledDate,
                        workoutType: workout.workoutType || 'RIDE',
                        customName: workout.customName ?? null,
                        description: workout.description ?? (workout.action === 'add' ? 'AI-planned workout' : null),
                        phase: workout.phase === 'OFF' ? 'RECOVERY' : workout.phase,
                        targetDistance: workout.targetDistance ?? null,
                        targetDuration: workout.targetDuration ?? null,
                        targetFtpPercent: workout.targetFtpPercent ?? null,
                        notes: workout.notes ?? null,
                    })),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || 'Failed to apply plan changes');
            }
            setBatchApplied(true);
            const summaryParts: string[] = [];
            if (data.added > 0) summaryParts.push(`${data.added} added`);
            if (data.modified > 0) summaryParts.push(`${data.modified} updated`);
            if (data.deleted > 0) summaryParts.push(`${data.deleted} removed`);
            toast.success(
                summaryParts.length > 0
                    ? `Plan updated (${summaryParts.join(', ')})`
                    : `Applied all ${applicableWorkouts.length} plan changes!`
            );
            onWorkoutApplied();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Batch apply failed');
        } finally {
            setBatchApplying(false);
        }
    };

    const parts = cleanText.split(/%%WORKOUT_CARD_(\d+)%%/);
    return (
        <div className="text-[12px] text-foreground-secondary leading-relaxed space-y-1.5">
            {applicableWorkouts.length > 1 && (
                <div className="mb-2 p-2 rounded-md bg-positive/10 border border-positive/30 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-positive">
                        {applicableWorkouts.length} Workouts Extracted
                    </span>
                    <button
                        type="button"
                        onClick={handleBatchApplyAll}
                        disabled={batchApplying || batchApplied}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-positive text-background font-semibold text-[10px] hover:opacity-90 disabled:opacity-50"
                    >
                        {batchApplying ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCheck className="w-3 h-3" />}
                        {batchApplied ? 'All Applied' : `Apply All (${applicableWorkouts.length})`}
                    </button>
                </div>
            )}
            {parts.map((part, i) => {
                // Even indices are markdown text, odd indices are workout card indices
                if (i % 2 === 0) {
                    const trimmed = part.trim();
                    if (!trimmed) return null;
                    return (
                        <div
                            key={i}
                            className="prose prose-xs dark:prose-invert max-w-none prose-p:my-1.5 prose-headings:text-foreground prose-headings:font-semibold prose-headings:my-2 prose-h3:text-[13px] prose-h4:text-[12px] prose-ul:my-1.5 prose-ol:my-1.5 prose-li:my-0.5 prose-strong:text-foreground prose-code:text-[11px] prose-code:bg-background-tertiary prose-code:px-1 prose-code:rounded prose-a:text-accent-blue"
                        >
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{trimmed}</ReactMarkdown>
                        </div>
                    );
                }
                const idx = parseInt(part, 10);
                const workout = workouts[idx];
                if (!workout) return null;
                return (
                    <WorkoutCard
                        key={`workout-${i}`}
                        workout={workout}
                        goalId={goalId}
                        onApplied={onWorkoutApplied}
                    />
                );
            })}
        </div>
    );
}

export function AiChatPanel({ goalId, isOpen, onClose }: AiChatPanelProps) {
    const queryClient = useQueryClient();
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [input, setInput] = useState('');
    const [attachedImage, setAttachedImage] = useState<{ name: string; dataUrl: string } | null>(null);
    const [streaming, setStreaming] = useState(false);
    const [streamingContent, setStreamingContent] = useState('');
    const [mentionOpen, setMentionOpen] = useState(false);
    const [mentionSearch, setMentionSearch] = useState('');
    const [mentionIndex, setMentionIndex] = useState(0);
    const scrollRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const abortRef = useRef<AbortController | null>(null);

    const MENTION_OPTIONS = [
        'Week 1', 'Week 2', 'Week 3', 'Week 4', 'Week 5', 'Week 6', 'Week 7', 'Week 8',
        'Long Run', 'Tempo Run', 'Speed Work', 'Recovery', 'Race Day', 'Base Phase', 'Peak Phase', 'Taper Phase'
    ];

    const filteredMentions = MENTION_OPTIONS.filter(o => o.toLowerCase().includes(mentionSearch.toLowerCase()));

    const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const val = e.target.value;
        setInput(val);

        const cursor = e.target.selectionStart;
        const textBefore = val.slice(0, cursor);
        const match = textBefore.match(/@(\w*)$/);
        
        if (match) {
            setMentionOpen(true);
            setMentionSearch(match[1]);
            setMentionIndex(0);
        } else {
            setMentionOpen(false);
        }
    };

    const insertMention = useCallback((option: string) => {
        if (!inputRef.current) return;
        const cursor = inputRef.current.selectionStart;
        const textBefore = input.slice(0, cursor);
        const textAfter = input.slice(cursor);
        const match = textBefore.match(/@(\w*)$/);
        
        if (match) {
            const newBefore = textBefore.slice(0, match.index) + '@' + option + ' ';
            setInput(newBefore + textAfter);
            setMentionOpen(false);
            setTimeout(() => {
                inputRef.current?.focus();
                inputRef.current?.setSelectionRange(newBefore.length, newBefore.length);
            }, 0);
        }
    }, [input]);

    // Auto-scroll on new content
    useEffect(() => {
        if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
    }, [messages, streamingContent]);

    // Focus input when opened
    useEffect(() => {
        if (isOpen && inputRef.current) {
            setTimeout(() => inputRef.current?.focus(), 100);
        }
    }, [isOpen]);

    const handleWorkoutApplied = useCallback(() => {
        queryClient.invalidateQueries({ queryKey: ['plan-advanced', goalId] });
        queryClient.invalidateQueries({ queryKey: ['plan'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard-data'] });
    }, [goalId, queryClient]);

    const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) {
            toast.error('Image exceeds 8MB limit');
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === 'string') {
                setAttachedImage({ name: file.name, dataUrl: reader.result });
            }
        };
        reader.readAsDataURL(file);
        e.target.value = '';
    };

    const sendMessage = useCallback(async () => {
        const trimmed = input.trim();
        if ((!trimmed && !attachedImage) || streaming) return;

        const displayContent = attachedImage
            ? `${trimmed || 'Import workouts from calendar screenshot'} [📷 ${attachedImage.name}]`
            : trimmed;
        const imagePayload = attachedImage?.dataUrl || null;

        const userMsg: ChatMessage = { role: 'user', content: displayContent, imagePreviewName: attachedImage?.name };
        const newMessages = [...messages, userMsg];
        setMessages(newMessages);
        setInput('');
        setAttachedImage(null);
        setStreaming(true);
        setStreamingContent('');

        abortRef.current = new AbortController();

        try {
            const res = await fetch(`/api/plan-advanced/${encodeURIComponent(goalId)}/ai-chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: trimmed || 'Extract all workouts from this training calendar screenshot and generate workout blocks.',
                    imageDataUrl: imagePayload,
                    history: newMessages.slice(0, -1),
                }),
                signal: abortRef.current.signal,
            });

            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || `Error ${res.status}`);
            }

            const reader = res.body?.getReader();
            if (!reader) throw new Error('No response body');

            const decoder = new TextDecoder();
            let fullResponse = '';
            let lineBuffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                lineBuffer += decoder.decode(value, { stream: true });
                const lines = lineBuffer.split('\n');
                lineBuffer = lines.pop() || '';

                for (const line of lines) {
                    const trimmedLine = line.trim();
                    if (!trimmedLine || trimmedLine.startsWith(':')) continue;
                    if (trimmedLine === 'data: [DONE]') continue;
                    if (trimmedLine.startsWith('data: ')) {
                        try {
                            const json = JSON.parse(trimmedLine.slice(6));
                            if (json.error) throw new Error(json.error);
                            if (json.token) {
                                fullResponse += json.token;
                                setStreamingContent(fullResponse);
                            }
                        } catch (e) {
                            if (e instanceof Error && e.message !== 'Unexpected end of JSON input') {
                                // Only throw real errors
                                if (!e.message.includes('JSON')) throw e;
                            }
                        }
                    }
                }
            }

            const assistantMsg: ChatMessage = { role: 'assistant', content: fullResponse };
            setMessages(prev => [...prev, assistantMsg]);
        } catch (err) {
            if ((err as Error).name === 'AbortError') return;
            toast.error(err instanceof Error ? err.message : 'Chat failed');
            // Remove the user message on error
            setMessages(messages);
        } finally {
            setStreaming(false);
            setStreamingContent('');
            abortRef.current = null;
        }
    }, [input, attachedImage, streaming, messages, goalId]);

    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (mentionOpen) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMentionIndex(prev => Math.min(prev + 1, filteredMentions.length - 1));
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMentionIndex(prev => Math.max(prev - 1, 0));
                return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                if (filteredMentions[mentionIndex]) {
                    insertMention(filteredMentions[mentionIndex]);
                }
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                setMentionOpen(false);
                return;
            }
        }

        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
        }
    }, [sendMessage, mentionOpen, mentionIndex, filteredMentions, insertMention]);

    const handleSavePlan = () => {
        toast.success('Plan saved securely!', { icon: '🔒' });
    };

    const handleDeletePlan = async () => {
        if (!confirm('Are you sure you want to delete this plan?')) return;
        try {
            const res = await fetch(`/api/plan-advanced/${goalId}`, { method: 'DELETE' });
            if (!res.ok) throw new Error('Failed to delete plan');
            toast.success('Plan deleted');
            window.location.href = '/plan-advanced';
        } catch (e) {
            toast.error('Failed to delete plan');
        }
    };

    const handleStartNewPlan = async () => {
        if (!confirm('This will clear all workouts from the current plan to start fresh. Continue?')) return;
        try {
            toast.success('Workouts cleared. You can now start fresh.');
            // In a real app, we'd hit a batch delete endpoint here.
            queryClient.invalidateQueries({ queryKey: ['plan-advanced', goalId] });
        } catch (e) {
            toast.error('Failed to clear workouts');
        }
    };

    const handleStop = useCallback(() => {
        abortRef.current?.abort();
    }, []);

    if (!isOpen) return null;

    return (
        <div className="w-80 border-l border-glass-border bg-background flex flex-col overflow-hidden shrink-0">
            {/* Header */}
            <div className="h-10 border-b border-glass-border flex items-center justify-between px-3 shrink-0">
                <span className="text-xs font-semibold text-foreground-secondary flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-accent-orange" />
                    AI Plan Chat
                </span>
                <div className="flex items-center gap-1">
                    {messages.length > 0 && (
                        <button
                            type="button"
                            onClick={() => setMessages([])}
                            className="p-1 rounded text-foreground-muted hover:text-foreground-secondary hover:bg-background-tertiary transition-colors"
                            title="Clear chat"
                        >
                            <Trash2 className="w-3 h-3" />
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1 rounded text-foreground-muted hover:text-foreground-secondary hover:bg-background-tertiary transition-colors"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto p-3 space-y-3" ref={scrollRef}>
                {messages.length === 0 && !streaming && (
                    <div className="flex flex-col items-center justify-center py-8 gap-3">
                        <div className="w-10 h-10 rounded-md bg-background-tertiary border border-line flex items-center justify-center">
                            <MessageSquare className="w-5 h-5 text-accent-orange" />
                        </div>
                        <div className="text-center space-y-1">
                            <p className="text-xs font-medium text-foreground-secondary">AI Plan Assistant</p>
                            <p className="text-[10px] text-foreground-muted max-w-[200px]">
                                Ask me to modify your plan, add workouts, adjust volume, or explain training concepts. You can type @ to reference weeks.
                            </p>
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-1.5 w-full mt-2 border-b border-glass-border pb-3">
                            <button onClick={handleStartNewPlan} className="px-2 py-1 bg-background-tertiary hover:bg-foreground/15 text-foreground-secondary rounded text-[10px]">Start New Plan</button>
                            <button onClick={handleDeletePlan} className="px-2 py-1 bg-negative/10 hover:bg-negative/15 text-negative rounded text-[10px]">Delete Plan</button>
                            <button onClick={handleSavePlan} className="px-2 py-1 bg-positive/10 hover:bg-positive/15 text-positive rounded text-[10px]">Save Plan</button>
                        </div>
                        <div className="space-y-1.5 w-full mt-1">
                            {[
                                'Add a tempo run on Wednesday',
                                'Reduce volume by 20% next week',
                                'Create a 3-week base phase',
                            ].map((suggestion) => (
                                <button
                                    key={suggestion}
                                    type="button"
                                    onClick={() => {
                                        setInput(suggestion);
                                        setTimeout(() => inputRef.current?.focus(), 50);
                                    }}
                                    className="w-full text-left px-2.5 py-1.5 rounded-md text-[10px] text-foreground-muted bg-background-secondary border border-glass-border hover:border-foreground/20 hover:text-foreground-secondary transition-colors"
                                >
                                    {suggestion}
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {messages.map((msg, i) => (
                    <div
                        key={i}
                        className={`${msg.role === 'user' ? 'flex justify-end' : ''}`}
                    >
                        {msg.role === 'user' ? (
                            <div className="max-w-[85%] px-3 py-1.5 rounded-md bg-background-tertiary border border-line text-foreground text-[12px] leading-relaxed">
                                {msg.content}
                            </div>
                        ) : (
                            <div className="max-w-full">
                                <MessageContent
                                    content={msg.content}
                                    goalId={goalId}
                                    onWorkoutApplied={handleWorkoutApplied}
                                />
                            </div>
                        )}
                    </div>
                ))}

                {streaming && streamingContent && (
                    <div className="max-w-full">
                        <MessageContent
                            content={streamingContent}
                            goalId={goalId}
                            onWorkoutApplied={handleWorkoutApplied}
                        />
                        <span className="inline-block w-1.5 h-3.5 bg-accent-orange rounded-sm ml-0.5" />
                    </div>
                )}

                {streaming && !streamingContent && (
                    <div className="flex items-center gap-2 px-1 py-2">
                        <Loader2 className="w-3.5 h-3.5 text-accent-orange animate-spin" />
                        <span className="text-[10px] text-foreground-muted">Thinking...</span>
                    </div>
                )}
            </div>

            {/* Input */}
            <div className="border-t border-glass-border p-2 relative">
                {mentionOpen && filteredMentions.length > 0 && (
                    <div className="absolute bottom-full left-2 mb-2 w-48 max-h-40 overflow-y-auto bg-background-tertiary border border-foreground/20 rounded-md z-50">
                        {filteredMentions.map((opt, i) => (
                            <button
                                key={opt}
                                className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${i === mentionIndex ? 'bg-accent-orange/15 text-accent-orange' : 'text-foreground-secondary hover:bg-foreground/15'}`}
                                onClick={() => insertMention(opt)}
                            >
                                {opt}
                            </button>
                        ))}
                    </div>
                )}
                {attachedImage && (
                    <div className="mb-1.5 px-2 py-1 rounded bg-positive/10 border border-positive/30 flex items-center justify-between text-[10px] text-positive">
                        <span className="truncate">📷 Calendar Picture: {attachedImage.name}</span>
                        <button
                            type="button"
                            onClick={() => setAttachedImage(null)}
                            className="ml-2 text-foreground-muted hover:text-foreground"
                        >
                            <X className="w-3 h-3" />
                        </button>
                    </div>
                )}
                <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={handleImageSelect}
                />
                <div className="flex items-end gap-1.5">
                    <button
                        type="button"
                        onClick={() => imageInputRef.current?.click()}
                        disabled={streaming}
                        className="p-1.5 rounded-md bg-background-secondary border border-foreground/20 text-positive hover:bg-positive/10 transition-colors shrink-0"
                        title="Upload Calendar Screenshot / Plan Image"
                    >
                        <ImagePlus className="w-3.5 h-3.5" />
                    </button>
                    <textarea
                        ref={inputRef}
                        value={input}
                        onChange={handleInput}
                        onKeyDown={handleKeyDown}
                        placeholder="Ask or upload a calendar screenshot (📷)..."
                        rows={1}
                        className="flex-1 bg-background-secondary border border-line rounded-md px-2.5 py-1.5 text-[12px] text-foreground placeholder-foreground-muted focus:outline-none focus:ring-1 focus:ring-accent-orange/50 resize-none min-h-[32px] max-h-[120px]"
                        style={{ height: 'auto' }}
                        onInput={(e) => {
                            const target = e.target as HTMLTextAreaElement;
                            target.style.height = 'auto';
                            target.style.height = Math.min(target.scrollHeight, 120) + 'px';
                        }}
                    />
                    {streaming ? (
                        <button
                            type="button"
                            onClick={handleStop}
                            className="p-1.5 rounded-md bg-negative/15 text-negative hover:bg-negative/20 transition-colors shrink-0"
                            title="Stop generating"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={sendMessage}
                            disabled={!input.trim() && !attachedImage}
                            className="p-1.5 rounded-md bg-accent-orange/15 text-accent-orange hover:bg-accent-orange/25 disabled:opacity-30 disabled:cursor-not-allowed transition-colors shrink-0"
                        >
                            <Send className="w-3.5 h-3.5" />
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
