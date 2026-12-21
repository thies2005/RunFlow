'use client';

import { athleteRead } from '@/lib/activities/account';
import { useSession } from 'next-auth/react';
import { useState, memo, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
    BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
    AreaChart, Area, LineChart, Line, PieChart, Pie, Cell, ReferenceLine
} from 'recharts';
import { chartAxis, chartGrid, SERIES_COLORS } from '@/components/charts/chartTheme';
import { predictRaceTime, formatTime } from '@/lib/metrics/vdot';
import { useUnits, getDistanceUnit, formatPace as formatUnitPace } from '@/lib/units';
import { calculateAllRacePredictions } from '@/lib/metrics/runalyze';
import LazyChartWrapper from '@/components/LazyChartWrapper';
import { ChartTooltip } from '@/components/charts/ChartTooltip';


type AnalyticsDashboardProps = {
    currentVdot: number | null;
    effectiveVO2max?: number;
    shapePercent?: number;
};

const RANGES = [
    { label: 'Last 4 Weeks', value: '4_WEEKS' },
    { label: 'Last 12 Weeks', value: '12_WEEKS' },
    { label: 'Last 6 Months', value: '6_MONTHS' },
    { label: 'Last Year', value: '1_YEAR' },
    { label: 'All Time', value: 'ALL' },
];

interface HistoryResponse {
    weeklyVolume: { date: string; km: number }[];
    zoneTrend: { date: string; Z1: number; Z2: number; Z3: number; Z4: number; Z5: number; Z6: number; Z7: number }[];
    fitnessTrend: { date: string; ctl: number; atl: number; tsb: number }[];
    vdotTrend: { date: string; vdot: number }[];
    totals: { distance: number; activities: number; averagePace: number };
}

// ============================================
// Memoized Chart Sub-Components
// ============================================

const formatZoneTime = (minutes: number) => {
    if (!Number.isFinite(minutes) || minutes <= 0) return '0m';
    const totalMins = Math.round(minutes);
    if (totalMins >= 60) {
        const hours = Math.floor(totalMins / 60);
        const mins = totalMins % 60;
        return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    }
    return `${totalMins}m`;
};

// Zone Trend Chart
const ZoneTrendChart = memo(({ data }: { data: HistoryResponse['zoneTrend'] }) => {
    const maxZoneMinutes = useMemo(() => {
        return data.reduce((max, w) => {
            const total = (w.Z1 || 0) + (w.Z2 || 0) + (w.Z3 || 0) + (w.Z4 || 0) + (w.Z5 || 0) + (w.Z6 || 0) + (w.Z7 || 0);
            return total > max ? total : max;
        }, 0);
    }, [data]);

    const formatZoneYAxisTick = (v: number) => {
        if (!Number.isFinite(v) || v <= 0) return '0';
        if (v < 60) return `${Math.round(v)}m`;
        const hours = v / 60;
        if (maxZoneMinutes < 300) {
            return `${hours.toFixed(1).replace(/\.0$/, '')}h`;
        }
        return `${Math.round(hours)}h`;
    };

    return (
    <div className="glass-card p-6">
        <h3 className="text-lg font-semibold text-foreground mb-4">Training Zone Trend</h3>
        <div className="h-64" role="img" aria-label="Training Zone Trend Chart">
            <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data}>
                    <CartesianGrid {...chartGrid} />
                    <XAxis {...chartAxis} fontSize={12} dataKey="date" />
                    <YAxis {...chartAxis} fontSize={12} allowDecimals={false} tickFormatter={formatZoneYAxisTick} />
                    <Tooltip content={<ChartTooltip formatter={(value: string | number) => {
                        const numVal = typeof value === 'number' ? value : parseFloat(String(value));
                        return formatZoneTime(numVal);
                    }} />} />
                    <Area type="monotone" dataKey="Z1" stackId="1" stroke={SERIES_COLORS.Z1} fill={SERIES_COLORS.Z1} name="Z1 Recovery" isAnimationActive={false} />
                    <Area type="monotone" dataKey="Z2" stackId="1" stroke={SERIES_COLORS.Z2} fill={SERIES_COLORS.Z2} name="Z2 Aerobic" isAnimationActive={false} />
                    <Area type="monotone" dataKey="Z3" stackId="1" stroke={SERIES_COLORS.Z3} fill={SERIES_COLORS.Z3} name="Z3 Tempo" isAnimationActive={false} />
                    <Area type="monotone" dataKey="Z4" stackId="1" stroke={SERIES_COLORS.Z4} fill={SERIES_COLORS.Z4} name="Z4 Threshold" isAnimationActive={false} />
                    <Area type="monotone" dataKey="Z5" stackId="1" stroke={SERIES_COLORS.Z5} fill={SERIES_COLORS.Z5} name="Z5 VO2max" isAnimationActive={false} />
                    <Area type="monotone" dataKey="Z6" stackId="1" stroke="var(--workout-strength)" fill="var(--workout-strength)" name="Z6 Anaerobic" isAnimationActive={false} />
                    <Area type="monotone" dataKey="Z7" stackId="1" stroke="var(--workout-long-run)" fill="var(--workout-long-run)" name="Z7 Neuromuscular" isAnimationActive={false} />
                </AreaChart>
            </ResponsiveContainer>
        </div>
    </div>
    );
});
ZoneTrendChart.displayName = 'ZoneTrendChart';

