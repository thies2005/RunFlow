'use client';

import { coachProposalKey } from '@/lib/plans/coach-proposal';
import type { PlanChangeOperation } from '@/lib/plans/plan-change';
import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, MapPin, Activity as ActivityIcon, TrendingDown, TrendingUp, CalendarClock, Check, Undo2, AlertTriangle, ExternalLink, Sparkles } from 'lucide-react';

export interface CoachVisualCardData {
    type: 'workout_comparison' | 'decoupling_trends' | 'plan_change_proposal' | 'advanced_plan_editor' | 'plan_draft_proposal';
    data: Record<string, unknown>;
}

interface ComparisonWorkout {
    id: string;
    name: string;
    date: string;
    locationLabel?: string | null;
    distanceKm: number;
    durationMin: number;
    avgPaceFormatted: string;
    avgHr: number | null;
    aerobicDecoupling: number | null;
    elevGainM: number;
}

interface SplitComparison {
    km: number;
    paceA: number;
    paceB: number;
    paceDeltaSec: number;
    hrA: number | null;
    hrB: number | null;
    hrDeltaBpm: number | null;
}

interface ComparisonPayload {
    activityA: ComparisonWorkout;
    activityB: ComparisonWorkout;
    deltas: {
        distanceKm: number;
        durationMin: number;
        paceSecPerKm: number | null;
        avgHrBpm: number | null;
        decouplingPct: number | null;
        efficiencyPct: number | null;
        elevGainM: number;
    };
    splitComparisons?: SplitComparison[];
}

interface DecouplingPoint {
    date: string;
    name: string;
    decouplingPct: number;
    efficiencyFactor: number | null;
}

interface DecouplingPayload {
    sport: 'RUN' | 'RIDE';
    days: number;
    sampleCount: number;
    avgDecouplingPct: number;
    avgEfficiencyFactor: number | null;
    efficiencyUnit: string;
    trendDeltaPct: number;
    points: DecouplingPoint[];
}

