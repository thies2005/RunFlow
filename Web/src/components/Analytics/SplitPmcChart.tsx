'use client';

import { useState, useMemo, memo } from 'react';
import {
    ResponsiveContainer,
    ComposedChart,
    Area,
    Line,
    Bar,
    CartesianGrid,
    XAxis,
    YAxis,
    Tooltip,
    Legend,
    ReferenceLine,
    ReferenceArea,
} from 'recharts';
import { chartAxis, chartGrid, chartTooltip, SERIES_COLORS } from '@/components/charts/chartTheme';
import { TSB_ZONES } from '@/lib/metrics/fitness';
import { toLocalCalendarDate } from '@/lib/plans/calendar-date';
import { format } from 'date-fns';
import { BarChart2, Layers } from 'lucide-react';

export type PmcViewMode = 'combined' | 'running' | 'cycling' | 'split';
export type PmcRange = '42d' | '90d' | '180d' | '1y' | 'all';

export interface SplitPmcDataPoint {
    date: string;
    ctlCombined?: number;
    atlCombined?: number;
    tsbCombined?: number;
    ctlRunning?: number;
    atlRunning?: number;
    tsbRunning?: number;
    ctlBike?: number;
    atlBike?: number;
    tsbBike?: number;
    runTss?: number;
    bikeTss?: number;
    trimp?: number;
    ctl?: number;
    atl?: number;
    tsb?: number;
}

export interface SplitPmcChartProps {
    data?: SplitPmcDataPoint[];
    initialView?: PmcViewMode;
    initialRange?: PmcRange;
    onRangeChange?: (range: PmcRange) => void;
    currentRange?: PmcRange;
    isLoading?: boolean;
    title?: string;
    hideRangeSelector?: boolean;
    raceDate?: string | null;
    raceName?: string | null;
}

interface CustomTooltipProps {
    active?: boolean;
    payload?: Array<{
        name: string;
        value: number;
        color: string;
        dataKey: string;
    }>;
    label?: string;
    viewMode: PmcViewMode;
}

