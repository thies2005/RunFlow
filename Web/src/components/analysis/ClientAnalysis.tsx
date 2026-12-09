'use client';

import { useMemo, useCallback } from 'react';
import { Activity } from '@/lib/types';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { format } from 'date-fns';
import { ArrowLeft, Calendar, MapPin, Clock, Zap, Heart, Mountain } from 'lucide-react';
import Link from 'next/link';
import InteractiveStreamsChart from '@/components/InteractiveStreamsChart';
import { ChartTooltip } from '@/components/charts/ChartTooltip';

interface ClientAnalysisProps {
    activity: Activity;
}

function formatSafePace(speedMs: number | null | undefined, metersPerUnit: 1000 | 100): string {
    if (typeof speedMs !== 'number' || !Number.isFinite(speedMs) || speedMs <= 0) return '-';
    const totalSecs = Math.round(metersPerUnit / speedMs);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatActivityDuration(seconds: number): string {
    const totalMins = Math.round(seconds / 60);
    if (totalMins >= 60) {
        const hours = Math.floor(totalMins / 60);
        const mins = totalMins % 60;
        return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    }
    return `${totalMins} min`;
}

export default function ClientAnalysis({ activity }: ClientAnalysisProps) {
    const streams = activity.streams;
    const isRide =
        activity.type === 'RIDE' ||
        (activity as any).type === 'VIRTUAL_RIDE' ||
        (activity as any).sportType?.toLowerCase().includes('ride');
    const upperType = (activity.type || '').toUpperCase();
    const isSwim = upperType.includes('SWIM') || Boolean((activity as any).sportType?.toLowerCase().includes('swim'));
    const isRun = upperType.includes('RUN') || Boolean((activity as any).sportType?.toLowerCase().includes('run'));
    const cadenceUnit = isRide ? 'rpm' : isSwim ? 'str/min' : 'spm';

    const effectiveSpeed =
        typeof activity.averageSpeed === 'number' && activity.averageSpeed > 0
            ? activity.averageSpeed
            : typeof activity.distance === 'number' &&
              activity.distance > 0 &&
              typeof activity.movingTime === 'number' &&
              activity.movingTime > 0
                ? activity.distance / activity.movingTime
                : null;

    const titleWattsMatch = (activity.name || '').match(/\b(\d{2,4})\s*w(?:atts)?\b/i);
    const parsedTitleWatts = titleWattsMatch ? parseInt(titleWattsMatch[1], 10) : null;
    const rideWatts =
        (activity as any).npWatts ??
        (activity as any).averageWatts ??
        (parsedTitleWatts && parsedTitleWatts >= 40 && parsedTitleWatts <= 1500 ? parsedTitleWatts : null);

    const badgeLabel = useMemo(() => {
        if (isRide) {
            if (/\bftp\s*test\b|\bramp\s*test\b/i.test(activity.name)) return 'FTP TEST';
            if (activity.trainingType && activity.trainingType !== 'EASY') return activity.trainingType.replace(/_/g, ' ');
            return 'CYCLING';
        }
        if (isSwim) {
            if (activity.trainingType && activity.trainingType !== 'EASY') return activity.trainingType.replace(/_/g, ' ');
            return 'SWIM';
        }
        if (isRun) return activity.trainingType?.replace(/_/g, ' ') || 'RUN';
        return activity.trainingType?.replace(/_/g, ' ') || activity.type?.replace(/_/g, ' ') || 'WORKOUT';
    }, [activity.name, activity.trainingType, activity.type, isRide, isSwim, isRun]);

    // Memoize chart data transformation to avoid recalculation on re-render
    const chartData = useMemo(() => {
        if (!streams?.time) return [];

        const trainingType = activity.trainingType || 'RUN';
        const maxRunPace =
            trainingType === 'RUN' || trainingType === 'EASY' || trainingType.includes('RUN') ? 15 : 20;

        return streams.time
            .map((t: number, i: number) => {
                const vel = streams.velocity_smooth?.[i];
                let pace: number | null = null;
                if (typeof vel === 'number' && vel > (isSwim ? 0.15 : 0.5)) {
                    if (isRide) {
                        pace = Number((vel * 3.6).toFixed(1));
                    } else if (isSwim) {
                        const minPer100m = 100 / vel / 60;
                        pace = minPer100m <= 10 ? Number(minPer100m.toFixed(2)) : null;
                    } else {
                        pace = Math.min(maxRunPace, 1000 / vel / 60);
                    }
                }

                const rawCadence = streams.cadence?.[i];
                const cadence =
                    typeof rawCadence === 'number' && rawCadence > 0
                        ? isRide || isSwim
                            ? rawCadence
                            : rawCadence * 2
                        : null;

                const rawWatts = streams.watts?.[i];
                const watts = typeof rawWatts === 'number' && rawWatts >= 0 ? Math.round(rawWatts) : null;

                return {
                    time: t,
                    distance: typeof streams.distance?.[i] === 'number' ? streams.distance[i] : 0,
                    hr: typeof streams.heartrate?.[i] === 'number' ? streams.heartrate[i] : null,
                    pace,
                    watts,
                    altitude: typeof streams.altitude?.[i] === 'number' ? streams.altitude[i] : null,
                    cadence,
                };
            })
            .filter((d: any) => d.hr !== null || d.pace !== null || d.watts !== null);
    }, [streams, activity.trainingType, isRide, isSwim]);

    const hasHrData = useMemo(() => chartData.some((d: any) => d.hr !== null), [chartData]);
    const hasPaceData = useMemo(() => chartData.some((d: any) => d.pace !== null), [chartData]);
    const hasPowerData = useMemo(() => chartData.some((d: any) => d.watts !== null), [chartData]);
    const hasAltitudeData = useMemo(
        () => !isSwim && chartData.some((d: any) => d.altitude !== null),
        [chartData, isSwim],
    );
    const hasCadenceData = useMemo(() => chartData.some((d: any) => d.cadence !== null), [chartData]);

    // Memoize formatXAxis to avoid recreating on every render
    const formatXAxis = useCallback((tickItem: string | number) => {
        const numTick = typeof tickItem === 'number' ? tickItem : parseFloat(tickItem);
        const mins = Math.floor(numTick / 60);
        return `${mins}m`;
    }, []);

    const avgHr = activity.averageHr && activity.averageHr > 0 ? Math.round(activity.averageHr) : null;
    const displayCadence = activity.averageCadence
        ? Math.round(isRide && activity.averageCadence > 130 ? activity.averageCadence / 2 : activity.averageCadence)
        : null;

    const hasAnyHrZone = Boolean(
        activity.hrZone1Time ||
        activity.hrZone2Time ||
        activity.hrZone3Time ||
        activity.hrZone4Time ||
        activity.hrZone5Time ||
        activity.hrZone6Time ||
        activity.hrZone7Time,
    );

    return (
        <div className="min-h-screen bg-background text-foreground p-6">
            {/* Header */}
            <div className="mb-8 flex items-center gap-4">
                <Link href="/" className="p-2 hover:bg-surface-hover rounded-lg transition-colors">
                    <ArrowLeft className="w-6 h-6" />
                </Link>
                <div>
                    <h1 className="text-2xl font-bold">{activity.name}</h1>
                    <div className="flex items-center gap-2 text-foreground-muted text-sm">
                        <Calendar className="w-4 h-4" />
                        <span>{format(new Date(activity.startDate), 'PPP p')}</span>
                        <span className="px-2 py-0.5 rounded-full bg-accent-blue/20 text-accent-blue text-xs border border-accent-blue/50">
                            {badgeLabel}
                        </span>
                    </div>
                </div>
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 mb-8">
                <div className="glass-card p-4">
                    <div className="flex items-center gap-2 text-foreground-muted text-xs uppercase mb-1">
                        <MapPin className="w-3 h-3" /> Distance
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums">
                        {isSwim ? Math.round(activity.distance) : (activity.distance / 1000).toFixed(2)}{' '}
                        <span className="text-sm font-normal text-foreground-muted">{isSwim ? 'm' : 'km'}</span>
                    </div>
                </div>
                <div className="glass-card p-4">
                    <div className="flex items-center gap-2 text-foreground-muted text-xs uppercase mb-1">
                        <Clock className="w-3 h-3" /> Duration
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums whitespace-nowrap">
                        {formatActivityDuration(activity.movingTime)}
                    </div>
                </div>
                <div className="glass-card p-4">
                    <div className="flex items-center gap-2 text-foreground-muted text-xs uppercase mb-1">
                        <Zap className="w-3 h-3" /> {isRide ? (rideWatts ? 'Power / Speed' : 'Avg Speed') : 'Avg Pace'}
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums">
                        {isRide ? (
                            rideWatts ? (
                                <>
                                    {Math.round(rideWatts)} <span className="text-sm font-normal text-accent-orange">W</span>
                                    {effectiveSpeed ? (
                                        <span className="text-xs font-normal text-foreground-muted ml-2">
                                            ({(effectiveSpeed * 3.6).toFixed(1)} km/h)
                                        </span>
                                    ) : null}
                                </>
                            ) : (
                                <>
                                    {effectiveSpeed ? (effectiveSpeed * 3.6).toFixed(1) : '-'}
                                    <span className="text-sm font-normal text-foreground-muted"> km/h</span>
                                </>
                            )
                        ) : isSwim ? (
                            <>
                                {formatSafePace(effectiveSpeed, 100)}
                                <span className="text-sm font-normal text-foreground-muted"> /100m</span>
                            </>
                        ) : (
                            <>
                                {formatSafePace(effectiveSpeed, 1000)}
                                <span className="text-sm font-normal text-foreground-muted"> /km</span>
                            </>
                        )}
                    </div>
                </div>
                <div className="glass-card p-4 text-center">
                    <div className="flex items-center justify-center gap-2 text-foreground-muted text-xs uppercase mb-1">
                        <Heart className="w-3 h-3" /> Avg HR
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums">
                        {avgHr ?? '-'} <span className="text-sm font-normal text-foreground-muted">bpm</span>
                    </div>
                </div>
                <div className="glass-card p-4 text-center">
                    <div className="flex items-center justify-center gap-2 text-foreground-muted text-xs uppercase mb-1">
                        <Zap className="w-3 h-3" /> Avg Cadence
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums">
                        {displayCadence ?? '-'} <span className="text-sm font-normal text-foreground-muted">{cadenceUnit}</span>
                    </div>
                </div>
            </div>

            {/* Time in Zones Section */}
            {hasAnyHrZone && (() => {
                const zones = [
                    { name: 'Z1', label: 'Recovery', color: 'bg-zone-1', textColor: 'text-zone-1', time: activity.hrZone1Time || 0 },
                    { name: 'Z2', label: 'Aerobic', color: 'bg-zone-2', textColor: 'text-zone-2', time: activity.hrZone2Time || 0 },
                    { name: 'Z3', label: 'Tempo', color: 'bg-zone-3', textColor: 'text-zone-3', time: activity.hrZone3Time || 0 },
                    { name: 'Z4', label: 'Threshold', color: 'bg-zone-4', textColor: 'text-zone-4', time: activity.hrZone4Time || 0 },
                    { name: 'Z5', label: 'VO2max', color: 'bg-zone-5', textColor: 'text-zone-5', time: activity.hrZone5Time || 0 },
                    { name: 'Z6', label: 'Anaerobic', color: 'bg-accent-blue', textColor: 'text-accent-blue', time: activity.hrZone6Time || 0 },
                    { name: 'Z7', label: 'Neuromuscular', color: 'bg-workout-long-run', textColor: 'text-workout-long-run', time: activity.hrZone7Time || 0 }
                ];
                const total = zones.reduce((sum, z) => sum + z.time, 0);
                const activeZones = zones.filter(z => z.time > 0);

                if (total === 0) return null;

                const formatZoneTime = (seconds: number) => {
                    const mins = Math.floor(seconds / 60);
                    const secs = seconds % 60;
                    if (mins >= 60) {
                        const hours = Math.floor(mins / 60);
                        const remainMins = mins % 60;
                        return `${hours}h ${remainMins}m`;
                    }
                    return mins > 0 ? `${mins}:${secs.toString().padStart(2, '0')}` : `${secs}s`;
                };

                return (
                    <div className="glass-card p-6 mb-8">
                        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                            <Heart className="w-4 h-4 text-red-500" /> Time in Zones
                        </h3>

                        {/* Horizontal Stacked Bar */}
                        <div className="flex h-12 rounded-lg overflow-hidden w-full bg-background-tertiary mb-4">
                            {activeZones.map((zone, i) => {
                                const pct = (zone.time / total) * 100;
                                return (
                                    <div
                                        key={i}
                                        className={`${zone.color} hover:brightness-110 transition-all flex items-center justify-center`}
                                        style={{ width: `${pct}%` }}
                                        title={`${zone.name} ${zone.label}: ${formatZoneTime(zone.time)} (${Math.round(pct)}%)`}
                                    >
                                        {pct >= 8 && (
                                            <span className="text-xs font-bold text-background">{zone.name}</span>
                                        )}
                                    </div>
                                );
                            })}
                        </div>

                        {/* Zone Breakdown Grid */}
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                            {activeZones.map((zone, i) => {
                                const pct = (zone.time / total) * 100;
                                return (
                                    <div key={i} className="flex items-center gap-2 p-2 bg-foreground/5 rounded-lg">
                                        <div className={`w-3 h-3 rounded-xs ${zone.color}`} />
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-1">
                                                <span className={`font-medium text-sm ${zone.textColor}`}>{zone.name}</span>
                                                <span className="text-foreground-muted text-xs truncate">{zone.label}</span>
                                            </div>
                                            <div className="text-foreground text-sm font-mono tabular-nums">
                                                {formatZoneTime(zone.time)} <span className="text-foreground-muted">({Math.round(pct)}%)</span>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Totals */}
                        <div className="mt-4 pt-4 border-t border-glass-border flex justify-between text-sm">
                            <span className="text-foreground-muted">Total time in zones:</span>
                            <span className="font-mono font-medium tabular-nums">{formatZoneTime(total)}</span>
                        </div>
                    </div>
                );
            })()}

            {/* Combined Interactive Chart */}
            <div className="glass-card p-6 mb-8">
                <h3 className="text-lg font-semibold mb-4">Detailed Analysis</h3>
                <InteractiveStreamsChart streams={streams} activityType={activity.type} />
            </div>

            {/* Graphs */}
            <div className="space-y-6">
                {/* Power Graph */}
                {hasPowerData && (
                    <div className="glass-card p-6">
                        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                            <Zap className="w-4 h-4 text-accent-orange" /> Power (W)
                        </h3>
                        <div className="h-[300px] w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={chartData} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="colorWatts" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.8} />
                                            <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                                        </linearGradient>
                                    </defs>
                                    <XAxis dataKey="time" tickFormatter={formatXAxis} stroke="#6b7280" />
                                    <YAxis domain={['auto', 'auto']} stroke="#6b7280" />
                                    <Tooltip
                                        content={<ChartTooltip labelFormatter={formatXAxis} />}
                                    />
                                    <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                    <Area type="monotone" dataKey="watts" stroke="#f59e0b" fillOpacity={1} fill="url(#colorWatts)" unit=" W" isAnimationActive={false} connectNulls />
                                </AreaChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}

                {/* Heart Rate Graph */}
                {hasHrData && (
                    <div className="glass-card p-6">
                        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                            <Heart className="w-4 h-4 text-red-500" /> Heart Rate
                        </h3>
                        <div className="h-[300px] w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={chartData} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="colorHr" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="5%" stopColor="#ef4444" stopOpacity={0.8} />
                                            <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
                                        </linearGradient>
                                    </defs>
                                    <XAxis dataKey="time" tickFormatter={formatXAxis} stroke="#6b7280" />
                                    <YAxis domain={['auto', 'auto']} stroke="#6b7280" />
                                    <Tooltip
                                        content={<ChartTooltip labelFormatter={formatXAxis} />}
                                    />
                                    <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                    <Area type="monotone" dataKey="hr" stroke="#ef4444" fillOpacity={1} fill="url(#colorHr)" unit=" bpm" isAnimationActive={false} connectNulls />
                                </AreaChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}

                {/* Pace / Speed Graph */}
                {hasPaceData && (
                    <div className="glass-card p-6">
                        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                            <Zap className="w-4 h-4 text-blue-500" /> {isRide ? 'Speed (km/h)' : isSwim ? 'Pace (min/100m)' : 'Pace (min/km)'}
                        </h3>
                        <div className="h-[300px] w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={chartData} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="colorPace" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.8} />
                                            <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                                        </linearGradient>
                                    </defs>
                                    <XAxis dataKey="time" tickFormatter={formatXAxis} stroke="#6b7280" />
                                    <YAxis
                                        domain={isRide ? ['auto', 'auto'] : ['dataMin', 'dataMax']}
                                        reversed={!isRide}
                                        stroke="#6b7280"
                                        ticks={isRide || isSwim ? undefined : [0, 3, 6, 9, 12, 15]}
                                    />
                                    <Tooltip
                                        content={<ChartTooltip
                                            labelFormatter={formatXAxis}
                                            formatter={(value: string | number) => {
                                                const numVal = typeof value === 'number' ? value : parseFloat(value);
                                                if (!Number.isFinite(numVal)) return ['-', isRide ? 'Speed' : 'Pace'];
                                                if (isRide) return [`${numVal.toFixed(1)} km/h`, 'Speed'];
                                                const totalSecs = Math.round(numVal * 60);
                                                const mins = Math.floor(totalSecs / 60);
                                                const secs = (totalSecs % 60).toString().padStart(2, '0');
                                                return [`${mins}:${secs}${isSwim ? ' /100m' : ' /km'}`, 'Pace'];
                                            }}
                                        />}
                                    />
                                    <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                    <Area type="monotone" dataKey="pace" stroke="#3b82f6" fillOpacity={1} fill="url(#colorPace)" isAnimationActive={false} connectNulls />
                                </AreaChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}

                {/* Altitude Graph */}
                {hasAltitudeData && (
                    <div className="glass-card p-6">
                        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                            <Mountain className="w-4 h-4 text-foreground-muted" /> Elevation
                        </h3>
                        <div className="h-[200px] w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={chartData} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="colorAlt" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="5%" stopColor="#9ca3af" stopOpacity={0.8} />
                                            <stop offset="95%" stopColor="#9ca3af" stopOpacity={0} />
                                        </linearGradient>
                                    </defs>
                                    <XAxis dataKey="time" tickFormatter={formatXAxis} stroke="#6b7280" />
                                    <YAxis domain={['auto', 'auto']} stroke="#6b7280" />
                                    <Tooltip
                                        content={<ChartTooltip labelFormatter={formatXAxis} />}
                                    />
                                    <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                    <Area type="monotone" dataKey="altitude" stroke="#9ca3af" fillOpacity={1} fill="url(#colorAlt)" unit=" m" isAnimationActive={false} connectNulls />
                                </AreaChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}

                {/* Cadence Graph */}
                {hasCadenceData && (
                    <div className="glass-card p-6">
                        <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
                            <Zap className="w-4 h-4 text-accent-blue" /> Cadence ({cadenceUnit})
                        </h3>
                        <div className="h-[200px] w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={chartData} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="colorCad" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="5%" stopColor="#a855f7" stopOpacity={0.8} />
                                            <stop offset="95%" stopColor="#a855f7" stopOpacity={0} />
                                        </linearGradient>
                                    </defs>
                                    <XAxis dataKey="time" tickFormatter={formatXAxis} stroke="#6b7280" />
                                    <YAxis domain={['auto', 'auto']} stroke="#6b7280" />
                                    <Tooltip
                                        content={<ChartTooltip labelFormatter={formatXAxis} />}
                                    />
                                    <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                    <Area type="monotone" dataKey="cadence" stroke="#a855f7" fillOpacity={1} fill="url(#colorCad)" unit={` ${cadenceUnit}`} isAnimationActive={false} connectNulls />
                                </AreaChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