function WorkoutComparisonCard({ data }: { data: ComparisonPayload }) {
    if (!data?.activityA || !data?.activityB || !data?.deltas) return null;
    const { activityA, activityB, deltas, splitComparisons = [] } = data;
    const hrSplits = splitComparisons.filter(
        (s) => typeof s?.hrA === 'number' && Number.isFinite(s.hrA) && typeof s?.hrB === 'number' && Number.isFinite(s.hrB)
    );

    // Compute inline SVG HR overlay sparkline bounds
    let svgContent: React.ReactNode = null;
    if (hrSplits.length >= 2) {
        const allHrs = hrSplits.flatMap((s) => [s.hrA as number, s.hrB as number]);
        const minHr = Math.min(...allHrs) - 4;
        const maxHr = Math.max(...allHrs) + 4;
        const span = Math.max(10, maxHr - minHr);
        const w = 320;
        const h = 76;
        const padX = 8;
        const padY = 8;
        const toX = (i: number) => padX + (i / (hrSplits.length - 1)) * (w - padX * 2);
        const toY = (v: number) => h - padY - ((v - minHr) / span) * (h - padY * 2);

        const pathA = hrSplits.map((s, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(s.hrA as number).toFixed(1)}`).join(' ');
        const pathB = hrSplits.map((s, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(s.hrB as number).toFixed(1)}`).join(' ');

        svgContent = (
            <div className="mt-3 pt-2.5 border-t border-line">
                <div className="flex items-center justify-between text-[11px] text-foreground-muted mb-1.5">
                    <span>Split-by-split HR ({hrSplits.length} splits)</span>
                    <div className="flex items-center gap-3">
                        <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-full bg-[var(--accent-orange)]" />
                            {activityA.date}
                        </span>
                        <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-full bg-[var(--accent-cobalt)]" />
                            {activityB.date}
                        </span>
                    </div>
                </div>
                <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-16 overflow-visible" role="img" aria-label="Heart rate comparison chart">
                    <path d={pathB} fill="none" stroke="var(--accent-cobalt, #3b82f6)" strokeWidth="2" strokeDasharray="3 2" opacity="0.85" />
                    <path d={pathA} fill="none" stroke="var(--accent-orange, #f97316)" strokeWidth="2.2" />
                </svg>
            </div>
        );
    }

    const paceDeltaLabel =
        deltas.paceSecPerKm !== null
            ? `${deltas.paceSecPerKm > 0 ? '+' : ''}${deltas.paceSecPerKm}s/km`
            : '—';
    const hrDeltaLabel =
        deltas.avgHrBpm !== null
            ? `${deltas.avgHrBpm > 0 ? '+' : ''}${deltas.avgHrBpm} bpm`
            : '—';
    const decDeltaLabel =
        deltas.decouplingPct !== null
            ? `${deltas.decouplingPct > 0 ? '+' : ''}${deltas.decouplingPct}%`
            : '—';

    return (
        <div className="my-2.5 rounded-md border border-line bg-background-tertiary/70 p-3 text-xs">
            <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                    <ActivityIcon className="w-3.5 h-3.5 text-accent-orange" aria-hidden="true" />
                    <span>1-to-1 Workout Comparison</span>
                </div>
                {deltas.efficiencyPct !== null && (
                    <span
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded font-mono text-[11px] ${
                            deltas.efficiencyPct >= 0
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-amber-500/15 text-amber-400'
                        }`}
                    >
                        {deltas.efficiencyPct >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        EF {deltas.efficiencyPct > 0 ? '+' : ''}{deltas.efficiencyPct}%
                    </span>
                )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2.5">
                {[
                    { tag: 'A', w: activityA, dot: 'bg-[var(--accent-orange)]' },
                    { tag: 'B', w: activityB, dot: 'bg-[var(--accent-cobalt)]' },
                ].map(({ tag, w, dot }) => (
                    <div key={tag} className="rounded bg-background-secondary/80 border border-line/70 px-2.5 py-2">
                        <div className="flex items-center gap-1.5 font-medium text-foreground truncate">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${dot}`} />
                            <span className="truncate">{w.name}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] text-foreground-muted">
                            <span className="font-mono">{w.date}</span>
                            {w.locationLabel && (
                                <span className="inline-flex items-center gap-0.5">
                                    <MapPin className="w-2.5 h-2.5" />
                                    {w.locationLabel}
                                </span>
                            )}
                        </div>
                    </div>
                ))}
            </div>

            <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse font-mono tabular-nums text-[11px]">
                    <thead>
                        <tr className="text-foreground-muted border-b border-line">
                            <th className="py-1 pr-2 font-medium">Metric</th>
                            <th className="py-1 px-2 font-medium">A</th>
                            <th className="py-1 px-2 font-medium">B</th>
                            <th className="py-1 pl-2 font-medium text-right">Delta (A−B)</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60 text-foreground">
                        <tr>
                            <td className="py-1 pr-2 text-foreground-muted font-sans">Distance</td>
                            <td className="py-1 px-2">{activityA.distanceKm} km</td>
                            <td className="py-1 px-2">{activityB.distanceKm} km</td>
                            <td className="py-1 pl-2 text-right">{deltas.distanceKm > 0 ? '+' : ''}{deltas.distanceKm} km</td>
                        </tr>
                        <tr>
                            <td className="py-1 pr-2 text-foreground-muted font-sans">Avg Pace</td>
                            <td className="py-1 px-2">{activityA.avgPaceFormatted}</td>
                            <td className="py-1 px-2">{activityB.avgPaceFormatted}</td>
                            <td className={`py-1 pl-2 text-right ${deltas.paceSecPerKm !== null && deltas.paceSecPerKm < 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>
                                {paceDeltaLabel}
                            </td>
                        </tr>
                        <tr>
                            <td className="py-1 pr-2 text-foreground-muted font-sans">Avg HR</td>
                            <td className="py-1 px-2">{activityA.avgHr != null ? `${activityA.avgHr} bpm` : '—'}</td>
                            <td className="py-1 px-2">{activityB.avgHr != null ? `${activityB.avgHr} bpm` : '—'}</td>
                            <td className={`py-1 pl-2 text-right ${deltas.avgHrBpm !== null && deltas.avgHrBpm < 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>
                                {hrDeltaLabel}
                            </td>
                        </tr>
                        <tr>
                            <td className="py-1 pr-2 text-foreground-muted font-sans">Decoupling</td>
                            <td className="py-1 px-2">{activityA.aerobicDecoupling !== null ? `${activityA.aerobicDecoupling}%` : '—'}</td>
                            <td className="py-1 px-2">{activityB.aerobicDecoupling !== null ? `${activityB.aerobicDecoupling}%` : '—'}</td>
                            <td className={`py-1 pl-2 text-right ${deltas.decouplingPct !== null && deltas.decouplingPct < 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>
                                {decDeltaLabel}
                            </td>
                        </tr>
                        <tr>
                            <td className="py-1 pr-2 text-foreground-muted font-sans">Elevation</td>
                            <td className="py-1 px-2">+{activityA.elevGainM} m</td>
                            <td className="py-1 px-2">+{activityB.elevGainM} m</td>
                            <td className="py-1 pl-2 text-right">{deltas.elevGainM > 0 ? '+' : ''}{deltas.elevGainM} m</td>
                        </tr>
                    </tbody>
                </table>
            </div>

            {svgContent}
        </div>
    );
}

function DecouplingTrendCard({ data }: { data: DecouplingPayload }) {
    if (!data || !Array.isArray(data.points)) return null;
    const { sport, days, sampleCount, avgDecouplingPct, avgEfficiencyFactor, efficiencyUnit, trendDeltaPct } = data;
    const points = data.points.filter((p) => typeof p?.decouplingPct === 'number' && Number.isFinite(p.decouplingPct));
    const safeAvgDecoupling = Number.isFinite(avgDecouplingPct) ? avgDecouplingPct : 0;
    const safeTrendDelta = Number.isFinite(trendDeltaPct) ? trendDeltaPct : 0;
    const improving = safeTrendDelta <= 0;

    // Inline SVG bar chart for decoupling values with 5% threshold line
    const w = 320;
    const h = 72;
    const maxVal = Math.max(10, ...points.map((p) => Math.abs(p.decouplingPct)));
    const yFive = h - (5 / maxVal) * (h - 12) - 4;
    const barW = points.length > 0 ? Math.max(4, Math.min(18, (w - 16) / points.length - 3)) : 8;

    return (
        <div className="my-2.5 rounded-md border border-line bg-background-tertiary/70 p-3 text-xs">
            <div className="flex items-center justify-between gap-2 mb-2">
                <span className="font-semibold text-foreground">
                    {sport === 'RIDE' ? 'Cycling Pw:HR' : 'Running Pa:HR'} Decoupling ({days}d · {sampleCount} sessions)
                </span>
                <span
                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded font-mono text-[11px] ${
                        improving ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                    }`}
                >
                    {improving ? <ArrowDownRight className="w-3 h-3" /> : <ArrowUpRight className="w-3 h-3" />}
                    {safeTrendDelta > 0 ? '+' : ''}{safeTrendDelta}%
                </span>
            </div>

            <div className="grid grid-cols-2 gap-2 mb-2.5 font-mono tabular-nums">
                <div className="rounded bg-background-secondary/80 border border-line/70 px-2.5 py-1.5">
                    <div className="text-[10px] text-foreground-muted font-sans">Avg Decoupling</div>
                    <div className={`text-sm font-semibold ${safeAvgDecoupling <= 5 ? 'text-emerald-600 dark:text-emerald-400' : safeAvgDecoupling <= 8 ? 'text-amber-600 dark:text-amber-400' : 'text-negative'}`}>
                        {safeAvgDecoupling}%
                    </div>
                </div>
                <div className="rounded bg-background-secondary/80 border border-line/70 px-2.5 py-1.5">
                    <div className="text-[10px] text-foreground-muted font-sans">Avg EF ({efficiencyUnit})</div>
                    <div className="text-sm font-semibold text-foreground">{avgEfficiencyFactor ?? '—'}</div>
                </div>
            </div>

            {points.length >= 2 && (
                <div>
                    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-16 overflow-visible" role="img" aria-label="Aerobic decoupling trend">
                        <line x1="0" y1={yFive} x2={w} y2={yFive} stroke="currentColor" strokeOpacity="0.25" strokeDasharray="3 3" />
                        {points.map((p, idx) => {
                            const x = 8 + idx * ((w - 16) / points.length);
                            const barH = Math.max(3, (Math.max(0, p.decouplingPct) / maxVal) * (h - 12));
                            const fill = p.decouplingPct <= 5 ? '#10b981' : p.decouplingPct <= 8 ? '#f59e0b' : '#ef4444';
                            return (
                                <rect
                                    key={`${p.date}-${idx}`}
                                    x={x}
                                    y={h - barH - 4}
                                    width={barW}
                                    height={barH}
                                    rx="2"
                                    fill={fill}
                                    opacity="0.85"
                                >
                                    <title>{`${p.date}: ${p.name} (${p.decouplingPct}%)`}</title>
                                </rect>
                            );
                        })}
                    </svg>
                    <div className="flex justify-between text-[10px] text-foreground-muted mt-0.5">
                        <span>{points[0].date}</span>
                        <span>5% durability line</span>
                        <span>{points[points.length - 1].date}</span>
                    </div>
                </div>
            )}
        </div>
    );
}