function CustomPmcTooltip({ active, payload, label, viewMode }: CustomTooltipProps) {
    if (!active || !payload || !payload.length) return null;

    let dateFormatted = label || '';
    try {
        if (label) {
            dateFormatted = format(toLocalCalendarDate(label), 'EEEE, MMM d, yyyy');
        }
    } catch {
        // Fallback to label
    }

    // Determine TSB value for status tag
    const tsbItem = payload.find(p => p.name.includes('TSB') || p.name.includes('Form'));
    const tsbVal = tsbItem ? tsbItem.value : null;

    let tsbStatus = 'Neutral';
    let tsbClass = 'text-foreground-muted';
    if (tsbVal !== null) {
        if (tsbVal >= TSB_ZONES.PEAKED_MIN) {
            tsbStatus = 'Peaked';
            tsbClass = 'text-positive';
        } else if (tsbVal >= TSB_ZONES.FRESH_MIN) {
            tsbStatus = 'Fresh';
            tsbClass = 'text-positive';
        } else if (tsbVal < TSB_ZONES.OPTIMAL_BUILD_MIN) {
            tsbStatus = 'High Fatigue';
            tsbClass = 'text-negative';
        } else if (tsbVal < TSB_ZONES.MAINTENANCE_MIN) {
            tsbStatus = 'Tired';
            tsbClass = 'text-accent-orange';
        }
    }

    return (
        <div className={`${chartTooltip.panelClassName} space-y-1.5 min-w-[200px]`}>
            <div className="font-semibold text-foreground border-b border-line pb-1 flex justify-between items-center">
                <span>{dateFormatted}</span>
                {tsbVal !== null && viewMode !== 'split' && (
                    <span className={`text-[11px] font-medium ${tsbClass}`}>
                        {tsbStatus} ({tsbVal.toFixed(1)})
                    </span>
                )}
            </div>

            <div className="space-y-1 pt-0.5">
                {payload.map((item, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-4">
                        <span className="flex items-center gap-1.5 text-foreground-muted">
                            <span
                                className={chartTooltip.swatchClassName}
                                style={{ backgroundColor: item.dataKey?.startsWith('tsb') && item.value < 0 ? SERIES_COLORS.negativeTsb : item.color }}
                            />
                            {item.name}:
                        </span>
                        <span className="font-mono tabular-nums font-semibold text-foreground">
                            {typeof item.value === 'number' ? item.value.toFixed(1) : item.value}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}

function SplitPmcChartComponent({
    data = [],
    initialView = 'combined',
    initialRange = '90d',
    onRangeChange,
    currentRange,
    isLoading = false,
    title = 'Performance Management Chart (PMC)',
    hideRangeSelector = false,
    raceDate = null,
    raceName = null,
}: SplitPmcChartProps) {
    const [viewMode, setViewMode] = useState<PmcViewMode>(initialView);
    const [localRange, setLocalRange] = useState<PmcRange>(initialRange);

    const activeRange = currentRange || localRange;

    const handleRangeClick = (range: PmcRange) => {
        setLocalRange(range);
        if (onRangeChange) {
            onRangeChange(range);
        }
    };

    // Filter by time range if data wasn't already sliced by API
    const filteredData = useMemo(() => {
        if (!data || data.length === 0) return [];
        if (activeRange === 'all') return data;

        const now = new Date();
        const cutoff = new Date();
        switch (activeRange) {
            case '42d':
                cutoff.setDate(now.getDate() - 42);
                break;
            case '90d':
                cutoff.setDate(now.getDate() - 90);
                break;
            case '180d':
                cutoff.setDate(now.getDate() - 180);
                break;
            case '1y':
                cutoff.setFullYear(now.getFullYear() - 1);
                break;
        }

        return data.filter(d => {
            if (!d.date) return true;
            return new Date(d.date) >= cutoff;
        });
    }, [data, activeRange]);

    const dataSpanDays = useMemo(() => {
        if (filteredData.length < 2) return 0;
        const firstRaw = filteredData[0]?.date?.slice(0, 10);
        const lastRaw = filteredData[filteredData.length - 1]?.date?.slice(0, 10);
        if (!firstRaw || !lastRaw) return 0;
        const diff = (toLocalCalendarDate(lastRaw).getTime() - toLocalCalendarDate(firstRaw).getTime()) / 86_400_000;
        return Number.isFinite(diff) ? Math.max(0, diff) : 0;
    }, [filteredData]);
    const useMonthYearTicks = dataSpanDays > 120 && (activeRange === '1y' || activeRange === 'all');

    // Format chart points
    const chartData = useMemo(() => {
        const points: Array<Record<string, string | number | undefined>> = filteredData.map(d => {
            const rawDateKey = d.date ? d.date.slice(0, 10) : '';
            let label = rawDateKey;
            try {
                label = format(toLocalCalendarDate(rawDateKey), useMonthYearTicks ? "MMM ''yy" : 'MMM d');
            } catch {
                // Ignore parse errors
            }

            const ctlComb = d.ctlCombined ?? d.ctl ?? 0;
            const atlComb = d.atlCombined ?? d.atl ?? 0;
            const tsbComb = d.tsbCombined ?? d.tsb ?? (ctlComb - atlComb);

            const ctlRun = d.ctlRunning ?? d.ctl ?? 0;
            const atlRun = d.atlRunning ?? d.atl ?? 0;
            const tsbRun = d.tsbRunning ?? d.tsb ?? (ctlRun - atlRun);

            const ctlB = d.ctlBike ?? 0;
            const atlB = d.atlBike ?? 0;
            const tsbB = d.tsbBike ?? (ctlB - atlB);

            const runT = d.runTss ?? (d as any).runningTss ?? 0;
            const bikeT = d.bikeTss ?? 0;
            const combinedTss = runT + bikeT;

            return {
                rawDate: rawDateKey,
                dateFormatted: label,
                // Combined
                ctlCombined: ctlComb,
                atlCombined: atlComb,
                tsbCombined: tsbComb,
                combinedTss,
                // Running
                ctlRunning: ctlRun,
                atlRunning: atlRun,
                tsbRunning: tsbRun,
                runTss: runT,
                // Cycling
                ctlBike: ctlB,
                atlBike: atlB,
                tsbBike: tsbB,
                bikeTss: bikeT,
            };
        });

        if (raceDate && points.length > 0) {
            const raceKey = raceDate.slice(0, 10);
            const lastKey = String(points[points.length - 1].rawDate ?? '');
            const hasRacePoint = points.some((p) => p.rawDate === raceKey);
            if (!hasRacePoint && raceKey > lastKey) {
                const raceDt = toLocalCalendarDate(raceKey);
                const lastDt = toLocalCalendarDate(lastKey);
                const daysAhead = (raceDt.getTime() - lastDt.getTime()) / 86_400_000;
                if (Number.isFinite(daysAhead) && daysAhead > 0 && daysAhead <= 120) {
                    points.push({
                        rawDate: raceKey,
                        dateFormatted: format(raceDt, 'MMM d'),
                    });
                }
            }
        }

        return points;
    }, [filteredData, useMonthYearTicks, raceDate]);

    const raceMarkerKey = useMemo(() => {
        if (!raceDate) return undefined;
        const targetKey = raceDate.slice(0, 10);
        return chartData.find((d) => d.rawDate === targetKey)?.rawDate as string | undefined;
    }, [raceDate, chartData]);

    if (isLoading) {
        return (
            <div className="glass-card p-6 h-80 flex flex-col items-center justify-center">
                <div className="text-foreground-muted text-sm">Loading PMC curves...</div>
            </div>
        );
    }

    if (chartData.length === 0) {
        return (
            <div className="glass-card p-6 h-80 flex flex-col items-center justify-center text-center">
                <BarChart2 className="w-12 h-12 text-foreground-muted opacity-40 mb-3" />
                <h4 className="text-foreground font-medium text-base mb-1">No PMC Data Available</h4>
                <p className="text-foreground-muted text-xs max-w-sm">
                    Sync activities to compute your fitness (CTL), fatigue (ATL), and form (TSB) curves.
                </p>
            </div>
        );
    }

    return (
        <div className="glass-card p-6">
            {/* Header with Title and View / Range Selectors */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
                <div>
                    <div className="flex items-center gap-2">
                        <Layers className="w-5 h-5 text-positive" />
                        <h3 className="text-lg font-semibold text-foreground">
                            {title}
                        </h3>
                    </div>
                    <p className="text-xs text-foreground-muted mt-1">
                        Daily fitness cache: CTL (blue), ATL (orange) and TSB (green, dashed). Split overlay compares CTL by sport.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {/* View Switcher: Combined | Running | Cycling | Split Overlay */}
                    <div role="group" aria-label="PMC sport scope" className="inline-flex rounded-lg bg-background-tertiary p-1 border border-line text-xs">
                        <button
                            type="button"
                            onClick={() => setViewMode('combined')}
                            aria-pressed={viewMode === 'combined'}
                            className={`px-2.5 py-1 font-medium rounded-md border transition-all ${
                                viewMode === 'combined'
                                    ? 'bg-[var(--accent-cobalt-soft)] text-foreground border-[var(--accent-cobalt)]/40 shadow-xs font-semibold'
                                    : 'text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            Combined
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode('running')}
                            aria-pressed={viewMode === 'running'}
                            className={`px-2.5 py-1 font-medium rounded-md transition-all ${
                                viewMode === 'running'
                                    ? 'bg-accent-blue text-white shadow-xs font-semibold'
                                    : 'text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            Running
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode('cycling')}
                            aria-pressed={viewMode === 'cycling'}
                            className={`px-2.5 py-1 font-medium rounded-md transition-all ${
                                viewMode === 'cycling'
                                    ? 'bg-accent-orange text-white shadow-xs font-semibold'
                                    : 'text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            Cycling
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode('split')}
                            aria-pressed={viewMode === 'split'}
                            className={`px-2.5 py-1 font-medium rounded-md transition-all ${
                                viewMode === 'split'
                                    ? 'bg-accent-orange text-white shadow-xs font-semibold'
                                    : 'text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            Split Overlay
                        </button>
                    </div>

                    {/* Range Switcher (42d | 90d | 1y | All) */}
                    {!hideRangeSelector && (
                        <div role="group" aria-label="PMC date range" className="inline-flex rounded-lg bg-background-tertiary p-1 border border-line text-xs">
                            {(['42d', '90d', '180d', '1y', 'all'] as PmcRange[]).map(r => (
                                <button
                                    key={r}
                                    type="button"
                                    onClick={() => handleRangeClick(r)}
                                    aria-pressed={activeRange === r}
                                    className={`px-2 py-1 uppercase rounded-md transition-all ${
                                        activeRange === r
                                            ? 'bg-surface-hover text-foreground font-semibold'
                                            : 'text-foreground-muted hover:text-foreground'
                                    }`}
                                >
                                    {r}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Chart Area */}
            <div
                className="h-72 w-full"
                role="img"
                aria-label={`PMC chart in ${viewMode} mode showing fitness and fatigue over time`}
            >
                <span className="sr-only">
                    {`PMC chart with ${chartData.length} data points in ${viewMode} mode.`}
                </span>
                <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData} margin={{ top: 10, right: 15, left: -10, bottom: 0 }}>
                        <defs>
                            <linearGradient id="ctlCombinedGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={SERIES_COLORS.ctl} stopOpacity={0.3} />
                                <stop offset="95%" stopColor={SERIES_COLORS.ctl} stopOpacity={0.0} />
                            </linearGradient>
                            <linearGradient id="ctlRunGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={SERIES_COLORS.ctl} stopOpacity={0.3} />
                                <stop offset="95%" stopColor={SERIES_COLORS.ctl} stopOpacity={0.0} />
                            </linearGradient>
                            <linearGradient id="ctlBikeGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={SERIES_COLORS.ctl} stopOpacity={0.3} />
                                <stop offset="95%" stopColor={SERIES_COLORS.ctl} stopOpacity={0.0} />
                            </linearGradient>
                        </defs>

                        <CartesianGrid {...chartGrid} />
                        <XAxis {...chartAxis}
                            dataKey="rawDate"
                            tickFormatter={(val: string) => {
                                try {
                                    return format(
                                        toLocalCalendarDate(val),
                                        useMonthYearTicks ? "MMM ''yy" : 'MMM d',
                                    );
                                } catch {
                                    return val;
                                }
                            }}
                        />
                        <YAxis {...chartAxis}
                            yAxisId="left"
                        />
                        <YAxis {...chartAxis} fontSize={10}
                            yAxisId="right"
                            orientation="right"
                            domain={[0, 'dataMax + 40']}
                            hide
                        />

                        <Tooltip content={<CustomPmcTooltip viewMode={viewMode} />} />

                        <Legend
                            verticalAlign="top"
                            align="right"
                            iconType="circle"
                            wrapperStyle={{ paddingBottom: '12px', fontSize: '12px' }}
                        />

                        {/* Neutral Form Reference Line (TSB = 0) */}
                        <ReferenceLine
                            yAxisId="left"
                            y={0}
                            stroke="var(--line)"
                            strokeDasharray="2 2"
                        />

                        {/* Shaded TSB Form Bands (direct children required by Recharts) */}
                        {viewMode !== 'split' && (
                            <ReferenceArea
                                yAxisId="left"
                                y1={5}
                                y2={25}
                                fill="var(--positive)"
                                fillOpacity={0.05}
                                ifOverflow="hidden"
                            />
                        )}
                        {viewMode !== 'split' && (
                            <ReferenceArea
                                yAxisId="left"
                                y1={-30}
                                y2={-10}
                                fill="var(--accent-cobalt)"
                                fillOpacity={0.05}
                                ifOverflow="hidden"
                            />
                        )}
                        {viewMode !== 'split' && (
                            <ReferenceArea
                                yAxisId="left"
                                y1={-60}
                                y2={-30}
                                fill="var(--negative)"
                                fillOpacity={0.06}
                                ifOverflow="hidden"
                            />
                        )}
                        {raceMarkerKey && (
                            <ReferenceLine
                                yAxisId="left"
                                x={raceMarkerKey}
                                stroke="var(--accent-cobalt)"
                                strokeDasharray="3 3"
                                label={raceName ? { value: raceName, position: 'insideTopRight', fontSize: 10, fill: 'var(--accent-cobalt)' } : undefined}
                            />
                        )}

                        {/* === COMBINED VIEW (direct children required by Recharts 2.x) === */}
                        {viewMode === 'combined' && (
                            <Bar
                                yAxisId="right"
                                dataKey="combinedTss"
                                name="Daily TSS"
                                fill="var(--foreground-muted)"
                                opacity={0.35}
                                maxBarSize={8}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'combined' && (
                            <Area
                                yAxisId="left"
                                type="monotone"
                                dataKey="ctlCombined"
                                name="Fitness (CTL)"
                                stroke={SERIES_COLORS.ctl}
                                strokeWidth={2.5}
                                fill="url(#ctlCombinedGrad)"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'combined' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="atlCombined"
                                name="Fatigue (ATL)"
                                stroke={SERIES_COLORS.atl}
                                strokeWidth={1.8}
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'combined' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="tsbCombined"
                                name="Form (TSB)"
                                stroke={SERIES_COLORS.tsb}
                                strokeWidth={1.8}
                                strokeDasharray="3 3"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}

                        {/* === RUNNING VIEW === */}
                        {viewMode === 'running' && (
                            <Bar
                                yAxisId="right"
                                dataKey="runTss"
                                name="Run rTSS"
                                fill="var(--foreground-muted)"
                                opacity={0.35}
                                maxBarSize={8}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'running' && (
                            <Area
                                yAxisId="left"
                                type="monotone"
                                dataKey="ctlRunning"
                                name="Running CTL"
                                stroke={SERIES_COLORS.ctl}
                                strokeWidth={2.5}
                                fill="url(#ctlRunGrad)"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'running' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="atlRunning"
                                name="Running ATL"
                                stroke={SERIES_COLORS.atl}
                                strokeWidth={1.8}
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'running' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="tsbRunning"
                                name="Running TSB"
                                stroke={SERIES_COLORS.tsb}
                                strokeWidth={1.8}
                                strokeDasharray="3 3"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}

                        {/* === CYCLING VIEW === */}
                        {viewMode === 'cycling' && (
                            <Bar
                                yAxisId="right"
                                dataKey="bikeTss"
                                name="Bike TSS"
                                fill="var(--foreground-muted)"
                                opacity={0.35}
                                maxBarSize={8}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'cycling' && (
                            <Area
                                yAxisId="left"
                                type="monotone"
                                dataKey="ctlBike"
                                name="Cycling CTL"
                                stroke={SERIES_COLORS.ctl}
                                strokeWidth={2.5}
                                fill="url(#ctlBikeGrad)"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'cycling' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="atlBike"
                                name="Cycling ATL"
                                stroke={SERIES_COLORS.atl}
                                strokeWidth={1.8}
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'cycling' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="tsbBike"
                                name="Cycling TSB"
                                stroke={SERIES_COLORS.tsb}
                                strokeWidth={1.8}
                                strokeDasharray="3 3"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}

                        {/* === SPLIT OVERLAY VIEW === */}
                        {viewMode === 'split' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="ctlRunning"
                                name="Running CTL"
                                stroke={SERIES_COLORS.ctl}
                                strokeWidth={2.5}
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'split' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="ctlBike"
                                name="Cycling CTL"
                                stroke={SERIES_COLORS.ctl}
                                strokeWidth={2.5}
                                strokeDasharray="6 3"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                        {viewMode === 'split' && (
                            <Line
                                yAxisId="left"
                                type="monotone"
                                dataKey="ctlCombined"
                                name="Combined CTL"
                                stroke={SERIES_COLORS.ctl}
                                strokeWidth={2}
                                strokeDasharray="4 4"
                                dot={false}
                                isAnimationActive={false}
                            />
                        )}
                    </ComposedChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
}

export const SplitPmcChart = memo(SplitPmcChartComponent);
export default SplitPmcChart;
