'use client';

import React from 'react';
import { ArrowDownRight, ArrowUpRight, MapPin, Activity as ActivityIcon, TrendingDown, TrendingUp } from 'lucide-react';

export interface CoachVisualCardData {
    type: 'workout_comparison' | 'decoupling_trends';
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
                            <td className={`py-1 pl-2 text-right ${deltas.paceSecPerKm !== null && deltas.paceSecPerKm < 0 ? 'text-emerald-400' : ''}`}>
                                {paceDeltaLabel}
                            </td>
                        </tr>
                        <tr>
                            <td className="py-1 pr-2 text-foreground-muted font-sans">Avg HR</td>
                            <td className="py-1 px-2">{activityA.avgHr ?? '—'} bpm</td>
                            <td className="py-1 px-2">{activityB.avgHr ?? '—'} bpm</td>
                            <td className={`py-1 pl-2 text-right ${deltas.avgHrBpm !== null && deltas.avgHrBpm < 0 ? 'text-emerald-400' : ''}`}>
                                {hrDeltaLabel}
                            </td>
                        </tr>
                        <tr>
                            <td className="py-1 pr-2 text-foreground-muted font-sans">Decoupling</td>
                            <td className="py-1 px-2">{activityA.aerobicDecoupling !== null ? `${activityA.aerobicDecoupling}%` : '—'}</td>
                            <td className="py-1 px-2">{activityB.aerobicDecoupling !== null ? `${activityB.aerobicDecoupling}%` : '—'}</td>
                            <td className={`py-1 pl-2 text-right ${deltas.decouplingPct !== null && deltas.decouplingPct < 0 ? 'text-emerald-400' : ''}`}>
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
                        improving ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'
                    }`}
                >
                    {improving ? <ArrowDownRight className="w-3 h-3" /> : <ArrowUpRight className="w-3 h-3" />}
                    {safeTrendDelta > 0 ? '+' : ''}{safeTrendDelta}%
                </span>
            </div>

            <div className="grid grid-cols-2 gap-2 mb-2.5 font-mono tabular-nums">
                <div className="rounded bg-background-secondary/80 border border-line/70 px-2.5 py-1.5">
                    <div className="text-[10px] text-foreground-muted font-sans">Avg Decoupling</div>
                    <div className={`text-sm font-semibold ${safeAvgDecoupling <= 5 ? 'text-emerald-400' : safeAvgDecoupling <= 8 ? 'text-amber-400' : 'text-negative'}`}>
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
                return null;
            })}
        </div>
    );
}