type PlanChangeState = { scheduledDate: string; targetDuration: number | null; targetDistance?: number | null };
type PlanChangeContent = { customName?: string | null; workoutType?: string; description?: string };

interface PlanChangeEntry {
    action?: PlanChangeOperation['type'];
    contentBefore?: PlanChangeContent;
    contentAfter?: PlanChangeContent;
    workoutId: string;
    before: PlanChangeState;
    after: PlanChangeState;
}

interface PlanChangeProposalPayload {
    goalId: string;
    reason?: string;
    operations: PlanChangeOperation[];
    basePlanRevision: number;
    proposalHash: string;
    receiptId?: string;
    undone?: boolean;
    changes: PlanChangeEntry[];
    safetyAdvisories?: Array<{ code?: string; message?: string; severity?: string }>;
}

function PlanChangeProposalCard({ data }: { data: PlanChangeProposalPayload }) {
    const queryClient = useQueryClient();
    const inFlightRef = useRef(false);
    const [status, setStatus] = useState<'idle' | 'applying' | 'applied' | 'undoing' | 'undone' | 'error'>(
        data?.undone ? 'undone' : data?.receiptId ? 'applied' : 'idle'
    );
    const [receiptId, setReceiptId] = useState<string | null>(data?.receiptId ?? null);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);

    if (!data?.goalId || !Array.isArray(data.operations) || !data.proposalHash) return null;

    async function invalidatePlanCaches() {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['plans'] }),
            queryClient.invalidateQueries({ queryKey: ['plan'] }),
            queryClient.invalidateQueries({ queryKey: ['goals'] }),
            queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
            queryClient.invalidateQueries({ queryKey: ['dashboard-data'] }),
            queryClient.invalidateQueries({ queryKey: ['plan-advanced', data.goalId] }),
            queryClient.invalidateQueries({ queryKey: ['chat-history'] }),
        ]);
    }

    async function handleApply() {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        setStatus('applying');
        setErrorMsg(null);
        try {
            const res = await fetch(`/api/plan-advanced/${data.goalId}/plan-change/apply`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    operations: data.operations,
                    expectedPlanRevision: data.basePlanRevision,
                    proposalHash: data.proposalHash,
                    idempotencyKey: coachProposalKey(data.proposalHash),
                }),
            });
            const body = await res.json().catch(() => ({}));
            if (res.status === 409) {
                setStatus('error');
                setErrorMsg('Your training plan changed since this proposal was created. Ask the coach to re-propose.');
                return;
            }
            if (!res.ok) {
                setStatus('error');
                setErrorMsg(body.error || 'Failed to apply plan change.');
                return;
            }
            setReceiptId(body.receiptId ?? body.receipt?.id ?? null);
            setStatus(body.undone ? 'undone' : 'applied');
            await invalidatePlanCaches();
        } catch {
            setStatus('error');
            setErrorMsg('Could not confirm the change. Retry this proposal safely or reload to check its status.');
        } finally {
            inFlightRef.current = false;
        }
    }

    async function handleUndo() {
        if (!receiptId || inFlightRef.current) return;
        inFlightRef.current = true;
        setStatus('undoing');
        setErrorMsg(null);
        try {
            const res = await fetch(`/api/plan-advanced/${data.goalId}/plan-change/undo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ receiptId }),
            });
            if (res.status === 409) {
                setStatus('applied');
                setErrorMsg('This plan changed after the adjustment was applied and can no longer be automatically undone.');
                return;
            }
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                setStatus('applied');
                setErrorMsg(body.error || 'Could not undo plan change.');
                return;
            }
            setStatus('undone');
            await invalidatePlanCaches();
        } catch {
            setStatus('applied');
            setErrorMsg('Network error undoing plan change.');
        } finally {
            inFlightRef.current = false;
        }
    }

    return (
        <div className="rounded-lg border border-accent-blue/30 bg-background-tertiary/90 p-3.5 text-xs shadow-sm space-y-2.5">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                    <CalendarClock className="w-3.5 h-3.5 text-accent-blue" />
                    Proposed Plan Adjustment
                </span>
                <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono text-foreground-muted">
                        {data.changes?.length ?? data.operations.length} change{(data.changes?.length ?? data.operations.length) === 1 ? '' : 's'}
                    </span>
                    <Link
                        href={`/plan-advanced/${encodeURIComponent(data.goalId)}`}
                        className="inline-flex items-center gap-1 text-[11px] text-accent-blue hover:underline"
                    >
                        Advanced Editor
                        <ExternalLink className="w-3 h-3" />
                    </Link>
                </div>
            </div>

            {data.reason && <p className="text-foreground-muted leading-relaxed">{data.reason}</p>}

            {Array.isArray(data.changes) && data.changes.length > 0 && (
                <div className="space-y-1 rounded bg-background-secondary/80 border border-line/70 p-2 font-mono text-[11px]">
                    {data.changes.map((c, idx) => {
                        if (!c?.before || !c?.after) return null;
                        const action = c.action;
                        const title = c.contentAfter?.customName
                            || c.contentBefore?.customName
                            || c.contentAfter?.workoutType?.replace(/_/g, ' ')
                            || c.contentBefore?.workoutType?.replace(/_/g, ' ')
                            || '';
                        const dateChanged = c.before.scheduledDate !== c.after.scheduledDate;
                        const durChanged = c.before.targetDuration !== c.after.targetDuration;
                        const distChanged = c.before.targetDistance !== c.after.targetDistance;
                        const parts: string[] = [];
                        if (action === 'ADD') {
                            const metrics: string[] = [];
                            if (c.after.targetDistance) metrics.push(`${(c.after.targetDistance / 1000).toFixed(1)} km`);
                            if (c.after.targetDuration) metrics.push(`${Math.round(c.after.targetDuration / 60)}m`);
                            parts.push(`Add ${title || 'Workout'} on ${c.after.scheduledDate}${metrics.length ? ` (${metrics.join(', ')})` : ''}`);
                        } else if (action === 'DELETE') {
                            parts.push(`Delete ${title || 'Workout'} on ${c.before.scheduledDate}`);
                        } else if (action === 'MODIFY') {
                            if (dateChanged) parts.push(`${c.before.scheduledDate} → ${c.after.scheduledDate}`);
                            if (distChanged && c.after.targetDistance != null) parts.push(`${(c.after.targetDistance / 1000).toFixed(1)} km`);
                            if (durChanged && c.after.targetDuration != null) parts.push(`${Math.round(c.after.targetDuration / 60)}m`);
                            if (c.contentAfter?.description && c.contentAfter.description !== c.contentBefore?.description) {
                                parts.push(c.contentAfter.description.slice(0, 60));
                            }
                            if (parts.length === 0) parts.push(`Edit ${title || 'workout'} on ${c.after.scheduledDate}`);
                            else parts.unshift(`Edit ${title || 'workout'}:`);
                        } else {
                            if (dateChanged) parts.push(`Move: ${c.before.scheduledDate} → ${c.after.scheduledDate}`);
                            if (durChanged) parts.push(`Reduce: ${Math.round((c.before.targetDuration ?? 0) / 60)}m → ${Math.round((c.after.targetDuration ?? 0) / 60)}m`);
                        }
                        const badgeClass = action === 'ADD'
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : action === 'DELETE'
                                ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                : action === 'MODIFY'
                                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                    : 'bg-accent-blue/15 text-accent-blue';
                        return (
                            <div key={`${c.workoutId}-${idx}`} className="flex flex-wrap items-center gap-1.5">
                                {action && (
                                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${badgeClass}`}>
                                        {action}
                                    </span>
                                )}
                                <span className="text-foreground">
                                    {parts.length > 0 ? parts.join(' · ') : `Update on ${c.after.scheduledDate}`}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}

            {Array.isArray(data.safetyAdvisories) && data.safetyAdvisories.length > 0 && (
                <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-300 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <div>
                        {data.safetyAdvisories.map((a, i) => (
                            <div key={i}>{a.message || a.code}</div>
                        ))}
                    </div>
                </div>
            )}

            {errorMsg && (
                <div role="alert" className="rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-700 dark:text-rose-300">
                    {errorMsg}
                </div>
            )}

            <div aria-live="polite" className="flex items-center gap-2 pt-1">
                {status === 'applied' || status === 'undoing' ? (
                    <>
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                            <Check className="w-3.5 h-3.5" />
                            Applied to plan
                        </span>
                        {receiptId && (
                            <button
                                type="button"
                                disabled={status === 'undoing'}
                                onClick={handleUndo}
                                className="ml-auto min-h-8 inline-flex items-center gap-1 rounded border border-line px-2.5 py-1 text-[11px] text-foreground-muted hover:text-foreground hover:bg-surface-hover disabled:opacity-50"
                            >
                                <Undo2 className="w-3 h-3" />
                                {status === 'undoing' ? 'Undoing...' : 'Undo'}
                            </button>
                        )}
                    </>
                ) : status === 'undone' ? (
                    <span className="text-foreground-muted">Change undone.</span>
                ) : (
                    <button
                        type="button"
                        disabled={status === 'applying'}
                        onClick={handleApply}
                        className="inline-flex items-center gap-1.5 rounded bg-accent-blue px-3 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
                    >
                        <Check className="w-3.5 h-3.5" />
                        {status === 'applying' ? 'Applying...' : 'Approve & Apply to Plan'}
                    </button>
                )}
            </div>
        </div>
    );
}

