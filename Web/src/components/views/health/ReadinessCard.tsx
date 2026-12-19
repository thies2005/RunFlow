'use client';

import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Heart, HeartPulse, Moon, Activity, Zap, RefreshCw, AlertTriangle, MessageSquare, Check } from 'lucide-react';
import { getCurrentUtcDayKey, toUtcDayKey } from '@/lib/health/dates';
import { hasReadinessScore } from '@/lib/readiness/score';
import { useCoachDrawer } from '@/components/providers/CoachDrawerProvider';

interface DailyReadiness {
    id: string;
    date: string;
    compositeScore: number;
    state: string;
    confidence: string;
    componentScores: Record<string, number> | null;
    reasons: string[] | null;
    hrvJson?: {
        todayHrv?: number;
        rmssdMs?: number;
        baselineHrv?: number;
        hrvDelta?: number;
        trendDirection?: string;
    } | null;
    computedAt: string | null;
    syncedAt: string | null;
}

interface AdaptedWorkout {
    id: string;
    originalWorkoutId: string;
    originalType: string;
    adaptedType: string;
    adaptationType: string;
    originalTargetDuration: number;
    adaptedTargetDuration: number | null;
    originalTargetDistance: number;
    adaptedTargetDistance: number | null;
    reason: string;
    isAccepted: boolean;
}

const STATE_LABELS: Record<string, string> = {
    EXCELLENT: 'Excellent',
    GOOD: 'Good',
    MODERATE: 'Moderate',
    REDUCED: 'Reduced',
    REST: 'Rest',
    UNAVAILABLE: 'Unavailable',
};

function getScoreColor(score: number): string {
    if (score >= 85) return 'text-positive';
    if (score >= 70) return 'text-positive';
    if (score >= 50) return 'text-workout-tempo';
    if (score >= 30) return 'text-workout-tempo';
    return 'text-negative';
}

function getScoreRing(score: number): string {
    if (score >= 85) return 'border-positive/40 bg-positive/5';
    if (score >= 70) return 'border-positive/40 bg-positive/5';
    if (score >= 50) return 'border-workout-tempo/40 bg-workout-tempo/5';
    if (score >= 30) return 'border-workout-tempo/40 bg-workout-tempo/5';
    return 'border-negative/40 bg-negative/5';
}

function getChartStroke(score: number): string {
    if (score >= 85) return 'var(--positive)';
    if (score >= 70) return 'var(--positive)';
    if (score >= 50) return 'var(--workout-tempo)';
    if (score >= 30) return 'var(--workout-tempo)';
    return 'var(--negative)';
}

interface ReadinessCardProps {
    tsb?: number | null;
    workloadRatio?: number | null;
    hasLoad?: boolean;
    deferFetch?: boolean;
}