// Weekly Volume Chart
const WeeklyVolumeChart = memo(({ data, useImperial }: { data: HistoryResponse['weeklyVolume']; useImperial: boolean }) => {
    const distUnit = getDistanceUnit(useImperial);
    const chartData = useMemo(() => (
        useImperial
            ? data.map((d) => ({ ...d, volume: Math.round(d.km * 0.621371 * 10) / 10 }))
            : data.map((d) => ({ ...d, volume: d.km }))
    ), [data, useImperial]);

    return (
        <div className="glass-card p-6">
            <h3 className="text-lg font-semibold text-foreground mb-4">Weekly Volume</h3>
            <div className="h-64" role="img" aria-label="Weekly Volume Chart">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData}>
                        <CartesianGrid {...chartGrid} />
                        <XAxis {...chartAxis} fontSize={12} dataKey="date" />
                        <YAxis {...chartAxis} fontSize={12} unit={distUnit} />
                        <Tooltip cursor={{ fill: 'var(--background-tertiary)' }} content={<ChartTooltip formatter={(val: string | number) => `${val} ${distUnit}`} />} />
                        <Bar dataKey="volume" name={`Volume (${distUnit})`} fill="var(--foreground-muted)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
});
WeeklyVolumeChart.displayName = 'WeeklyVolumeChart';

