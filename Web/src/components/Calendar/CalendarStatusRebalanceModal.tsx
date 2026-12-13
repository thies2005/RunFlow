'use client';

import { useState, useId, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { format } from 'date-fns';
import { X, CalendarRange, Trash2, RefreshCw, Check, Loader2, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import type { CalendarStatusTagItem } from './WeeklyView';

interface RebalancePreview {
    goalId: string;
    summary: string;
    affectedCount: number;
    operations: Array<
        | { type: 'MOVE'; workoutId: string; scheduledDate: string }
        | { type: 'REDUCE'; workoutId: string; targetDurationSeconds: number }
    >;
    preview: {
        basePlanRevision: number;
        proposalHash: string;
        operations: Array<
            | { type: 'MOVE'; workoutId: string; scheduledDate: string }
            | { type: 'REDUCE'; workoutId: string; targetDurationSeconds: number }
        >;
        changes: Array<{
            workoutId: string;
            before: { scheduledDate: string; targetDuration: number | null };
            after: { scheduledDate: string; targetDuration: number | null };
        }>;
        safetyAdvisories?: Array<{ code: string; message: string }>;
    } | null;
}

interface CalendarStatusRebalanceModalProps {
    isOpen: boolean;
    onClose: () => void;
    goalId: string | null;
    statusTags: CalendarStatusTagItem[];
    onChanged: () => void;
}

export function CalendarStatusRebalanceModal({
    isOpen,
    onClose,
    goalId,
    statusTags,
    onChanged,
}: CalendarStatusRebalanceModalProps) {
    const startId = useId();
    const endId = useId();
    const tagId = useId();
    const notesId = useId();

    const today = format(new Date(), 'yyyy-MM-dd');
    const [date, setDate] = useState(today);
    const [endDate, setEndDate] = useState(today);
    const [tag, setTag] = useState<'SICK' | 'INJURED' | 'TRAVEL' | 'REST'>('SICK');
    const [notes, setNotes] = useState('');
    const [savingTag, setSavingTag] = useState(false);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [previewing, setPreviewing] = useState(false);
    const [applying, setApplying] = useState(false);
    const [preview, setPreview] = useState<RebalancePreview | null>(null);

    const handleClose = useCallback(() => {
        if (savingTag || applying || Boolean(deletingId)) return;
        onClose();
    }, [savingTag, applying, deletingId, onClose]);

    useEffect(() => {
        if (!isOpen) {
            setPreview(null);
            return;
        }
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') handleClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, handleClose]);

    useEffect(() => {
        setPreview(null);
    }, [goalId]);

    if (!isOpen) return null;

    async function handleAddTag(e: React.FormEvent) {
        e.preventDefault();
        setSavingTag(true);
        try {
            const res = await fetch('/api/calendar/status-tags', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    status: tag,
                    startDate: date,
                    endDate: endDate >= date ? endDate : date,
                    notes: notes.trim() || null,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Failed to save status tag');
            toast.success('Status tag saved');
            setNotes('');
            setPreview(null);
            onChanged();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to save status tag');
        } finally {
            setSavingTag(false);
        }
    }

    async function handleDeleteTag(id: string) {
        if (deletingId) return;
        setDeletingId(id);
        try {
            const res = await fetch(`/api/calendar/status-tags/${id}`, { method: 'DELETE' });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Failed to remove status tag');
            }
            toast.success('Status tag removed');
            setPreview(null);
            onChanged();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to remove status tag');
        } finally {
            setDeletingId(null);
        }
    }

    async function handlePreviewRebalance() {
        if (!goalId) return;
        setPreviewing(true);
        setPreview(null);
        try {
            const res = await fetch(`/api/plan-advanced/${goalId}/rebalance`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ todayIso: today }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not compute rebalance preview');
            setPreview(data);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not compute rebalance preview');
        } finally {
            setPreviewing(false);
        }
    }

    async function handleApplyRebalance() {
        if (!goalId || !preview?.preview) return;
        setApplying(true);
        try {
            const res = await fetch(`/api/plan-advanced/${goalId}/plan-change/apply`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    operations: preview.preview.operations,
                    expectedPlanRevision: preview.preview.basePlanRevision,
                    proposalHash: preview.preview.proposalHash,
                    idempotencyKey: `rebal-${preview.preview.proposalHash.slice(0, 48)}`,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.status === 409) {
                setPreview(null);
                throw new Error('Your plan changed since this preview was created. Click Preview Rebalance again.');
            }
            if (!res.ok) throw new Error(data.error || 'Failed to apply rebalanced plan');
            toast.success('Training plan rebalanced');
            setPreview(null);
            onChanged();
            onClose();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to apply rebalanced plan');
        } finally {
            setApplying(false);
        }
    }

    const modalContent = (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-label="Calendar Status Tags and Plan Rebalance"
            onClick={(e) => {
                if (e.target === e.currentTarget) handleClose();
            }}
        >
            <div className="w-full max-w-lg rounded-lg border border-line bg-background shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
                <div className="flex items-center justify-between border-b border-line bg-background-secondary px-4 py-3">
                    <div className="flex items-center gap-2">
                        <CalendarRange className="w-4 h-4 text-accent-blue" />
                        <h2 className="text-sm font-semibold text-foreground">Status Tags &amp; Smart Rebalance</h2>
                    </div>
                    <button
                        type="button"
                        onClick={handleClose}
                        aria-label="Close modal"
                        className="rounded p-1 text-foreground-muted hover:bg-surface-hover hover:text-foreground"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="p-4 space-y-4 overflow-y-auto text-xs">
                    <form onSubmit={handleAddTag} className="space-y-3 rounded-md border border-line bg-background-secondary p-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <div>
                                <label htmlFor={tagId} className="block text-[11px] text-foreground-muted mb-1">Status</label>
                                <select
                                    id={tagId}
                                    value={tag}
                                    onChange={(e) => setTag(e.target.value as typeof tag)}
                                    className="w-full rounded border border-line bg-background px-2 py-1.5 text-foreground"
                                >
                                    <option value="SICK">Sick</option>
                                    <option value="INJURED">Injured</option>
                                    <option value="TRAVEL">Travel</option>
                                    <option value="REST">Rest Block</option>
                                </select>
                            </div>
                            <div>
                                <label htmlFor={startId} className="block text-[11px] text-foreground-muted mb-1">Start Date</label>
                                <input
                                    id={startId}
                                    type="date"
                                    required
                                    value={date}
                                    onChange={(e) => {
                                        setDate(e.target.value);
                                        if (endDate < e.target.value) setEndDate(e.target.value);
                                    }}
                                    className="w-full rounded border border-line bg-background px-2 py-1.5 text-foreground font-mono"
                                />
                            </div>
                            <div>
                                <label htmlFor={endId} className="block text-[11px] text-foreground-muted mb-1">End Date</label>
                                <input
                                    id={endId}
                                    type="date"
                                    required
                                    min={date}
                                    value={endDate}
                                    onChange={(e) => setEndDate(e.target.value)}
                                    className="w-full rounded border border-line bg-background px-2 py-1.5 text-foreground font-mono"
                                />
                            </div>
                        </div>
                        <div className="flex items-end gap-2">
                            <div className="flex-1">
                                <label htmlFor={notesId} className="block text-[11px] text-foreground-muted mb-1">Notes (optional)</label>
                                <input
                                    id={notesId}
                                    type="text"
                                    value={notes}
                                    onChange={(e) => setNotes(e.target.value)}
                                    placeholder="e.g. Mild cold, work travel..."
                                    className="w-full rounded border border-line bg-background px-2.5 py-1.5 text-foreground"
                                />
                            </div>
                            <button
                                type="submit"
                                disabled={savingTag}
                                className="rounded-md bg-accent-blue px-3 py-1.5 font-semibold text-white hover:opacity-90 disabled:opacity-50"
                            >
                                {savingTag ? 'Saving...' : 'Add Tag'}
                            </button>
                        </div>
                    </form>

                    {statusTags.length > 0 && (
                        <div className="space-y-1.5">
                            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-foreground-muted">
                                Active Status Tags
                            </h3>
                            <div className="space-y-1.5">
                                {statusTags.map((t) => {
                                    const s = (t.startDate || '').slice(0, 10);
                                    const e = (t.endDate || t.startDate || '').slice(0, 10);
                                    const label = t.status || t.type || 'REST';
                                    return (
                                        <div key={t.id} className="flex items-center justify-between gap-2 rounded border border-line bg-background-secondary px-2.5 py-1.5">
                                            <div className="min-w-0 flex items-center gap-2 overflow-hidden">
                                                <span className="font-semibold text-foreground shrink-0">{label}</span>
                                                <span className="font-mono text-foreground-muted shrink-0">
                                                    {s === e ? s : `${s} → ${e}`}
                                                </span>
                                                {t.notes && <span className="text-foreground-muted truncate">· {t.notes}</span>}
                                            </div>
                                            <button
                                                type="button"
                                                disabled={Boolean(deletingId)}
                                                onClick={() => handleDeleteTag(t.id)}
                                                aria-label={`Remove ${label} tag`}
                                                className="rounded p-1 shrink-0 text-foreground-muted hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {goalId && (
                        <div className="space-y-2.5 border-t border-line pt-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <h3 className="font-semibold text-foreground">Rebalance Plan Around Tags</h3>
                                    <p className="text-[11px] text-foreground-muted">
                                        Preview safe moves and return-to-training reductions before applying.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    disabled={previewing}
                                    onClick={handlePreviewRebalance}
                                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-accent-blue/40 bg-accent-blue/10 px-3 py-1.5 font-semibold text-accent-blue hover:bg-accent-blue/20 disabled:opacity-50"
                                >
                                    {previewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                                    {previewing ? 'Calculating...' : 'Preview Rebalance'}
                                </button>
                            </div>

                            {preview && (
                                <div className="rounded-md border border-line bg-background-secondary p-3 space-y-2">
                                    <p className="text-foreground">{preview.summary}</p>
                                    {preview.preview && preview.preview.changes.length > 0 && (
                                        <>
                                            <div className="space-y-1 font-mono text-[11px] text-foreground-muted">
                                                {preview.preview.changes.map((c, idx) => {
                                                    const parts: string[] = [];
                                                    if (c.before.scheduledDate !== c.after.scheduledDate) {
                                                        parts.push(`Move ${c.before.scheduledDate} → ${c.after.scheduledDate}`);
                                                    }
                                                    if (c.before.targetDuration !== c.after.targetDuration) {
                                                        parts.push(`Reduce ${Math.round((c.before.targetDuration ?? 0) / 60)}m → ${Math.round((c.after.targetDuration ?? 0) / 60)}m`);
                                                    }
                                                    return <div key={`${c.workoutId}-${idx}`}>• {parts.join(' & ') || `Update ${c.after.scheduledDate}`}</div>;
                                                })}
                                            </div>
                                            {Array.isArray(preview.preview.safetyAdvisories) && preview.preview.safetyAdvisories.length > 0 && (
                                                <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-300 flex items-start gap-1.5">
                                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                                    <div>
                                                        {preview.preview.safetyAdvisories.map((a, i) => (
                                                            <div key={i}>{a.message || a.code}</div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                            <div className="flex justify-end pt-1">
                                                <button
                                                    type="button"
                                                    disabled={applying}
                                                    onClick={handleApplyRebalance}
                                                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                                >
                                                    <Check className="w-3.5 h-3.5" />
                                                    {applying ? 'Applying...' : 'Apply Changes'}
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );

    if (typeof document !== 'undefined') {
        return createPortal(modalContent, document.body);
    }

    return modalContent;
}