export default function ReadinessCard({ tsb = null, workloadRatio = null, hasLoad, deferFetch = false }: ReadinessCardProps = {}) {
    const queryClient = useQueryClient();
    const { openCoach } = useCoachDrawer();
    const today = getCurrentUtcDayKey();
    const now = new Date();
    const sixDaysAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6));
    const startKey = toUtcDayKey(sixDaysAgo);

    const { data: daily, isLoading: isDailyQueryLoading, isError, error, refetch } = useQuery({
        queryKey: ['readiness-daily', today],
        queryFn: async () => {
            const res = await fetch(`/api/health/readiness/daily?date=${today}`);
            if (!res.ok) throw new Error('Failed to fetch readiness');
            return res.json() as Promise<DailyReadiness | null>;
        },
        enabled: !deferFetch,
        staleTime: 60_000,
    });
    const isLoading = deferFetch || isDailyQueryLoading;

    const { data: history = [], isLoading: isHistoryLoading } = useQuery({
        queryKey: ['readiness-history', startKey, today],
        queryFn: async () => {
            const res = await fetch(`/api/health/readiness/history?start=${startKey}&end=${today}`);
            if (!res.ok) throw new Error('Failed to fetch history');
            return res.json() as Promise<DailyReadiness[]>;
        },
        enabled: !deferFetch,
        staleTime: 60_000,
    });

    const latestScoredHistory = [...history].reverse().find(hasReadinessScore) ?? null;
    const effectiveDaily: DailyReadiness | null = hasReadinessScore(daily)
        ? daily
        : daily ? null : latestScoredHistory;
    const effectiveDateKey = effectiveDaily?.date?.slice(0, 10) ?? null;
    const isFromPriorDay = Boolean(effectiveDateKey && effectiveDateKey !== today);

    const { data: adaptation } = useQuery({
        queryKey: ['readiness-adaptation', today],
        queryFn: async () => {
            try {
                const res = await fetch(`/api/health/readiness/adaptation?date=${today}`);
                if (res.status === 404) return null;
                if (!res.ok) return null;
                return res.json() as Promise<AdaptedWorkout | null>;
            } catch {
                return null;
            }
        },
        retry: false,
        enabled: hasReadinessScore(daily),
    });

    const adaptMutation = useMutation({
        mutationFn: async (action: 'APPLY' | 'RESTORE') => {
            if (!adaptation?.id) throw new Error('No adaptation selected');
            const res = await fetch('/api/health/readiness/adaptation', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    adaptationId: adaptation.id,
                    action,
                }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || 'Failed to update adaptation');
            }
            return res.json() as Promise<AdaptedWorkout>;
        },
        onSuccess: (updated) => {
            queryClient.setQueryData(['readiness-adaptation', today], updated);
            queryClient.invalidateQueries({ queryKey: ['readiness-adaptation'] });
            queryClient.invalidateQueries({ queryKey: ['readiness-daily'] });
            queryClient.invalidateQueries({ queryKey: ['readiness-today'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard-data'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['goals'] });
            queryClient.invalidateQueries({ queryKey: ['plans'] });
            queryClient.invalidateQueries({ queryKey: ['plan-advanced'] });
            queryClient.invalidateQueries({ queryKey: ['workouts'] });
            queryClient.invalidateQueries({ queryKey: ['plan'] });
        },
    });

    if (isLoading || (!hasReadinessScore(daily) && isHistoryLoading)) {
        return (
            <div className="glass-card p-5">
                <div className="flex items-center gap-2 mb-4">
                    <div className="w-4 h-4 rounded bg-line" />
                    <div className="w-24 h-3 rounded bg-line" />
                </div>
                <div className="flex items-center gap-5">
                    <div className="w-20 h-20 rounded-full bg-background-tertiary" />
                    <div className="flex-1 space-y-2">
                        <div className="w-20 h-4 rounded bg-line" />
                        <div className="w-32 h-3 rounded bg-background-tertiary" />
                    </div>
                </div>
                <div className="grid grid-cols-4 gap-2 mt-4">
                    {Array.from({ length: 4 }).map((_, i) => (
                        <div key={i} className="flex flex-col items-center gap-1">
                            <div className="w-3.5 h-3.5 rounded bg-line" />
                            <div className="w-8 h-2 rounded bg-background-tertiary" />
                            <div className="w-6 h-3 rounded bg-line" />
                        </div>
                    ))}
                </div>
                <div className="h-16 mt-4 rounded bg-background-tertiary" />
            </div>
        );
    }

    if (isError) {
        return (
            <div className="glass-card border-negative/20 bg-negative/5 p-4">
                <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-negative shrink-0 mt-0.5" />
                    <div className="flex-1">
                        <p className="text-sm font-semibold text-negative">Readiness unavailable</p>
                        <p className="text-xs text-foreground-muted mt-1">{(error as Error)?.message || 'Failed to load readiness data.'}</p>
                        <button
                            type="button"
                            onClick={() => refetch()}
                            className="mt-3 text-xs font-semibold text-negative bg-negative/10 border border-negative/20 px-3 py-1.5 rounded-md hover:bg-negative/20 transition-colors"
                        >
                            Retry
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    if (daily && !effectiveDaily) {
        return (
            <div className="glass-card p-5">
                <h4 className="text-xs font-semibold text-foreground-muted">Readiness</h4>
                <p className="text-sm mt-2">Insufficient data for today’s readiness score.</p>
            </div>
        );
    }

    if (!effectiveDaily) {
        const canEstimateFromLoad =
            typeof tsb === 'number' &&
            Number.isFinite(tsb) &&
            (hasLoad !== undefined ? hasLoad : (tsb !== 0 || (typeof workloadRatio === 'number' && workloadRatio > 0)));
        if (canEstimateFromLoad) {
            const loadEstimate = Math.max(15, Math.min(95, Math.round(75 + tsb * 0.8)));
            const estLabel = loadEstimate >= 70 ? 'Good' : loadEstimate >= 50 ? 'Moderate' : 'Reduced';
            return (
                <div className="glass-card p-5">
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-2">
                            <Heart className="w-4 h-4 text-negative" />
                            <h4 className="text-xs font-semibold text-foreground-muted">Readiness</h4>
                        </div>
                        <span className="text-[11px] px-2 py-0.5 rounded-[4px] bg-background-tertiary text-foreground-muted font-medium">
                            Load estimate
                        </span>
                    </div>
                    <div className="flex items-center gap-5 mb-3">
                        <div className={`w-16 h-16 rounded-full border-2 flex items-center justify-center shrink-0 ${getScoreRing(loadEstimate)}`}>
                            <span className={`text-xl font-semibold font-mono tabular-nums ${getScoreColor(loadEstimate)}`}>
                                {loadEstimate}
                            </span>
                        </div>
                        <div className="min-w-0">
                            <p className={`text-base font-semibold ${getScoreColor(loadEstimate)}`}>{estLabel}</p>
                            <p className="text-xs text-foreground-muted mt-0.5 leading-relaxed">
                                Estimated from training load (sync Health Connect for HRV/sleep)
                            </p>
                            <p className="text-[11px] font-mono text-foreground-secondary mt-1">
                                TSB {tsb >= 0 ? `+${Math.round(tsb)}` : Math.round(tsb)}
                                {typeof workloadRatio === 'number' && Number.isFinite(workloadRatio)
                                    ? ` · ACWR ${workloadRatio.toFixed(2)}`
                                    : ''}
                            </p>
                        </div>
                    </div>
                    <Link href="/settings" className="btn-secondary text-xs mt-2 min-h-[44px] sm:min-h-[32px] px-3 inline-flex items-center">
                        Connect health sync
                    </Link>
                </div>
            );
        }

        return (
            <div className="glass-card p-5">
                <div className="flex items-center gap-2 mb-3">
                    <Heart className="w-4 h-4 text-negative" />
                    <h4 className="text-xs font-semibold text-foreground-muted">Readiness</h4>
                </div>
                <p className="text-sm text-foreground-muted text-center py-6">No readiness data yet</p>
                <p className="text-xs text-foreground-secondary text-center">Complete a workout or sync health data to see your readiness score.</p>
                <div className="mt-3 flex justify-center">
                    <Link href="/settings" className="btn-secondary text-xs min-h-[44px] sm:min-h-[32px] px-3 inline-flex items-center">
                        Connect health sync
                    </Link>
                </div>
            </div>
        );
    }

    const score = effectiveDaily.compositeScore;
    const components = (effectiveDaily.componentScores || {}) as Record<string, unknown>;
    // The mobile app sends componentScores values as { score, isAvailable, reason? }
    // (see ReadinessJson.kt); older records may store plain numbers.
    const componentValue = (keys: string[]): number | null => {
        for (const key of keys) {
            const raw = components[key];
            if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
            if (raw && typeof raw === 'object' && 'score' in raw) {
                const entry = raw as { score?: unknown; isAvailable?: unknown };
                if (entry.isAvailable === false) return null;
                if (typeof entry.score === 'number' && Number.isFinite(entry.score)) return entry.score;
            }
        }
        return null;
    };
    const hrrScore = componentValue(['hrr', 'HRR']);
    const sleepScore = componentValue(['sleep', 'SLEEP', 'sleepQuality']);
    const loadScore = componentValue(['load', 'LOAD']);
    const feelScore = componentValue(['subjective', 'SUBJECTIVE']);
    const todayHrv =
        daily?.hrvJson?.todayHrv ??
        daily?.hrvJson?.rmssdMs ??
        effectiveDaily.hrvJson?.todayHrv ??
        effectiveDaily.hrvJson?.rmssdMs ??
        null;

    const chartData = history
        .filter(hasReadinessScore)
        .map((r) => ({
            date: r.date.slice(5),
            score: r.compositeScore,
        }));

    const chartColor = getChartStroke(score);
    const yesterdayKey = toUtcDayKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)));
    const priorDayLabel = effectiveDateKey === yesterdayKey ? 'Yesterday' : effectiveDateKey;

    return (
        <div className="glass-card p-5">
            <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                    <Heart className="w-4 h-4 text-negative" />
                    <h4 className="text-xs font-semibold text-foreground-muted">Readiness</h4>
                    {isFromPriorDay && priorDayLabel && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-background-tertiary text-foreground-muted font-medium">
                            {priorDayLabel}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-2">
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-background-tertiary text-foreground-muted font-medium capitalize">
                        {effectiveDaily.confidence}
                    </span>
                    {effectiveDaily.syncedAt && (
                        <span className="text-[10px] font-mono text-foreground-secondary">
                            Synced {new Date(effectiveDaily.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={() =>
                            openCoach({
                                title: 'Readiness & recovery',
                                contextType: 'readiness',
                                prompt: `My readiness ${isFromPriorDay && priorDayLabel ? `(${priorDayLabel})` : 'today'} is ${Math.round(score)}/100 (${STATE_LABELS[effectiveDaily.state] || effectiveDaily.state}${todayHrv !== null ? `, HRV ${Math.round(todayHrv)} ms` : ''}). How should I approach training and recovery today?`,
                                autoSend: true,
                            })
                        }
                        className="min-h-[44px] sm:min-h-[32px] px-3 inline-flex items-center gap-1 py-1 rounded-[3px] border border-line bg-background-secondary hover:bg-surface-hover text-[11px] font-medium text-foreground transition-colors"
                    >
                        <MessageSquare className="w-3 h-3 text-accent-orange" aria-hidden="true" />
                        Ask Coach
                    </button>
                </div>
            </div>

            <div className="flex items-center gap-5 mb-4">
                <div className={`w-20 h-20 rounded-full border-2 flex items-center justify-center ${getScoreRing(score)}`}>
                    <span className={`text-2xl font-semibold font-mono tabular-nums ${getScoreColor(score)}`}>{Math.round(score)}</span>
                </div>
                <div>
                    <p className={`text-lg font-semibold ${getScoreColor(score)}`}>
                        {STATE_LABELS[effectiveDaily.state] || effectiveDaily.state}
                    </p>
                    {effectiveDaily.reasons && Array.isArray(effectiveDaily.reasons) && effectiveDaily.reasons.length > 0 && (
                        <p className="text-xs text-foreground-muted mt-1 leading-relaxed">{effectiveDaily.reasons[0]}</p>
                    )}
                </div>
            </div>

            <div className={`grid ${todayHrv !== null ? 'grid-cols-5' : 'grid-cols-4'} gap-2 mb-4`}>
                <ComponentIndicator icon={<Activity className="w-3.5 h-3.5" />} label="HRR" value={hrrScore} color="text-positive" />
                <ComponentIndicator icon={<Moon className="w-3.5 h-3.5" />} label="Sleep" value={sleepScore} color="text-workout-long-run" />
                <ComponentIndicator icon={<Zap className="w-3.5 h-3.5" />} label="Load" value={loadScore} color="text-workout-tempo" />
                <ComponentIndicator icon={<Heart className="w-3.5 h-3.5" />} label="Feel" value={feelScore} color="text-negative" />
                {todayHrv !== null && (
                    <div className="flex flex-col items-center gap-1">
                        <div className="text-foreground-secondary"><HeartPulse className="w-3.5 h-3.5" /></div>
                        <span className="text-[10px] text-foreground-muted">HRV</span>
                        <span className="text-sm font-semibold font-mono tabular-nums text-foreground">{Math.round(todayHrv)} ms</span>
                    </div>
                )}
            </div>

            {chartData.length > 1 && (() => {
                const w = 300;
                const h = 64;
                const padY = 6;
                const scores = chartData.map((d) => d.score);
                const minS = Math.min(...scores);
                const maxS = Math.max(...scores);
                const span = maxS - minS || 1;
                const pts = chartData.map((d, i) => {
                    const x = (i / (chartData.length - 1)) * w;
                    const y = maxS === minS ? h / 2 : h - padY - ((d.score - minS) / span) * (h - padY * 2);
                    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
                });
                const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
                const areaPath = `${linePath} L${w},${h} L0,${h} Z`;
                return (
                    <div className="h-16 mb-3" role="img" aria-label="7-day readiness trend">
                        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full h-full overflow-visible">
                            <path d={areaPath} fill={chartColor} fillOpacity={0.12} />
                            <path d={linePath} fill="none" stroke={chartColor} strokeWidth={2} vectorEffect="non-scaling-stroke" />
                        </svg>
                    </div>
                );
            })()}

            {hasReadinessScore(daily) && adaptation && (
                <div className="border border-line rounded-[3px] p-3 bg-background-tertiary mb-3">
                    <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                            <RefreshCw className="w-3.5 h-3.5 text-accent-blue" aria-hidden="true" />
                            <span className="text-xs font-semibold text-accent-blue">Adaptation</span>
                        </div>
                        {adaptation.isAccepted && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] border border-positive/30 bg-positive/10 text-[10px] font-mono text-positive">
                                <Check className="w-3 h-3" aria-hidden="true" />
                                Applied
                            </span>
                        )}
                    </div>
                    <div className="flex items-center gap-3 text-xs text-foreground-muted">
                        <span className="capitalize">{adaptation.originalType.replace(/_/g, ' ')}</span>
                        <span className="text-foreground-secondary">&rarr;</span>
                        <span className="capitalize text-foreground font-medium">{adaptation.adaptedType.replace(/_/g, ' ')}</span>
                    </div>
                    {adaptation.adaptedTargetDuration != null && adaptation.originalTargetDuration > 0 && (
                        <p className="text-[11px] font-mono tabular-nums text-foreground-muted mt-1">
                            {adaptation.originalTargetDuration}min &rarr; {adaptation.adaptedTargetDuration}min
                        </p>
                    )}
                    {adaptation.reason && (
                        <p className="text-[11px] text-foreground-muted mt-1">{adaptation.reason}</p>
                    )}
                    {adaptMutation.isError && (
                        <p role="alert" className="text-[11px] text-negative mt-2">
                            {(adaptMutation.error as Error)?.message || 'Failed to update adaptation.'}
                        </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-3 pt-2 border-t border-line">
                        {!adaptation.isAccepted ? (
                            <button
                                type="button"
                                disabled={adaptMutation.isPending}
                                onClick={() => adaptMutation.mutate('APPLY')}
                                className="px-2.5 py-1 rounded-[3px] bg-[var(--primary-button-bg)] text-[var(--primary-button-fg)] text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity"
                            >
                                {adaptMutation.isPending ? 'Applying...' : 'Apply adaptation'}
                            </button>
                        ) : (
                            <button
                                type="button"
                                disabled={adaptMutation.isPending}
                                onClick={() => adaptMutation.mutate('RESTORE')}
                                className="px-2.5 py-1 rounded-[3px] border border-line bg-background hover:bg-surface-hover text-xs font-medium text-foreground disabled:opacity-50 transition-colors"
                            >
                                {adaptMutation.isPending ? 'Restoring...' : 'Undo adaptation'}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() =>
                                openCoach({
                                    title: 'Workout adaptation',
                                    contextType: 'readiness',
                                    prompt: `My readiness is ${Math.round(score)}/100 and my plan suggests adapting ${adaptation.originalType.replace(/_/g, ' ')} to ${adaptation.adaptedType.replace(/_/g, ' ')}${adaptation.reason ? ` (${adaptation.reason})` : ''}. Should I apply this change?`,
                                    autoSend: true,
                                })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[3px] border border-line bg-background hover:bg-surface-hover text-xs font-medium text-foreground-muted hover:text-foreground transition-colors"
                        >
                            <MessageSquare className="w-3 h-3 text-accent-orange" aria-hidden="true" />
                            Ask Coach
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

function ComponentIndicator({ icon, label, value, color }: { icon: React.ReactNode; label: string; value: number | null; color: string }) {
    return (
        <div className="flex flex-col items-center gap-1">
            <div className={color}>{icon}</div>
            <span className="text-[10px] text-foreground-muted">{label}</span>
            <span className="text-sm font-semibold font-mono tabular-nums text-foreground">{value !== null ? Math.round(value) : '\u2014'}</span>
        </div>
    );
}
