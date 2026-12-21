'use client';

import { athleteRead } from '@/lib/activities/account';
import { useQuery } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { daysUntilRace, toLocalCalendarDate } from '@/lib/plans/calendar-date';
import { Activity, Calendar, Gauge, Target, Flame } from 'lucide-react';
import { interpretTsb } from '@/lib/metrics/fitness';
import type { AnalyticsStats, Goal, ActivityListItem } from '@/lib/types';

interface DashboardSnapshot {
    stats?: AnalyticsStats;
    goals?: { goals?: Goal[] };
    recentActivities?: { activities?: ActivityListItem[] };
}

interface CoachContextRailProps {
    onSelectPrompt: (_prompt: string) => void;
    className?: string;
    isAiPending?: boolean;
}

const PLAYBOOKS: Array<{ title: string; subtitle: string; prompt: string }> = [
    {
        title: 'Load & fatigue check',
        subtitle: 'Evaluate CTL/ATL/TSB & recovery risk',
        prompt: 'Review my current CTL, ATL, and TSB balance. Should I keep my planned intensity this week or dial back?',
    },
    {
        title: 'Last session breakdown',
        subtitle: 'Pacing, HR drift & aerobic efficiency',
        prompt: 'Analyze my most recent recorded session: pacing execution, heart-rate response, and what it implies for my next quality workout.',
    },
    {
        title: 'Race pacing strategy',
        subtitle: 'Splits & fueling for my active goal',
        prompt: 'Build a realistic pacing and carbohydrate fueling strategy for my active race goal based on my current VDOT and marathon shape.',
    },
    {
        title: 'Recovery fueling plan',
        subtitle: 'Post-workout carbs & protein target',
        prompt: 'What should I eat after today\'s session to hit my recovery carbohydrate and protein targets?',
    },
];