interface AdvancedEditorPayload {
    goalId?: string;
    url?: string;
    title?: string;
    reason?: string;
}

function AdvancedPlanEditorCard({ data }: { data: AdvancedEditorPayload }) {
    const href =
        typeof data?.url === 'string' && data.url.startsWith('/plan-advanced')
            ? data.url
            : data?.goalId
                ? `/plan-advanced/${encodeURIComponent(data.goalId)}`
                : '/plan-advanced';

    return (
        <div className="rounded-lg border border-accent-orange/35 bg-accent-orange/10 p-3.5 text-xs shadow-sm space-y-2">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
                <CalendarClock className="w-3.5 h-3.5 text-accent-orange" />
                {data?.title || 'Open Advanced Plan Editor'}
            </div>
            {data?.reason && <p className="text-foreground-muted leading-relaxed">{data.reason}</p>}
            <div className="pt-0.5">
                <Link
                    href={href}
                    className="inline-flex items-center gap-1.5 rounded bg-accent-orange px-3 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 transition-opacity"
                >
                    Open Advanced Plan Editor
                    <ExternalLink className="w-3 h-3" />
                </Link>
            </div>
        </div>
    );
}

interface PlanDraftPhase {
    name: string;
    weeks?: number;
    focus?: string;
}

interface PlanDraftProposalPayload {
    name?: string;
    sport?: string;
    raceType?: string;
    raceDate?: string;
    weeks?: number;
    weeklyVolumeHint?: string;
    method?: string;
    phases?: PlanDraftPhase[];
    sampleWeek?: string[];
    rationale?: string;
    generatorUrl?: string;
}

