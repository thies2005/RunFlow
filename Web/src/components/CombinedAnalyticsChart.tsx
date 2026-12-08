'use client';

import { useState, useMemo, useCallback, memo } from 'react';
import { Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Area, ComposedChart, Bar } from 'recharts';
import { chartAxis, chartGrid, SERIES_COLORS } from '@/components/charts/chartTheme';
import { ChartTooltip } from '@/components/charts/ChartTooltip';

interface DataPoint {
    date: string;
    vo2max?: number;
    vo2maxRolling?: number;
    ctl?: number;
    atl?: number;
    tsb?: number;
    volume?: number;
    volumeRolling?: number;
    trainingTime?: number; // minutes
    trainingTimeRolling?: number; // minutes
}

export type TimeRange = 'ALL' | '1Y' | '6M' | '3M' | '1M';

interface CombinedAnalyticsChartProps {
    hideRangeSelector?: boolean;
    title?: string;
    data: DataPoint[];
    timeRange: TimeRange;
    onTimeRangeChange: (_range: TimeRange) => void;
}

const SERIES_CONFIG = {
    vo2max: { name: 'Aerobic Fitness (VO2max)', color: 'var(--workout-tempo)', yAxisId: 'left' },
    ctl: { name: 'Fitness (CTL)', color: SERIES_COLORS.ctl, yAxisId: 'right' },
    atl: { name: 'Fatigue (ATL)', color: SERIES_COLORS.atl, yAxisId: 'right' },
    tsb: { name: 'Form (TSB)', color: SERIES_COLORS.tsb, yAxisId: 'right' },
    volume: { name: 'Weekly Volume (km)', color: 'var(--foreground-muted)', yAxisId: 'volume' },
    trainingTime: { name: 'Training Time (h)', color: 'var(--workout-long-run)', yAxisId: 'volume' },
};

type SeriesKey = keyof typeof SERIES_CONFIG;
const SERIES_KEYS = Object.keys(SERIES_CONFIG) as SeriesKey[];
const QUICK_VIEWS = [
    { label: 'Load & Form', series: ['ctl', 'atl', 'tsb'] },
    { label: 'Volume & Efficiency', series: ['volume', 'trainingTime', 'vo2max'] },
    { label: 'All Metrics', series: SERIES_KEYS },
] satisfies { label: string; series: SeriesKey[] }[];

// Memoized series toggle buttons component
const SeriesToggleButtons = memo(({
    visibleSeries,
    onToggle
}: {
    visibleSeries: Record<SeriesKey, boolean>;
    onToggle: (_key: SeriesKey) => void;
}) => {
    return (
        <>
            {SERIES_KEYS.map(key => (
                <button
                    type="button"
                    key={key}
                    onClick={() => onToggle(key)}
                    aria-pressed={visibleSeries[key]}
                    className={`px-3 py-1.5 text-xs font-medium rounded-full transition-colors flex items-center gap-2 border ${visibleSeries[key]
                        ? 'bg-background-tertiary text-foreground border-line-strong'
                        : 'bg-transparent text-foreground-muted border-line hover:text-foreground'
                        }`}
                >
                    <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: visibleSeries[key] ? SERIES_CONFIG[key].color : 'var(--foreground-muted)' }}
                    />
                    <span style={{ color: visibleSeries[key] ? 'var(--foreground)' : 'var(--foreground-muted)' }}>
                        {SERIES_CONFIG[key].name}
                    </span>
                </button>
            ))}
        </>
    );
});

SeriesToggleButtons.displayName = 'SeriesToggleButtons';

// Memoized time range buttons component
const TimeRangeButtons = memo(({
    timeRange,
    onTimeRangeChange
}: {
    timeRange: TimeRange;
    onTimeRangeChange: (_range: TimeRange) => void;
}) => {
    const ranges: TimeRange[] = ['1M', '3M', '6M', '1Y', 'ALL'];

    return (
        <div role="group" aria-label="Analytics history range" className="flex bg-background-secondary rounded-md p-1 border border-line">
            {ranges.map(range => (
                <button
                    key={range}
                    onClick={() => onTimeRangeChange(range)}
                    aria-pressed={timeRange === range}
                    className={`px-3 py-1 text-xs font-medium rounded transition-colors ${timeRange === range
                        ? 'bg-background-tertiary text-foreground'
                        : 'text-foreground-muted hover:text-foreground'
                        }`}
                >
                    {range}
                </button>
            ))}
        </div>
    );
});