// Zone Pie Chart
const ZonePieChart = memo(({ zoneTrend }: { zoneTrend: HistoryResponse['zoneTrend'] }) => {
    const { pieData, total } = useMemo(() => {
        const zoneTotals = zoneTrend.reduce((acc, week) => ({
            Z1: acc.Z1 + (week.Z1 || 0),
            Z2: acc.Z2 + (week.Z2 || 0),
            Z3: acc.Z3 + (week.Z3 || 0),
            Z4: acc.Z4 + (week.Z4 || 0),
            Z5: acc.Z5 + (week.Z5 || 0),
            Z6: acc.Z6 + (week.Z6 || 0),
            Z7: acc.Z7 + (week.Z7 || 0),
        }), { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0, Z6: 0, Z7: 0 });

        const total = zoneTotals.Z1 + zoneTotals.Z2 + zoneTotals.Z3 + zoneTotals.Z4 + zoneTotals.Z5 + zoneTotals.Z6 + zoneTotals.Z7;

        const pieData = [
            { name: 'Z1 Recovery', value: zoneTotals.Z1, color: SERIES_COLORS.Z1 },
            { name: 'Z2 Aerobic', value: zoneTotals.Z2, color: SERIES_COLORS.Z2 },
            { name: 'Z3 Tempo', value: zoneTotals.Z3, color: SERIES_COLORS.Z3 },
            { name: 'Z4 Threshold', value: zoneTotals.Z4, color: SERIES_COLORS.Z4 },
            { name: 'Z5 VO2max', value: zoneTotals.Z5, color: SERIES_COLORS.Z5 },
            { name: 'Z6 Anaerobic', value: zoneTotals.Z6, color: 'var(--workout-strength)' },
            { name: 'Z7 Neuromuscular', value: zoneTotals.Z7, color: 'var(--workout-long-run)' },
        ].filter(d => d.value > 0);

        return { pieData, total };
    }, [zoneTrend]);

    if (total === 0) return null;

    return (
        <div className="glass-card p-6">
            <h3 className="text-lg font-semibold text-foreground mb-4">Time in Zones Distribution</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Pie Chart */}
                <div className="h-64" role="img" aria-label="Time in Zones Distribution Pie Chart">
                    <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                            <Pie
                                data={pieData}
                                cx="50%"
                                cy="50%"
                                innerRadius={50}
                                outerRadius={90}
                                paddingAngle={2}
                                dataKey="value"
                                label={({ percent }) => percent > 0.05 ? `${Math.round(percent * 100)}%` : ''}
                                labelLine={false}
                                isAnimationActive={false}
                            >
                                {pieData.map((entry, index) => (
                                    <Cell key={`cell-${index}`} fill={entry.color} />
                                ))}
                            </Pie>
                            <Tooltip
                                content={<ChartTooltip formatter={(value: string | number) => formatZoneTime(typeof value === 'number' ? value : parseFloat(String(value)))} />}
                            />
                        </PieChart>
                    </ResponsiveContainer>
                </div>

                {/* Legend & Breakdown */}
                <div className="flex flex-col justify-center space-y-2">
                    {pieData.map((zone, i) => {
                        const pct = (zone.value / total) * 100;
                        return (
                            <div key={i} className="flex items-center justify-between p-2 hover:bg-foreground/5 rounded">
                                <div className="flex items-center gap-2">
                                    <div className="w-3 h-3 rounded-xs" style={{ backgroundColor: zone.color }} />
                                    <span className="text-foreground-muted text-sm">{zone.name}</span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="text-foreground font-mono text-sm">{formatZoneTime(zone.value)}</span>
                                    <span className="text-foreground-muted text-xs w-12 text-right">{Math.round(pct)}%</span>
                                </div>
                            </div>
                        );
                    })}
                    <div className="border-t border-line pt-2 mt-2 flex justify-between">
                        <span className="text-foreground-muted text-sm">Total</span>
                        <span className="text-foreground font-mono text-sm">{formatZoneTime(total)}</span>
                    </div>
                </div>
            </div>
        </div>
    );
});
ZonePieChart.displayName = 'ZonePieChart';

// Aerobic Fitness (VO2max) Trend Chart — weekly best HR-based per-run
// estimates (Activity.estimatedVdot), NOT the performance VDOT
const VDOTTrendChart = memo(({ data }: { data: HistoryResponse['vdotTrend'] }) => (
    <div className="glass-card p-6">
        <h3 className="text-lg font-semibold text-foreground mb-4">Aerobic Fitness (VO2max) Trend</h3>
        <div className="h-64" role="img" aria-label="Aerobic Fitness (VO2max) Trend Line Chart">
            <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data}>
                    <CartesianGrid {...chartGrid} />
                    <XAxis {...chartAxis} fontSize={12} dataKey="date" />
                    <YAxis {...chartAxis} fontSize={12} domain={['dataMin - 1', 'dataMax + 1']} />
                    <Tooltip content={<ChartTooltip formatter={(value: string | number) => (typeof value === 'number' ? value : parseFloat(String(value))).toFixed(1)} />} />
                    <Line type="monotone" dataKey="vdot" stroke="var(--positive)" strokeWidth={2} dot={{ fill: 'var(--positive)' }} name="Aerobic Fitness (VO2max)" isAnimationActive={false} />
                </LineChart>
            </ResponsiveContainer>
        </div>
    </div>
));
VDOTTrendChart.displayName = 'VDOTTrendChart';

