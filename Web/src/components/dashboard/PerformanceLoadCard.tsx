'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import {
    ResponsiveContainer,
    ComposedChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ReferenceLine,
    ReferenceArea,
} from 'recharts';
import { getRampRateSeverity, interpretTsb } from '@/lib/metrics/fitness';
import type { DashboardStatusLayoutMode } from './TrainingStatusCard';

interface FitnessPoint {
    date: string;
    ctl: number;
    atl: number;
    tsb: number;
    ctlCombined?: number;
    atlCombined?: number;
    tsbCombined?: number;
    ctlRunning?: number;
    atlRunning?: number;
    tsbRunning?: number;
    ctlBike?: number;
    atlBike?: number;
    tsbBike?: number;
}

interface HistoryResponse {
    fitnessTrend?: FitnessPoint[];
}

interface PerformanceLoadCardProps {
    layoutMode?: DashboardStatusLayoutMode;
    className?: string;
}

export default function PerformanceLoadCard({
    layoutMode = 'COMBINED_STRIP',
    className = '',
}: PerformanceLoadCardProps) {
    const { data, isLoading, isError } = useQuery<HistoryResponse>({
        queryKey: ['dashboard-pmc-12w'],
        queryFn: async () => {
            const res = await fetch('/api/analytics/history?range=12_WEEKS');
            if (!res.ok) throw new Error('Failed to load performance history');
            return res.json();
        },
        staleTime: 5 * 60 * 1000,
    });

    const sportScope: 'combined' | 'running' | 'cycling' =
        layoutMode === 'CLASSIC_RUN'
            ? 'running'
            : layoutMode === 'CYCLING_HERO'
                ? 'cycling'
                : 'combined';

    const series = useMemo(() => {
        const raw = data?.fitnessTrend ?? [];
        const slice = raw.slice(-42); // Last 6 weeks
        return slice.map((p) => {
            const ctl = sportScope === 'running'
                ? (p.ctlRunning ?? p.ctl)
                : sportScope === 'cycling'
                    ? (p.ctlBike ?? p.ctl)
                    : (p.ctlCombined ?? p.ctl);
            const atl = sportScope === 'running'
                ? (p.atlRunning ?? p.atl)
                : sportScope === 'cycling'
                    ? (p.atlBike ?? p.atl)
                    : (p.atlCombined ?? p.atl);
            const tsb = sportScope === 'running'
                ? (p.tsbRunning ?? p.tsb)
                : sportScope === 'cycling'
                    ? (p.tsbBike ?? p.tsb)
                    : (p.tsbCombined ?? p.tsb);

            let label = p.date;
            try {
                label = format(parseISO(p.date), 'MMM d');
            } catch {
                // Keep ISO string fallback
            }

            return {
                date: p.date,
                label,
                ctl: Number(ctl.toFixed(2)),
                atl: Number(atl.toFixed(2)),
                tsb: Number(tsb.toFixed(2)),
            };
        });
    }, [data, sportScope]);

    const latest = series.length > 0 ? series[series.length - 1] : null;
    const sevenDaysAgo = series.length >= 8 ? series[series.length - 8] : null;
    const hasHistory = series.some((p) => p.ctl > 0 || p.atl > 0);
    const rampRate = latest && sevenDaysAgo && hasHistory
        ? Number((latest.ctl - sevenDaysAgo.ctl).toFixed(1))
        : null;
    const rampRateColor = {
        high: 'text-negative',
        caution: 'text-workout-tempo',
        normal: 'text-foreground',
    }[getRampRateSeverity(rampRate ?? 0)];
    const showStaticDots = series.length <= 3;
    const ctlRounded = hasHistory && latest ? Math.round(latest.ctl) : null;
    const atlRounded = hasHistory && latest ? Math.round(latest.atl) : null;
    const tsbRounded = ctlRounded !== null && atlRounded !== null ? ctlRounded - atlRounded : null;
    const tsbMeta = tsbRounded !== null ? interpretTsb(tsbRounded) : null;

    const scopeLabel = sportScope === 'running'
        ? 'Running · 6 weeks'
        : sportScope === 'cycling'
            ? 'Cycling · 6 weeks'
            : 'Combined · 6 weeks';

    return (
        <div className={`glass-card p-5 flex flex-col h-full ${className}`}>
            <div className="flex-1 flex flex-col min-h-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
                    <h2 className="text-base font-semibold text-foreground tracking-tight">
                        Performance load
                    </h2>
                    <span className="text-xs font-mono tabular-nums text-foreground-muted">
                        {scopeLabel}
                    </span>
                </div>

                {/* Line-style legend swatches matching series */}
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs font-mono tabular-nums mb-3">
                    <div className="flex flex-wrap items-center gap-3.5">
                        <span className="inline-flex items-center gap-1.5 text-foreground-secondary">
                            <span className="inline-block w-3 h-[2px] bg-[var(--accent-cobalt)]" aria-hidden="true" />
                            CTL <strong className="text-foreground">{ctlRounded !== null ? ctlRounded : '—'}</strong>
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-foreground-secondary">
                            <span className="inline-block w-3 h-[2px] bg-[var(--accent-orange)]" aria-hidden="true" />
                            ATL <strong className="text-foreground">{atlRounded !== null ? atlRounded : '—'}</strong>
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-foreground-secondary">
                            <span className="inline-block w-3 h-0 border-t-2 border-dashed border-[var(--positive)]" aria-hidden="true" />
                            TSB <strong className={tsbMeta?.color ?? 'text-foreground'}>
                                {tsbRounded !== null ? (tsbRounded > 0 ? `+${tsbRounded}` : tsbRounded) : '—'}
                            </strong>
                        </span>
                    </div>
                    {tsbMeta && (
                        <span className={`text-xs font-sans font-medium ${tsbMeta.color}`}>
                            {tsbMeta.description.split(' - ')[0]}
                        </span>
                    )}
                </div>

                {/* Chart area */}
                {isLoading ? (
                    <div className="flex-1 min-h-[200px] w-full rounded bg-background-tertiary animate-pulse" aria-label="Loading performance chart" />
                ) : isError ? (
                    <div className="flex-1 min-h-[200px] flex items-center justify-center text-xs text-foreground-muted border-t border-line">
                        Performance history unavailable.
                    </div>
                ) : !hasHistory ? (
                    <div className="flex-1 min-h-[200px] flex flex-col items-center justify-center text-center px-4 border-t border-line">
                        <p className="text-sm text-foreground-secondary font-medium">No load trend yet</p>
                        <p className="text-xs text-foreground-muted mt-1">
                            Log or sync activities to populate your 6-week CTL, ATL, and TSB curves.
                        </p>
                    </div>
                ) : (
                    <div
                        className="flex-1 min-h-[200px] w-full"
                        role="img"
                        aria-label={`6-week performance load chart: CTL ${ctlRounded ?? 0}, ATL ${atlRounded ?? 0}, TSB ${tsbRounded ?? 0}`}
                    >
                        <ResponsiveContainer width="100%" height="100%" minHeight={200}>
                            <ComposedChart data={series} margin={{ top: 8, right: 6, left: -20, bottom: 0 }}>
                                <CartesianGrid stroke="var(--line)" strokeDasharray="2 2" vertical={false} />
                                <XAxis
                                    dataKey="label"
                                    tick={{ fill: 'var(--foreground-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}
                                    tickLine={false}
                                    axisLine={false}
                                    minTickGap={28}
                                />
                                <YAxis
                                    yAxisId="load"
                                    tick={{ fill: 'var(--foreground-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}
                                    tickLine={false}
                                    axisLine={false}
                                    domain={[0, 'auto']}
                                />
                                <YAxis
                                    yAxisId="tsb"
                                    orientation="right"
                                    tick={{ fill: 'var(--foreground-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}
                                    tickLine={false}
                                    axisLine={false}
                                    width={38}
                                    allowDecimals={false}
                                    tickFormatter={(v: number) => `${Math.round(v)}`}
                                    domain={[
                                        (dataMin: number) => Math.floor(Math.min(dataMin, -35) / 10) * 10,
                                        (dataMax: number) => Math.ceil(Math.max(dataMax, 10) / 10) * 10,
                                    ]}
                                />
                                <ReferenceArea
                                    yAxisId="tsb"
                                    y1={5}
                                    y2={25}
                                    fill="var(--positive)"
                                    fillOpacity={0.06}
                                    ifOverflow="hidden"
                                />
                                <ReferenceArea
                                    yAxisId="tsb"
                                    y1={-30}
                                    y2={-10}
                                    fill="var(--accent-cobalt)"
                                    fillOpacity={0.06}
                                    ifOverflow="hidden"
                                />
                                <ReferenceLine
                                    yAxisId="tsb"
                                    y={0}
                                    stroke="var(--line-strong)"
                                    strokeDasharray="3 3"
                                />
                                <Tooltip
                                    formatter={(value: unknown) => (typeof value === 'number' ? value.toFixed(1) : String(value ?? ''))}
                                    contentStyle={{
                                        backgroundColor: 'var(--panel-bg)',
                                        borderColor: 'var(--line-strong)',
                                        borderRadius: '6px',
                                        fontSize: '12px',
                                        fontFamily: 'var(--font-mono)',
                                        color: 'var(--foreground)',
                                    }}
                                    labelStyle={{ color: 'var(--foreground-muted)', marginBottom: '4px' }}
                                />
                                <Line
                                    yAxisId="load"
                                    type="monotone"
                                    dataKey="atl"
                                    name="ATL"
                                    stroke="var(--accent-orange)"
                                    strokeWidth={1.75}
                                    dot={showStaticDots ? { r: 3 } : false}
                                    activeDot={{ r: 3 }}
                                    isAnimationActive={false}
                                />
                                <Line
                                    yAxisId="load"
                                    type="monotone"
                                    dataKey="ctl"
                                    name="CTL"
                                    stroke="var(--accent-cobalt)"
                                    strokeWidth={2}
                                    dot={showStaticDots ? { r: 3.5 } : false}
                                    activeDot={{ r: 3.5 }}
                                    isAnimationActive={false}
                                />
                                <Line
                                    yAxisId="tsb"
                                    type="monotone"
                                    dataKey="tsb"
                                    name="TSB"
                                    stroke="var(--positive)"
                                    strokeWidth={1.5}
                                    strokeDasharray="4 3"
                                    dot={showStaticDots ? { r: 3 } : false}
                                    activeDot={{ r: 3 }}
                                    isAnimationActive={false}
                                />
                            </ComposedChart>
                        </ResponsiveContainer>
                    </div>
                )}
            </div>

            <div className="mt-3 pt-2.5 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-foreground-muted">
                <span>
                    7d ramp:{' '}
                    <strong className={rampRateColor}>
                        {rampRate !== null ? `${rampRate > 0 ? '+' : ''}${rampRate} CTL` : '—'}
                    </strong>
                </span>
                <span>Build: -30 to -10 TSB · Fresh: +5+</span>
            </div>
        </div>
    );
}