function PlanDraftProposalCard({ data }: { data: PlanDraftProposalPayload }) {
    const href = typeof data?.generatorUrl === 'string' && data.generatorUrl.startsWith('/plan-generator')
        ? data.generatorUrl
        : '/plan-generator';

    return (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/5 p-3.5 text-xs shadow-sm space-y-2.5">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                    {data?.name || 'New Training Plan Blueprint'}
                </span>
                <div className="flex items-center gap-1.5 font-mono text-[10px] text-foreground-muted">
                    {data?.sport && <span className="px-1.5 py-0.5 rounded bg-background-secondary border border-line/70">{data.sport}</span>}
                    {data?.weeks && <span>{data.weeks}w</span>}
                </div>
            </div>

            {(data?.raceType || data?.raceDate || data?.weeklyVolumeHint || data?.method) && (
                <div className="flex flex-wrap gap-1.5 text-[11px] text-foreground-secondary">
                    {data.raceType && <span className="px-2 py-0.5 rounded bg-background-secondary border border-line/60">{data.raceType.replace(/_/g, ' ')}</span>}
                    {data.raceDate && <span className="px-2 py-0.5 rounded bg-background-secondary border border-line/60 font-mono">Race: {data.raceDate}</span>}
                    {data.weeklyVolumeHint && <span className="px-2 py-0.5 rounded bg-background-secondary border border-line/60">{data.weeklyVolumeHint}</span>}
                    {data.method && <span className="px-2 py-0.5 rounded bg-background-secondary border border-line/60">{data.method}</span>}
                </div>
            )}

            {data?.rationale && <p className="text-foreground-muted leading-relaxed">{data.rationale}</p>}

            {Array.isArray(data?.phases) && data.phases.length > 0 && (
                <div className="space-y-1 rounded bg-background-secondary/80 border border-line/70 p-2 text-[11px]">
                    <div className="font-semibold text-foreground-secondary text-[10px] uppercase tracking-wider">Phases</div>
                    {data.phases.map((p, i) => (
                        <div key={i} className="flex items-baseline justify-between gap-2">
                            <span className="font-medium text-foreground">{p.name}{p.weeks ? ` (${p.weeks}w)` : ''}</span>
                            {p.focus && <span className="text-foreground-muted truncate">{p.focus}</span>}
                        </div>
                    ))}
                </div>
            )}

            {Array.isArray(data?.sampleWeek) && data.sampleWeek.length > 0 && (
                <div className="space-y-0.5 rounded bg-background-secondary/80 border border-line/70 p-2 font-mono text-[11px]">
                    <div className="font-sans font-semibold text-foreground-secondary text-[10px] uppercase tracking-wider mb-1">Sample Week</div>
                    {data.sampleWeek.map((line, i) => (
                        <div key={i} className="text-foreground">{line}</div>
                    ))}
                </div>
            )}

            <div className="pt-0.5">
                <Link
                    href={href}
                    className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 transition-opacity"
                >
                    Open Plan Generator
                    <ExternalLink className="w-3 h-3" />
                </Link>
            </div>
        </div>
    );
}