// Fitness Trend Chart
const FitnessTrendChart = memo(({ data }: { data: HistoryResponse['fitnessTrend'] }) => (
    <div className="glass-card p-6">
        <h3 className="text-lg font-semibold text-foreground mb-4">Fitness Tracking (Impulse-Response)</h3>
        <div className="h-64" role="img" aria-label="Fitness Tracking Chart showing CTL, ATL, and TSB">
            <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data}>
                    <CartesianGrid {...chartGrid} />
                    <XAxis {...chartAxis} fontSize={12} dataKey="date" />
                    <YAxis {...chartAxis} fontSize={12} tickFormatter={(val) => Math.round(val).toString()} />
                    <Tooltip content={<ChartTooltip formatter={(value: string | number) => (typeof value === 'number' ? value : parseFloat(String(value))).toFixed(1)} />} />
                    <ReferenceLine y={0} stroke="var(--foreground-muted)" strokeDasharray="3 3" strokeOpacity={0.5} />
                    <Line type="monotone" dataKey="ctl" stroke={SERIES_COLORS.ctl} strokeWidth={2} name="Fitness (CTL)" dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="atl" stroke={SERIES_COLORS.atl} strokeWidth={2} name="Fatigue (ATL)" dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="tsb" stroke={SERIES_COLORS.tsb} strokeWidth={2} name="Form (TSB)" dot={false} isAnimationActive={false} />
                </LineChart>
            </ResponsiveContainer>
        </div>
    </div>
));
FitnessTrendChart.displayName = 'FitnessTrendChart';

// Stats Grid
const StatsGrid = memo(({ currentVdot, totals, useImperial }: { currentVdot: number | null; totals: HistoryResponse['totals']; useImperial: boolean }) => {
    const distUnit = getDistanceUnit(useImperial);
    const totalDist = useImperial ? Math.round((totals?.distance || 0) * 0.621371) : (totals?.distance || 0);
    return (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="glass-card p-4 text-center">
                <p className="text-foreground-muted text-sm mb-1">Current VDOT</p>
                <p className="text-xl sm:text-3xl font-semibold text-foreground font-mono tabular-nums">{currentVdot?.toFixed(1) || '-'}</p>
            </div>
            <div className="glass-card p-4 text-center">
                <p className="text-foreground-muted text-sm mb-1">Total Distance</p>
                <p className="text-xl sm:text-3xl font-semibold text-foreground font-mono tabular-nums">
                    {totalDist}<span className="text-sm text-foreground-muted font-normal ml-1">{distUnit}</span>
                </p>
            </div>
            <div className="glass-card p-4 text-center">
                <p className="text-foreground-muted text-sm mb-1">Total Activities</p>
                <p className="text-xl sm:text-3xl font-semibold text-foreground font-mono tabular-nums">{totals?.activities || 0}</p>
            </div>
            <div className="glass-card p-4 text-center">
                <p className="text-foreground-muted text-sm mb-1">Avg Pace</p>
                <p className="text-xl sm:text-3xl font-semibold text-foreground font-mono tabular-nums">
                    {totals?.averagePace ? formatUnitPace(totals.averagePace, useImperial) : '-'}
                </p>
            </div>
        </div>
    );
});
StatsGrid.displayName = 'StatsGrid';