TimeRangeButtons.displayName = 'TimeRangeButtons';

// Memoized date formatter for tick labels
const useDateFormatter = (timeRange: TimeRange, dataSpanDays: number) => {
    return useMemo(() => {
        return (val: string) => {
            const date = new Date(val);
            if (Number.isNaN(date.getTime())) return val;
            if (dataSpanDays <= 120 || timeRange === '1M' || timeRange === '3M') {
                return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            }
            return date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
        };
    }, [timeRange, dataSpanDays]);
};


function CombinedAnalyticsChart({ data, timeRange, onTimeRangeChange, hideRangeSelector = false, title = 'Combined Analytics Overview' }: CombinedAnalyticsChartProps) {
    const [visibleSeries, setVisibleSeries] = useState<Record<SeriesKey, boolean>>({
        vo2max: true,
        ctl: false,
        atl: false,
        tsb: false,
        volume: true,
        trainingTime: true,
    });

    const toggleSeries = useCallback((key: SeriesKey) => {
        setVisibleSeries(prev => ({
            ...prev,
            [key]: !prev[key]
        }));
    }, []);

    // Filter data based on Time Range
    const filteredData = useMemo(() => {
        if (timeRange === 'ALL') return data;

        const now = new Date();
        const cutoff = new Date();

        switch (timeRange) {
            case '1Y': cutoff.setFullYear(now.getFullYear() - 1); break;
            case '6M': cutoff.setMonth(now.getMonth() - 6); break;
            case '3M': cutoff.setMonth(now.getMonth() - 3); break;
            case '1M': cutoff.setMonth(now.getMonth() - 1); break;
        }

        return data.filter(d => new Date(d.date) >= cutoff);
    }, [data, timeRange]);

    const firstMs = filteredData.length > 0 ? new Date(filteredData[0].date).getTime() : NaN;
    const lastMs = filteredData.length > 0 ? new Date(filteredData[filteredData.length - 1].date).getTime() : NaN;
    const dataSpanDays =
        Number.isFinite(firstMs) && Number.isFinite(lastMs)
            ? Math.max(0, (lastMs - firstMs) / 86_400_000)
            : 0;

    // Convert training time to hours for display
    const chartData = useMemo(() => {
        return filteredData.map(d => ({
            ...d,
            trainingTimeHours: d.trainingTime ? Math.round(d.trainingTime / 60 * 10) / 10 : undefined,
            trainingTimeRollingHours: d.trainingTimeRolling ? Math.round(d.trainingTimeRolling / 60 * 10) / 10 : undefined,
        }));
    }, [filteredData]);

    // Calculate domains for each axis - optimized with single pass
    const domains = useMemo(() => {
        const vo2Values: number[] = [];
        const fitnessValues: number[] = [];
        const volumeValues: number[] = [];
        const timeValues: number[] = [];

        for (const d of filteredData) {
            if (d.vo2max) vo2Values.push(d.vo2max);
            if (d.vo2maxRolling) vo2Values.push(d.vo2maxRolling);
            if (d.ctl) fitnessValues.push(d.ctl);
            if (d.atl) fitnessValues.push(d.atl);
            if (d.tsb) fitnessValues.push(d.tsb);
            if (d.volume) volumeValues.push(d.volume);
            if (d.volumeRolling) volumeValues.push(d.volumeRolling);
        }
        for (const d of chartData) {
            if (d.trainingTimeHours) timeValues.push(d.trainingTimeHours);
            if (d.trainingTimeRollingHours) timeValues.push(d.trainingTimeRollingHours);
        }

        return {
            vo2: vo2Values.length ? [Math.floor(Math.min(...vo2Values) - 1), Math.ceil(Math.max(...vo2Values) + 1)] : [0, 60],
            fitness: fitnessValues.length ? [Math.min(...fitnessValues) - 5, Math.max(...fitnessValues) + 5] : [-30, 30],
            volume: [...volumeValues, ...timeValues].length
                ? [0, Math.max(...volumeValues, ...timeValues) * 1.1]
                : [0, 100],
        };
    }, [filteredData, chartData]);

    const tickFormatter = useDateFormatter(timeRange, dataSpanDays);

    if (!data.length) {
        return (
            <div className="glass-card p-6">
                <h3 className="text-lg font-semibold text-foreground mb-4">{title}</h3>
                <p className="text-foreground-muted">No data available</p>
            </div>
        );
    }

    return (
        <div className="glass-card p-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
                <h3 className="text-lg font-semibold text-foreground">{title}</h3>

                {!hideRangeSelector && (
                    <TimeRangeButtons timeRange={timeRange} onTimeRangeChange={onTimeRangeChange} />
                )}
            </div>

            <div role="group" aria-label="Analytics quick views" className="mb-3 flex flex-wrap gap-2">
                {QUICK_VIEWS.map(({ label, series }) => {
                    const selected = SERIES_KEYS.every(key => visibleSeries[key] === series.includes(key));
                    return (
                        <button
                            key={label}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setVisibleSeries(Object.fromEntries(
                                SERIES_KEYS.map(key => [key, series.includes(key)])
                            ) as Record<SeriesKey, boolean>)}
                            className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${selected
                                ? 'border-line-strong bg-background-tertiary text-foreground'
                                : 'border-line text-foreground-muted hover:text-foreground'
                                }`}
                        >
                            {label}
                        </button>
                    );
                })}
            </div>
            <div role="group" aria-label="Analytics series" className="flex flex-wrap gap-2 mb-6">
                <SeriesToggleButtons visibleSeries={visibleSeries} onToggle={toggleSeries} />
            </div>

            {/* Chart */}
            <div className="h-80 w-full overflow-x-auto">
                {/* On mobile: fixed min-width to force scrolling. On desktop (md): min-width 0 to allow resizing */}
                <div className="min-w-[600px] md:min-w-0 w-full h-full relative">
                    <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={chartData}>
                            <CartesianGrid {...chartGrid} />
                            <XAxis {...chartAxis}
                                dataKey="date"
                                minTickGap={timeRange === '1M' ? 20 : 50}
                                tickFormatter={tickFormatter}
                            />

                            {/* Left Y-Axis: VO2max */}
                            <YAxis {...chartAxis}
                                yAxisId="left"
                                orientation="left"
                                domain={domains.vo2 as [number, number]}
                                hide={!visibleSeries.vo2max}
                            />

                            {/* Right Y-Axis: Fitness metrics */}
                            <YAxis {...chartAxis}
                                yAxisId="right"
                                orientation="right"
                                domain={domains.fitness as [number, number]}
                                hide={!visibleSeries.ctl && !visibleSeries.atl && !visibleSeries.tsb}
                                tickFormatter={(val) => val.toFixed(0)}
                            />

                            {/* Volume and Time Y-Axis */}
                            <YAxis {...chartAxis}
                                yAxisId="volume"
                                orientation="right"
                                domain={domains.volume as [number, number]}
                                hide={!(visibleSeries.volume || visibleSeries.trainingTime) || (visibleSeries.ctl || visibleSeries.atl || visibleSeries.tsb)}
                                tickFormatter={(val) => Number(val).toFixed(0)}
                            />

                            <Tooltip content={<ChartTooltip labelFormatter={(label: any) => new Date(label).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} formatter={(value: any) => typeof value === 'number' ? value.toFixed(1) : value} />} />

                            {/* VO2max Rolling Average (Smooth Line) */}
                            {visibleSeries.vo2max && (
                                <Line
                                    yAxisId="left"
                                    type="monotone"
                                    dataKey="vo2maxRolling"
                                    stroke={SERIES_CONFIG.vo2max.color}
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                    name="Aerobic Fitness (Avg)"
                                />
                            )}

                            {/* Fitness Lines */}
                            {visibleSeries.ctl && (
                                <Line
                                    yAxisId="right"
                                    type="monotone"
                                    dataKey="ctl"
                                    stroke={SERIES_CONFIG.ctl.color}
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                    name="Fitness (CTL)"
                                />
                            )}
                            {visibleSeries.atl && (
                                <Line
                                    yAxisId="right"
                                    type="monotone"
                                    dataKey="atl"
                                    stroke={SERIES_CONFIG.atl.color}
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                    name="Fatigue (ATL)"
                                />
                            )}
                            {visibleSeries.tsb && (
                                <Line
                                    yAxisId="right"
                                    type="monotone"
                                    dataKey="tsb"
                                    stroke={SERIES_CONFIG.tsb.color}
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                    name="Form (TSB)"
                                />
                            )}

                            {/* Volume Bar (daily bars up to 6M; weekly rolling line covers longer ranges) */}
                            {visibleSeries.volume && timeRange !== '1Y' && timeRange !== 'ALL' && (
                                <Bar
                                    yAxisId="volume"
                                    dataKey="volume"
                                    fill={SERIES_CONFIG.volume.color}
                                    opacity={0.3}
                                    name="Daily Volume (km)"
                                    radius={[4, 4, 0, 0]}
                                    isAnimationActive={false}
                                />
                            )}

                            {/* Volume Rolling Line (Weekly Volume) */}
                            {visibleSeries.volume && (
                                <Line
                                    yAxisId="volume"
                                    type="monotone"
                                    dataKey="volumeRolling"
                                    stroke={SERIES_CONFIG.volume.color}
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                    name="Weekly Volume (km)"
                                />
                            )}

                            {/* Training Time (Area - Daily - up to 6M; weekly rolling line covers longer ranges) */}
                            {visibleSeries.trainingTime && timeRange !== '1Y' && timeRange !== 'ALL' && (
                                <Area
                                    yAxisId="volume"
                                    type="monotone"
                                    dataKey="trainingTimeHours"
                                    stroke="none"
                                    fill={SERIES_CONFIG.trainingTime.color}
                                    fillOpacity={0.08}
                                    isAnimationActive={false}
                                    connectNulls
                                    name="Daily Time (h)"
                                />
                            )}

                            {/* Training Time Rolling Line */}
                            {visibleSeries.trainingTime && (
                                <Line
                                    yAxisId="volume"
                                    type="monotone"
                                    dataKey="trainingTimeRollingHours"
                                    stroke={SERIES_CONFIG.trainingTime.color}
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                    name="Weekly Time (h)"
                                />
                            )}
                        </ComposedChart>
                    </ResponsiveContainer>
                </div>
            </div>

            {/* Legend */}
            <div className="mt-4 flex flex-wrap justify-center gap-4 text-xs text-foreground-muted">
                <div className="flex items-center gap-2"><div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: SERIES_CONFIG.vo2max.color }} /><span>Aerobic Fitness (VO2max) = Aerobic power</span></div>
                <div className="flex items-center gap-2"><div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: SERIES_CONFIG.ctl.color }} /><span>CTL = Long-term fitness</span></div>
                <div className="flex items-center gap-2"><div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: SERIES_CONFIG.atl.color }} /><span>ATL = Short-term fatigue</span></div>
                <div className="flex items-center gap-2"><div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: SERIES_CONFIG.tsb.color }} /><span>TSB = Form (CTL - ATL)</span></div>
            </div>
        </div >
    );
}

// Memoize the entire component to prevent unnecessary re-renders
export default memo(CombinedAnalyticsChart, (prevProps, nextProps) => {
    return (
        prevProps.data === nextProps.data &&
        prevProps.timeRange === nextProps.timeRange &&
        prevProps.hideRangeSelector === nextProps.hideRangeSelector &&
        prevProps.title === nextProps.title
    );
});