export default function CoachVisualCards({ cards }: { cards: CoachVisualCardData[] }) {
    if (!cards || cards.length === 0) return null;

    return (
        <div className="space-y-2 mb-2">
            {cards.map((card, idx) => {
                if (card.type === 'workout_comparison') {
                    return <WorkoutComparisonCard key={`cmp-${idx}`} data={card.data as unknown as ComparisonPayload} />;
                }
                if (card.type === 'decoupling_trends') {
                    return <DecouplingTrendCard key={`dec-${idx}`} data={card.data as unknown as DecouplingPayload} />;
                }
                if (card.type === 'plan_change_proposal') {
                    const proposal = card.data as unknown as PlanChangeProposalPayload;
                    return <PlanChangeProposalCard key={`plan-${proposal?.proposalHash ?? idx}-${proposal?.receiptId ?? "pending"}-${!!proposal?.undone}`} data={proposal} />;
                }
                if (card.type === 'advanced_plan_editor') {
                    return <AdvancedPlanEditorCard key={`adv-${idx}`} data={card.data as unknown as AdvancedEditorPayload} />;
                }
                if (card.type === 'plan_draft_proposal') {
                    return <PlanDraftProposalCard key={`draft-${idx}`} data={card.data as unknown as PlanDraftProposalPayload} />;
                }
                return null;
            })}
        </div>
    );
}