const RacePredictions = memo(({ currentVdot, effectiveVO2max, shapePercent }: {
    currentVdot: number | null;
    effectiveVO2max?: number;
    shapePercent?: number;
}) => {
    const racePredictions = useMemo(() => {
        if (effectiveVO2max && effectiveVO2max > 0) {
            const shape = shapePercent ?? 0;
            const predictions = calculateAllRacePredictions(effectiveVO2max, shape);
            if (predictions.length === 0) return [];
            return predictions.map(p => ({
                race: p.distance,
                time: formatTime(p.predicted),
            }));
        }
        if (!currentVdot || currentVdot <= 0) return [];
        return [
            { race: '5K', time: formatTime(predictRaceTime(currentVdot, '5K')) },
            { race: '10K', time: formatTime(predictRaceTime(currentVdot, '10K')) },
            { race: 'Half', time: formatTime(predictRaceTime(currentVdot, 'HALF')) },
            { race: 'Marathon', time: formatTime(predictRaceTime(currentVdot, 'MARATHON')) },
        ];
    }, [currentVdot, effectiveVO2max, shapePercent]);

    if (racePredictions.length === 0) return null;

    const label = effectiveVO2max && effectiveVO2max > 0
        ? `Aerobic Fitness (VO2max) ${effectiveVO2max.toFixed(1)} · Shape ${shapePercent ?? 0}%`
        : `VDOT ${currentVdot?.toFixed(1)}`;

    return (
        <div className="glass-card p-6">
            <h3 className="text-lg font-semibold text-foreground mb-4">Race Predictions ({label})</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {racePredictions.map(p => (
                    <div key={p.race} className="text-center">
                        <p className="text-foreground-muted text-sm">{p.race}</p>
                        <p className="text-2xl font-semibold text-foreground font-mono tabular-nums">{p.time}</p>
                    </div>
                ))}
            </div>
        </div>
    );
});
RacePredictions.displayName = 'RacePredictions';

// ============================================
// Main Component
// ============================================

import { ChartErrorBoundary } from '@/components/ErrorBoundary';

function AnalyticsDashboardInner({ currentVdot, effectiveVO2max, shapePercent }: AnalyticsDashboardProps) {
    const { data: session } = useSession();
    const [timeRange, setTimeRange] = useState('12_WEEKS');
    const { useImperial } = useUnits();

    // Fetch Aggregated History
    const { data, isLoading } = useQuery<HistoryResponse>({
        queryKey: ['analytics-history', timeRange],
        queryFn: async () => {
            const res = await fetch(`/api/analytics/history?range=${timeRange}`, athleteRead(session?.user?.id));
            if (!res.ok) throw new Error('Failed to fetch analytics');
            return res.json();
        }
    });

    if (isLoading) {
        return <div className="h-96 bg-background-tertiary rounded-md"></div>;
    }

    if (!data) return null;

    const { weeklyVolume, zoneTrend, fitnessTrend, vdotTrend, totals } = data;

    return (
        <div className="space-y-6">
            <div className="flex justify-end">
                <select
                    value={timeRange}
                    onChange={(e) => setTimeRange(e.target.value)}
                    className="p-2 text-sm text-foreground"
                >
                    {RANGES.map(r => (
                        <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                </select>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <ZoneTrendChart data={zoneTrend} />
                <WeeklyVolumeChart data={weeklyVolume} useImperial={useImperial} />
            </div>

            {zoneTrend.length > 0 && (
                <LazyChartWrapper autoHeight height="20rem">
                    <ZonePieChart zoneTrend={zoneTrend} />
                </LazyChartWrapper>
            )}

            <StatsGrid currentVdot={currentVdot} totals={totals} useImperial={useImperial} />

            {vdotTrend.length > 0 && (
                <VDOTTrendChart data={vdotTrend} />
            )}

            <LazyChartWrapper autoHeight height="16rem">
                <RacePredictions currentVdot={currentVdot} effectiveVO2max={effectiveVO2max} shapePercent={shapePercent} />
            </LazyChartWrapper>

            {fitnessTrend.length > 0 && (
                <LazyChartWrapper autoHeight height="20rem">
                    <FitnessTrendChart data={fitnessTrend} />
                </LazyChartWrapper>
            )}
        </div>
    );
}

export default function AnalyticsDashboard(props: AnalyticsDashboardProps) {
    return (
        <ChartErrorBoundary chartName="Analytics Dashboard">
            <AnalyticsDashboardInner {...props} />
        </ChartErrorBoundary>
    );
}
