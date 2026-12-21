'use client';

import { athleteRead } from '@/lib/activities/account';
import { useSession } from 'next-auth/react';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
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

interface SeriesPoint {
    date: string;
    label: string;
    ctl: number;
    atl: number;
    tsb: number;
}

function PerformanceLoadSvgChart({ series, showStaticDots }: { series: SeriesPoint[]; showStaticDots: boolean }) {
    const [hoverIndex, setHoverIndex] = useState<number | null>(null);

    const W = 440;
    const H = 200;
    const padL = 28;
    const padR = 32;
    const padT = 10;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const { loadMax, tsbMin, tsbMax, loadTicks, tsbTicks, xIndices } = useMemo(() => {
        const maxLoadRaw = Math.max(10, ...series.map((p) => Math.max(p.ctl, p.atl)));
        const lMax = Math.ceil(maxLoadRaw / 10) * 10;
        const minTsbRaw = Math.min(...series.map((p) => p.tsb), -35);
        const maxTsbRaw = Math.max(...series.map((p) => p.tsb), 10);
        const tMin = Math.floor(minTsbRaw / 10) * 10;
        const tMax = Math.ceil(maxTsbRaw / 10) * 10;

        const lTicks = [0, Math.round(lMax / 2), lMax];
        const tTicks = [tMin, 0, tMax];
        const count = series.length;
        const xIdxs = count <= 1
            ? [0]
            : count <= 4
                ? series.map((_, i) => i)
                : [0, Math.round((count - 1) / 3), Math.round(((count - 1) * 2) / 3), count - 1];

        return { loadMax: lMax, tsbMin: tMin, tsbMax: tMax, loadTicks: lTicks, tsbTicks: tTicks, xIndices: xIdxs };
    }, [series]);

    const xAt = (i: number) =>
        series.length <= 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW;
    const yLoad = (v: number) => padT + plotH - (Math.max(0, v) / (loadMax || 1)) * plotH;
    const yTsb = (v: number) => padT + plotH - ((v - tsbMin) / (tsbMax - tsbMin || 1)) * plotH;

    const toPath = (fn: (p: SeriesPoint) => number) =>
        series.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${fn(p).toFixed(1)}`).join(' ');

    const atlPath = toPath((p) => yLoad(p.atl));
    const ctlPath = toPath((p) => yLoad(p.ctl));
    const tsbPath = toPath((p) => yTsb(p.tsb));

    const freshTop = Math.max(padT, yTsb(Math.min(25, tsbMax)));
    const freshBottom = Math.min(padT + plotH, yTsb(Math.max(5, tsbMin)));
    const buildTop = Math.max(padT, yTsb(Math.min(-10, tsbMax)));
    const buildBottom = Math.min(padT + plotH, yTsb(Math.max(-30, tsbMin)));
    const zeroY = yTsb(0);

    const active = hoverIndex !== null ? series[hoverIndex] : null;
    const activeX = hoverIndex !== null ? xAt(hoverIndex) : 0;

    const updateHoverFromPointer = (e: React.PointerEvent<SVGSVGElement>) => {
        if (series.length === 0) return;
        const svg = e.currentTarget;
        let relX: number;
        const ctm = svg.getScreenCTM();
        if (ctm) {
            const pt = svg.createSVGPoint();
            pt.x = e.clientX;
            pt.y = e.clientY;
            relX = pt.matrixTransform(ctm.inverse()).x;
        } else {
            const rect = svg.getBoundingClientRect();
            if (rect.width <= 0) return;
            relX = ((e.clientX - rect.left) / rect.width) * W;
        }
        const ratio = Math.max(0, Math.min(1, (relX - padL) / plotW));
        setHoverIndex(Math.round(ratio * (series.length - 1)));
    };

    return (
        <div className="relative flex-1 min-h-[200px] w-full select-none">
            <svg
                viewBox={`0 0 ${W} ${H}`}
                className="w-full h-full min-h-[200px] overflow-visible touch-pan-y"
                onPointerMove={updateHoverFromPointer}
                onPointerDown={updateHoverFromPointer}
                onPointerLeave={() => setHoverIndex(null)}
            >
                {/* Horizontal gridlines */}
                {loadTicks.map((t) => {
                    const y = yLoad(t);
                    return (
                        <g key={`l-${t}`}>
                            <line
                                x1={padL}
                                x2={W - padR}
                                y1={y}
                                y2={y}
                                stroke="var(--line)"
                                strokeDasharray="2 2"
                            />
                            <text
                                x={padL - 5}
                                y={y + 3}
                                textAnchor="end"
                                fill="var(--foreground-muted)"
                                fontSize="10"
                                fontFamily="var(--font-mono)"
                            >
                                {t}
                            </text>
                        </g>
                    );
                })}

                {/* Right TSB axis labels */}
                {tsbTicks.map((t) => {
                    const y = yTsb(t);
                    return (
                        <text
                            key={`t-${t}`}
                            x={W - padR + 5}
                            y={y + 3}
                            textAnchor="start"
                            fill="var(--foreground-muted)"
                            fontSize="10"
                            fontFamily="var(--font-mono)"
                        >
                            {t}
                        </text>
                    );
                })}

                {/* Reference bands: Fresh (+5..+25) and Build (-30..-10) */}
                {freshBottom > freshTop && (
                    <rect
                        x={padL}
                        y={freshTop}
                        width={plotW}
                        height={freshBottom - freshTop}
                        fill="var(--positive)"
                        fillOpacity={0.06}
                    />
                )}
                {buildBottom > buildTop && (
                    <rect
                        x={padL}
                        y={buildTop}
                        width={plotW}
                        height={buildBottom - buildTop}
                        fill="var(--accent-cobalt)"
                        fillOpacity={0.06}
                    />
                )}

                {/* TSB zero reference line */}
                {zeroY >= padT && zeroY <= padT + plotH && (
                    <line
                        x1={padL}
                        x2={W - padR}
                        y1={zeroY}
                        y2={zeroY}
                        stroke="var(--line-strong)"
                        strokeDasharray="3 3"
                    />
                )}

                {/* ATL, CTL, TSB lines */}
                <path d={atlPath} fill="none" stroke="var(--accent-orange)" strokeWidth={1.75} />
                <path d={ctlPath} fill="none" stroke="var(--accent-cobalt)" strokeWidth={2} />
                <path d={tsbPath} fill="none" stroke="var(--positive)" strokeWidth={1.5} strokeDasharray="4 3" />

                {/* Static dots for sparse series */}
                {showStaticDots && series.map((p, i) => (
                    <g key={p.date}>
                        <circle cx={xAt(i)} cy={yLoad(p.atl)} r={3} fill="var(--accent-orange)" />
                        <circle cx={xAt(i)} cy={yLoad(p.ctl)} r={3.5} fill="var(--accent-cobalt)" />
                        <circle cx={xAt(i)} cy={yTsb(p.tsb)} r={3} fill="var(--positive)" />
                    </g>
                ))}

                {/* Hover crosshair & active dots */}
                {active && hoverIndex !== null && (
                    <g>
                        <line
                            x1={activeX}
                            x2={activeX}
                            y1={padT}
                            y2={padT + plotH}
                            stroke="var(--line-strong)"
                            strokeWidth={1}
                        />
                        <circle cx={activeX} cy={yLoad(active.atl)} r={3} fill="var(--accent-orange)" />
                        <circle cx={activeX} cy={yLoad(active.ctl)} r={3.5} fill="var(--accent-cobalt)" />
                        <circle cx={activeX} cy={yTsb(active.tsb)} r={3} fill="var(--positive)" />
                    </g>
                )}

                {/* X-axis date ticks */}
                {xIndices.map((idx) => (
                    <text
                        key={`x-${idx}`}
                        x={xAt(idx)}
                        y={H - 4}
                        textAnchor={idx === 0 ? 'start' : idx === series.length - 1 ? 'end' : 'middle'}
                        fill="var(--foreground-muted)"
                        fontSize="10"
                        fontFamily="var(--font-mono)"
                    >
                        {series[idx]?.label}
                    </text>
                ))}
            </svg>

            {active && hoverIndex !== null && (
                <div
                    className="pointer-events-none absolute top-2 z-10 rounded-md border border-line-strong bg-[var(--panel-bg)] px-2.5 py-1.5 text-xs font-mono text-foreground shadow-sm"
                    style={{
                        left: hoverIndex > series.length / 2 ? '12px' : 'auto',
                        right: hoverIndex > series.length / 2 ? 'auto' : '12px',
                    }}
                >
                    <div className="text-foreground-muted mb-1">{active.label}</div>
                    <div className="text-[var(--accent-cobalt)]">CTL: {active.ctl.toFixed(1)}</div>
                    <div className="text-[var(--accent-orange)]">ATL: {active.atl.toFixed(1)}</div>
                    <div className="text-[var(--positive)]">TSB: {active.tsb.toFixed(1)}</div>
                </div>
            )}
        </div>
    );
}

export default function PerformanceLoadCard({
    layoutMode = 'COMBINED_STRIP',
    className = '',
}: PerformanceLoadCardProps) {
    const { data: session } = useSession();
    const { data, isLoading, isError } = useQuery<HistoryResponse>({
        queryKey: ['dashboard-pmc-12w'],
        queryFn: async () => {
            const res = await fetch('/api/analytics/history?range=12_WEEKS', athleteRead(session?.user?.id));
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
                        className="flex-1 min-h-[200px] w-full flex flex-col"
                        role="img"
                        aria-label={`6-week performance load chart: CTL ${ctlRounded ?? 0}, ATL ${atlRounded ?? 0}, TSB ${tsbRounded ?? 0}`}
                    >
                        <PerformanceLoadSvgChart series={series} showStaticDots={showStaticDots} />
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