export default function CoachContextRail({ onSelectPrompt, className = '', isAiPending }: CoachContextRailProps) {
    const { data: session } = useSession();
    const { data, isLoading } = useQuery<DashboardSnapshot>({
        queryKey: ['coach-dashboard-context', session?.user?.id],
        queryFn: async () => {
            const res = await fetch('/api/dashboard', athleteRead(session?.user?.id));
            if (!res.ok) throw new Error('Failed to fetch athlete context');
            return res.json();
        },
        staleTime: 2 * 60 * 1000,
        enabled: !!session?.user?.id,
    });

    const stats = data?.stats;
    const goal = data?.goals?.goals?.find((g) => g.isActive) ?? data?.goals?.goals?.[0] ?? null;
    const latestActivity = data?.recentActivities?.activities?.[0] ?? null;

    const parsedRace = goal?.raceDate ? toLocalCalendarDate(goal.raceDate) : null;
    const raceDays = parsedRace && Number.isFinite(parsedRace.getTime())
        && goal?.raceDate
        ? daysUntilRace(goal.raceDate)
        : null;

    const hasLoad = typeof stats?.ctl === 'number' && typeof stats?.atl === 'number'
        && (stats.ctl > 0 || stats.atl > 0);
    const tsbVal = hasLoad && typeof stats?.tsb === 'number' ? Math.round(stats.tsb) : null;
    const tsbMeta = tsbVal !== null ? interpretTsb(tsbVal) : null;
    const acwrVal = hasLoad && typeof stats?.workloadRatio === 'number' && Number.isFinite(stats.workloadRatio)
        ? stats.workloadRatio
        : null;
    const isOverloaded = hasLoad && (
        (typeof stats?.tsb === 'number' && stats.tsb <= -30) ||
        (acwrVal !== null && acwrVal > 1.5)
    );

    return (
        <aside
            aria-label="Athlete coaching context"
            className={`flex flex-col h-full bg-background-secondary border-l border-line overflow-y-auto ${className}`}
        >
            <div className="px-4 py-3.5 border-b border-line">
                <h2 className="text-xs font-semibold text-foreground">Athlete telemetry</h2>
                <p className="text-[11px] text-foreground-muted mt-0.5">Live context shared with Coach</p>
            </div>

            <div className="p-4 space-y-4 flex-1">
                {isOverloaded && (
                    <div
                        role="status"
                        className="rounded-md border border-negative/40 bg-negative/10 p-3 text-xs text-foreground"
                    >
                        High fatigue detected — consider reducing intensity this week.
                    </div>
                )}

                {/* Active Race Goal */}
                <div className="glass-card p-3.5">
                    <div className="flex items-center justify-between gap-2 text-xs text-foreground-muted mb-1.5">
                        <span className="inline-flex items-center gap-1.5">
                            <Target className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" aria-hidden="true" />
                            Active block
                        </span>
                        {raceDays !== null && raceDays > 0 && (
                            <span className="font-mono tabular-nums text-[var(--accent-cobalt)] font-medium">
                                {raceDays}d
                            </span>
                        )}
                    </div>
                    {isLoading ? (
                        <div className="h-4 bg-background-tertiary rounded w-2/3" />
                    ) : goal ? (
                        <>
                            <p className="text-sm font-semibold text-foreground truncate">{goal.name}</p>
                            {parsedRace && Number.isFinite(parsedRace.getTime()) && (
                                <p className="text-xs font-mono tabular-nums text-foreground-muted mt-0.5">
                                    {parsedRace.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                                </p>
                            )}
                        </>
                    ) : (
                        <p className="text-xs text-foreground-muted">No active race goal</p>
                    )}
                </div>

                {/* Live Fitness & Load Grid */}
                <div className="glass-card overflow-hidden divide-y divide-line">
                    <div className={`grid ${acwrVal !== null ? 'grid-cols-3' : 'grid-cols-2'} divide-x divide-line`}>
                        <div className="p-3">
                            <div className="flex items-center gap-1 text-[11px] text-foreground-muted">
                                <Gauge className="w-3 h-3 text-[var(--accent-cobalt)]" aria-hidden="true" />
                                <span>VDOT</span>
                            </div>
                            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-foreground">
                                {stats?.vdot ? stats.vdot.toFixed(1) : '—'}
                            </p>
                        </div>
                        <div className="p-3">
                            <div className="flex items-center gap-1 text-[11px] text-foreground-muted">
                                <Flame className="w-3 h-3 text-accent-orange" aria-hidden="true" />
                                <span>Form (TSB)</span>
                            </div>
                            <p className={`mt-1 text-base font-semibold font-mono tabular-nums ${tsbMeta?.color ?? 'text-foreground'}`}>
                                {tsbVal !== null ? (tsbVal > 0 ? `+${tsbVal}` : `${tsbVal}`) : '—'}
                            </p>
                        </div>
                        {acwrVal !== null && (
                            <div className="p-3">
                                <div className="flex items-center gap-1 text-[11px] text-foreground-muted">
                                    <span>ACWR</span>
                                </div>
                                <p className={`mt-1 text-base font-semibold font-mono tabular-nums ${acwrVal > 1.5 ? 'text-negative' : 'text-foreground'}`}>
                                    {acwrVal.toFixed(2)}
                                </p>
                            </div>
                        )}
                    </div>
                    <div className="px-3 py-2.5 flex items-center justify-between text-xs font-mono tabular-nums text-foreground-muted">
                        <span>CTL <strong className="text-foreground">{hasLoad && stats ? Math.round(stats.ctl) : '—'}</strong></span>
                        <span>ATL <strong className="text-foreground">{hasLoad && stats ? Math.round(stats.atl) : '—'}</strong></span>
                        <span>Week <strong className="text-foreground">{typeof stats?.currentWeekMileage === 'number' ? `${stats.currentWeekMileage.toFixed(1)} km` : '—'}</strong></span>
                    </div>
                </div>

                {/* Latest Recorded Session */}
                {latestActivity && (
                    <div className="glass-card p-3.5">
                        <div className="flex items-center gap-1.5 text-xs text-foreground-muted mb-1.5">
                            <Activity className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" aria-hidden="true" />
                            <span>Latest session</span>
                        </div>
                        <p className="text-xs sm:text-sm font-semibold text-foreground truncate">
                            {latestActivity.name || 'Recorded activity'}
                        </p>
                        <div className="mt-1 flex items-center gap-2 text-xs font-mono tabular-nums text-foreground-muted">
                            {latestActivity.distance > 0 && <span>{(latestActivity.distance / 1000).toFixed(1)} km</span>}
                            {latestActivity.averageHr && <span>· {Math.round(latestActivity.averageHr)} bpm</span>}
                        </div>
                    </div>
                )}

                {/* Coaching Playbooks */}
                <div className="pt-1">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground mb-2">
                        <Calendar className="w-3.5 h-3.5 text-foreground-muted" aria-hidden="true" />
                        <span>Coaching playbooks</span>
                    </div>
                    <div className="space-y-1.5">
                        {PLAYBOOKS.map((pb) => (
                            <button
                                key={pb.title}
                                type="button"
                                onClick={() => onSelectPrompt(pb.prompt)}
                                disabled={isAiPending}
                                title={isAiPending ? 'Available once AI coaching is enabled' : undefined}
                                className="w-full text-left glass-card glass-card-hover px-3 py-2.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <p className="text-xs font-semibold text-foreground">{pb.title}</p>
                                <p className="text-[11px] text-foreground-muted mt-0.5">{pb.subtitle}</p>
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        </aside>
    );
}
