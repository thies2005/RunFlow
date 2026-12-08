'use client';

import { useState, useMemo } from 'react';
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    Legend
} from 'recharts';
import { ChartTooltip } from '@/components/charts/ChartTooltip';
import { chartAxis, chartGrid } from '@/components/charts/chartTheme';
import { Heart, TrendingUp, Mountain, Zap, Layers, AlignJustify } from 'lucide-react';

interface Streams {
    time: number[];
    heartrate?: number[];
    velocity_smooth?: number[];
    altitude?: number[];
    cadence?: number[];
    watts?: number[];
}

interface InteractiveStreamsChartProps {
    streams: Streams | null;
    activityType?: string;
}

const formatPaceTooltip = (val: number) => {
    if (!val) return '';
    const mins = Math.floor(val);
    const secs = Math.round((val - mins) * 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
};


import { ChartErrorBoundary } from '@/components/ErrorBoundary';

function InteractiveStreamsChartInner({ streams, activityType }: InteractiveStreamsChartProps) {
    const isRide = activityType === 'RIDE' || activityType === 'VIRTUAL_RIDE';
    const isSwim = activityType === 'SWIM';
    const isRun = !activityType || activityType === 'RUN';

    const [enabledMetrics, setEnabledMetrics] = useState({
        heartrate: true,
        power: isRide,
        pace: true,
        gap: isRun, // Grade Adjusted Pace only applies to running
        elevation: !isSwim,
        cadence: false
    });
    const [layoutMode, setLayoutMode] = useState<'stacked' | 'overlay'>('stacked');

    // Process stream data - useMemo MUST be called unconditionally (before any returns)
    const data = useMemo(() => {
        if (!streams?.time) return [];

        const timeLength = streams.time.length;
        // Simple downsampling: target ~2000 points max for rendering performance
        const step = timeLength > 2000 ? Math.ceil(timeLength / 2000) : 1;

        const processed = [];

        for (let i = 0; i < timeLength; i += step) {
            const t = streams.time[i];
            const point: Record<string, number | null> = { time: t };

            // Heart rate
            if (streams.heartrate && streams.heartrate[i] !== undefined) {
                point.heartrate = streams.heartrate[i];
            }

            // Power (watts)
            if (streams.watts && streams.watts[i] !== undefined) {
                point.watts = streams.watts[i];
            }

            // Pace (min/km for runs, min/100m for swims) or Speed (km/h for rides)
            if (streams.velocity_smooth && streams.velocity_smooth[i] !== undefined) {
                const mPerS = streams.velocity_smooth[i];
                if (isRide) {
                    point.pace = mPerS > 0.1 ? Number((mPerS * 3.6).toFixed(1)) : null;
                } else if (isSwim) {
                    if (mPerS > 0.1) {
                        const minPer100m = (100 / mPerS) / 60;
                        point.pace = minPer100m > 10 ? null : minPer100m;
                    } else {
                        point.pace = null;
                    }
                } else if (mPerS > 0.1) {
                    const minPerKm = (1000 / mPerS) / 60;
                    point.pace = minPerKm > 20 ? null : minPerKm;
                } else {
                    point.pace = null;
                }
            }

            // GAP: Grade Adjusted Pace (only valid for running)
            if (isRun && streams.velocity_smooth && streams.altitude && streams.velocity_smooth[i] !== undefined) {
                const mPerS = streams.velocity_smooth[i];
                if (mPerS > 0.5 && i >= step && streams.altitude[i] !== undefined && streams.altitude[i - step] !== undefined) {
                    const timeDelta = streams.time[i] - streams.time[i - step];
                    const elevDelta = streams.altitude[i] - streams.altitude[i - step];
                    const horizDist = mPerS * timeDelta;
                    const grade = horizDist > 0 ? (elevDelta / horizDist) * 100 : 0;

                    let costRatio = 1.0;
                    if (grade > 0) {
                        costRatio = 1 + (grade * 0.03);
                    } else if (grade < 0) {
                        const absGrade = Math.abs(grade);
                        if (absGrade < 10) {
                            costRatio = 1 - (absGrade * 0.015);
                        } else {
                            costRatio = 0.85 + ((absGrade - 10) * 0.02);
                        }
                    }

                    const actualPace = (1000 / mPerS) / 60;
                    const gapPace = actualPace / costRatio;
                    point.gap = gapPace > 20 || gapPace < 2 ? null : gapPace;
                } else {
                    point.gap = null;
                }
            }

            // Elevation - check !== undefined since 0 is valid
            if (streams.altitude && streams.altitude[i] !== undefined) {
                point.elevation = streams.altitude[i];
            }

            // Cadence - multiply by 2 only for runs (Strava returns single-leg rpm; cycling & swimming use raw values)
            if (streams.cadence && streams.cadence[i] !== undefined) {
                point.cadence = isRun ? streams.cadence[i] * 2 : streams.cadence[i];
            }

            processed.push(point);
        }

        return processed;
    }, [
        streams?.time,
        streams?.heartrate,
        streams?.velocity_smooth,
        streams?.altitude,
        streams?.cadence,
        streams?.watts,
        isRide,
        isSwim,
        isRun,
    ]);

    // Determine which streams are available
    const hasHeartrate = Boolean(streams?.heartrate?.length);
    const hasPower = Boolean(streams?.watts?.length);
    const hasPace = Boolean(streams?.velocity_smooth?.length);
    const hasGap = Boolean(isRun && streams?.velocity_smooth?.length && streams?.altitude?.length);
    const hasElevation = Boolean(streams?.altitude?.length);
    const hasCadence = Boolean(streams?.cadence?.length);

    // Early return AFTER hooks
    if (!streams?.time || data.length === 0) {
        return (
            <div className="flex items-center justify-center h-64 bg-background-secondary rounded-md border border-line">
                <p className="text-foreground-muted">No stream data available</p>
            </div>
        );
    }

    const formatXAxis = (tick: number) => {
        const mins = Math.floor(tick / 60);
        return `${mins}m`;
    };

    const tooltipContent = (
        <ChartTooltip
            labelFormatter={(label: any) => `${Math.floor(label / 60)}m ${label % 60 > 0 ? `${label % 60}s` : ''}`}
            formatter={(value: any, name: string) => {
                if (name === 'Power') return [`${Math.round(value)} W`, name];
                if (name === 'Speed') return [`${Number(value).toFixed(1)} km/h`, name];
                if (name === 'Pace') return [formatPaceTooltip(value) + (isSwim ? '/100m' : '/km'), name];
                if (name === 'GAP') return [formatPaceTooltip(value) + '/km', name];
                if (name === 'Heart Rate') return [Math.round(value) + ' bpm', name];
                if (name === 'Elevation') return [Math.round(value) + ' m', name];
                if (name === 'Cadence') return [Math.round(value) + (isRide ? ' rpm' : isSwim ? ' str/min' : ' spm'), name];
                return value;
            }}
        />
    );

    const activeTracks = [
        enabledMetrics.power && hasPower ? 'power' : null,
        enabledMetrics.heartrate && hasHeartrate ? 'heartrate' : null,
        (enabledMetrics.pace && hasPace) || (enabledMetrics.gap && hasGap) ? 'pace' : null,
        enabledMetrics.elevation && hasElevation ? 'elevation' : null,
        enabledMetrics.cadence && hasCadence ? 'cadence' : null,
    ].filter((t): t is string => t !== null);

    return (
        <div className="space-y-4">
            {/* Toggles & Layout Mode */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                {hasPower && (
                    <button
                        type="button"
                        onClick={() => setEnabledMetrics(p => ({ ...p, power: !p.power }))}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${enabledMetrics.power
                            ? 'bg-accent-orange/10 text-accent-orange border-accent-orange/25'
                            : 'bg-transparent text-foreground-muted border-line hover:text-foreground'
                            }`}
                    >
                        <Zap className="w-3 h-3" /> Power
                    </button>
                )}
                {hasHeartrate && (
                    <button
                        type="button"
                        onClick={() => setEnabledMetrics(p => ({ ...p, heartrate: !p.heartrate }))}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${enabledMetrics.heartrate
                            ? 'bg-negative/10 text-negative border-negative/25'
                            : 'bg-transparent text-foreground-muted border-line hover:text-foreground'
                            }`}
                    >
                        <Heart className="w-3 h-3" /> Heart Rate
                    </button>
                )}
                {hasPace && (
                    <button
                        type="button"
                        onClick={() => setEnabledMetrics(p => ({ ...p, pace: !p.pace }))}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${enabledMetrics.pace
                            ? 'bg-accent-blue/10 text-accent-blue border-accent-blue/25'
                            : 'bg-transparent text-foreground-muted border-line hover:text-foreground'
                            }`}
                    >
                        <TrendingUp className="w-3 h-3" /> {isRide ? 'Speed' : 'Pace'}
                    </button>
                )}
                {hasGap && (
                    <button
                        type="button"
                        onClick={() => setEnabledMetrics(p => ({ ...p, gap: !p.gap }))}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${enabledMetrics.gap
                            ? 'bg-workout-tempo/10 text-workout-tempo border-workout-tempo/25'
                            : 'bg-transparent text-foreground-muted border-line hover:text-foreground'
                            }`}
                    >
                        <Mountain className="w-3 h-3" /> GAP
                    </button>
                )}
                {hasElevation && (
                    <button
                        type="button"
                        onClick={() => setEnabledMetrics(p => ({ ...p, elevation: !p.elevation }))}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${enabledMetrics.elevation
                            ? 'bg-positive/10 text-positive border-positive/25'
                            : 'bg-transparent text-foreground-muted border-line hover:text-foreground'
                            }`}
                    >
                        <Mountain className="w-3 h-3" /> Elevation
                    </button>
                )}
                {hasCadence && (
                    <button
                        type="button"
                        onClick={() => setEnabledMetrics(p => ({ ...p, cadence: !p.cadence }))}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${enabledMetrics.cadence
                            ? 'bg-foreground-muted/10 text-foreground border-line-strong'
                            : 'bg-transparent text-foreground-muted border-line hover:text-foreground'
                            }`}
                    >
                        <Zap className="w-3 h-3" /> Cadence
                    </button>
                )}
                </div>

                <div className="inline-flex rounded-md border border-line bg-background p-0.5 text-xs" role="group" aria-label="Stream chart layout">
                    <button
                        type="button"
                        aria-pressed={layoutMode === 'stacked'}
                        onClick={() => setLayoutMode('stacked')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-sm font-medium transition-colors ${layoutMode === 'stacked' ? 'bg-background-secondary text-foreground border border-line' : 'text-foreground-muted hover:text-foreground'}`}
                    >
                        <AlignJustify className="w-3 h-3" /> Stacked
                    </button>
                    <button
                        type="button"
                        aria-pressed={layoutMode === 'overlay'}
                        onClick={() => setLayoutMode('overlay')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-sm font-medium transition-colors ${layoutMode === 'overlay' ? 'bg-background-secondary text-foreground border border-line' : 'text-foreground-muted hover:text-foreground'}`}
                    >
                        <Layers className="w-3 h-3" /> Overlay
                    </button>
                </div>
            </div>

            {layoutMode === 'stacked' ? (
                <div className="space-y-2" data-testid="streams-stacked-tracks">
                    {activeTracks.length === 0 ? (
                        <div className="flex items-center justify-center h-40 bg-background-secondary rounded-md border border-line text-sm text-foreground-muted">
                            Enable at least one stream above to inspect telemetry.
                        </div>
                    ) : (
                        <>
                            {enabledMetrics.power && hasPower && (
                                <div className="bg-background-secondary rounded-md border border-line px-3 pt-2.5 pb-1">
                                    <div className="flex items-center justify-between text-xs mb-1">
                                        <span className="font-medium text-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-accent-orange" /> Power
                                        </span>
                                        <span className="font-mono tabular-nums text-foreground-muted">W</span>
                                    </div>
                                    <div className="h-[115px] w-full">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <LineChart data={data} syncId="activity-streams" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                                                <CartesianGrid {...chartGrid} />
                                                <XAxis dataKey="time" tickFormatter={formatXAxis} {...chartAxis} hide={activeTracks[activeTracks.length - 1] !== 'power'} minTickGap={30} />
                                                <YAxis {...chartAxis} width={40} domain={[0, 'dataMax + 20']} tickFormatter={(v: number) => `${Math.round(v)}`} />
                                                <Tooltip content={tooltipContent} />
                                                <Line type="monotone" dataKey="watts" name="Power" stroke="var(--accent-orange)" strokeWidth={1.75} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />
                                            </LineChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            )}
                            {enabledMetrics.heartrate && hasHeartrate && (
                                <div className="bg-background-secondary rounded-md border border-line px-3 pt-2.5 pb-1">
                                    <div className="flex items-center justify-between text-xs mb-1">
                                        <span className="font-medium text-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-negative" /> Heart Rate
                                        </span>
                                        <span className="font-mono tabular-nums text-foreground-muted">bpm</span>
                                    </div>
                                    <div className="h-[115px] w-full">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <LineChart data={data} syncId="activity-streams" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                                                <CartesianGrid {...chartGrid} />
                                                <XAxis dataKey="time" tickFormatter={formatXAxis} {...chartAxis} hide={activeTracks[activeTracks.length - 1] !== 'heartrate'} minTickGap={30} />
                                                <YAxis {...chartAxis} width={40} domain={['dataMin - 5', 'dataMax + 5']} tickFormatter={(v: number) => `${Math.round(v)}`} />
                                                <Tooltip content={tooltipContent} />
                                                <Line type="monotone" dataKey="heartrate" name="Heart Rate" stroke="var(--negative)" strokeWidth={1.75} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />
                                            </LineChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            )}
                            {((enabledMetrics.pace && hasPace) || (enabledMetrics.gap && hasGap)) && (
                                <div className="bg-background-secondary rounded-md border border-line px-3 pt-2.5 pb-1">
                                    <div className="flex items-center justify-between text-xs mb-1">
                                        <span className="font-medium text-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-accent-blue" /> {isRide ? 'Speed' : 'Pace'}{enabledMetrics.gap && hasGap ? ' + GAP' : ''}
                                        </span>
                                        <span className="font-mono tabular-nums text-foreground-muted">{isRide ? 'km/h' : isSwim ? 'min/100m' : 'min/km'}</span>
                                    </div>
                                    <div className="h-[115px] w-full">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <LineChart data={data} syncId="activity-streams" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                                                <CartesianGrid {...chartGrid} />
                                                <XAxis dataKey="time" tickFormatter={formatXAxis} {...chartAxis} hide={activeTracks[activeTracks.length - 1] !== 'pace'} minTickGap={30} />
                                                <YAxis {...chartAxis} width={40} domain={isRide ? ['dataMin - 2', 'dataMax + 2'] : ['dataMin - 0.3', 'dataMax + 0.3']} reversed={!isRide} tickFormatter={(v: number) => isRide ? `${Math.round(v)}` : formatPaceTooltip(v)} />
                                                <Tooltip content={tooltipContent} />
                                                {enabledMetrics.pace && hasPace && (
                                                    <Line type="monotone" dataKey="pace" name={isRide ? 'Speed' : 'Pace'} stroke="var(--accent-blue)" strokeWidth={1.75} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />
                                                )}
                                                {enabledMetrics.gap && hasGap && (
                                                    <Line type="monotone" dataKey="gap" name="GAP" stroke="var(--workout-tempo)" strokeWidth={1.5} strokeDasharray="4 3" dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />
                                                )}
                                            </LineChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            )}
                            {enabledMetrics.elevation && hasElevation && (
                                <div className="bg-background-secondary rounded-md border border-line px-3 pt-2.5 pb-1">
                                    <div className="flex items-center justify-between text-xs mb-1">
                                        <span className="font-medium text-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-positive" /> Elevation
                                        </span>
                                        <span className="font-mono tabular-nums text-foreground-muted">m</span>
                                    </div>
                                    <div className="h-[100px] w-full">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <LineChart data={data} syncId="activity-streams" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                                                <CartesianGrid {...chartGrid} />
                                                <XAxis dataKey="time" tickFormatter={formatXAxis} {...chartAxis} hide={activeTracks[activeTracks.length - 1] !== 'elevation'} minTickGap={30} />
                                                <YAxis {...chartAxis} width={40} domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => `${Math.round(v)}`} />
                                                <Tooltip content={tooltipContent} />
                                                <Line type="monotone" dataKey="elevation" name="Elevation" stroke="var(--positive)" strokeWidth={1.75} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />
                                            </LineChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            )}
                            {enabledMetrics.cadence && hasCadence && (
                                <div className="bg-background-secondary rounded-md border border-line px-3 pt-2.5 pb-1">
                                    <div className="flex items-center justify-between text-xs mb-1">
                                        <span className="font-medium text-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-foreground-muted" /> Cadence
                                        </span>
                                        <span className="font-mono tabular-nums text-foreground-muted">{isRide ? 'rpm' : isSwim ? 'str/min' : 'spm'}</span>
                                    </div>
                                    <div className="h-[100px] w-full">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <LineChart data={data} syncId="activity-streams" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                                                <CartesianGrid {...chartGrid} />
                                                <XAxis dataKey="time" tickFormatter={formatXAxis} {...chartAxis} minTickGap={30} />
                                                <YAxis {...chartAxis} width={40} domain={isRide ? [40, 130] : isSwim ? [15, 60] : [120, 220]} tickFormatter={(v: number) => `${Math.round(v)}`} />
                                                <Tooltip content={tooltipContent} />
                                                <Line type="monotone" dataKey="cadence" name="Cadence" stroke="var(--foreground-muted)" strokeWidth={1.5} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls />
                                            </LineChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
            ) : (
            <div className="h-[300px] md:h-[400px] w-full bg-background-secondary rounded-md border border-line p-4">
                <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                        <CartesianGrid {...chartGrid} />
                        <XAxis
                            dataKey="time"
                            tickFormatter={formatXAxis}
                            {...chartAxis}
                            minTickGap={30}
                        />
                        <Tooltip content={tooltipContent} />
                        <Legend wrapperStyle={{ paddingTop: '10px' }} />

                        {enabledMetrics.power && hasPower && (
                            <YAxis yAxisId="power" domain={[0, 'dataMax + 20']} hide />
                        )}
                        {enabledMetrics.heartrate && hasHeartrate && (
                            <YAxis yAxisId="hr" domain={['dataMin - 10', 'dataMax + 10']} hide />
                        )}
                        {enabledMetrics.pace && hasPace && (
                            <YAxis
                                yAxisId="pace"
                                domain={isRide ? ['dataMin - 2', 'dataMax + 2'] : isSwim ? ['dataMin - 0.2', 'dataMax + 0.2'] : [3, 15]}
                                reversed={!isRide}
                                hide
                            />
                        )}
                        {enabledMetrics.gap && hasGap && (
                            <YAxis
                                yAxisId="gap"
                                domain={[3, 15]}
                                reversed
                                hide
                                ticks={[0, 3, 6, 9, 12, 15]}
                            />
                        )}
                        {enabledMetrics.elevation && hasElevation && (
                            <YAxis yAxisId="elev" domain={['dataMin', 'dataMax']} hide />
                        )}
                        {enabledMetrics.cadence && hasCadence && (
                            <YAxis yAxisId="cad" domain={isRide ? [40, 130] : isSwim ? [15, 60] : [120, 220]} hide />
                        )}

                        {enabledMetrics.power && hasPower && (
                            <Line
                                yAxisId="power"
                                type="monotone"
                                dataKey="watts"
                                name="Power"
                                stroke="var(--accent-orange)"
                                strokeWidth={2}
                                dot={false}
                                activeDot={{ r: 4 }}
                                isAnimationActive={false}
                                connectNulls
                            />
                        )}
                        {enabledMetrics.heartrate && hasHeartrate && (
                            <Line
                                yAxisId="hr"
                                type="monotone"
                                dataKey="heartrate"
                                name="Heart Rate"
                                stroke="var(--negative)"
                                strokeWidth={2}
                                dot={false}
                                activeDot={{ r: 4 }}
                                isAnimationActive={false}
                                connectNulls
                            />
                        )}
                        {enabledMetrics.pace && hasPace && (
                            <Line
                                yAxisId="pace"
                                type="monotone"
                                dataKey="pace"
                                name={isRide ? 'Speed' : 'Pace'}
                                stroke="var(--accent-blue)"
                                strokeWidth={2}
                                dot={false}
                                activeDot={{ r: 4 }}
                                isAnimationActive={false}
                                connectNulls
                            />
                        )}
                        {enabledMetrics.gap && hasGap && (
                            <Line
                                yAxisId="gap"
                                type="monotone"
                                dataKey="gap"
                                name="GAP"
                                stroke="var(--workout-tempo)"
                                strokeWidth={2}
                                strokeDasharray="5 3"
                                dot={false}
                                activeDot={{ r: 4 }}
                                isAnimationActive={false}
                                connectNulls
                            />
                        )}
                        {enabledMetrics.elevation && hasElevation && (
                            <Line
                                yAxisId="elev"
                                type="monotone"
                                dataKey="elevation"
                                name="Elevation"
                                stroke="var(--positive)"
                                strokeWidth={2}
                                dot={false}
                                activeDot={{ r: 4 }}
                                isAnimationActive={false}
                                connectNulls
                            />
                        )}
                        {enabledMetrics.cadence && hasCadence && (
                            <Line
                                yAxisId="cad"
                                type="monotone"
                                dataKey="cadence"
                                name="Cadence"
                                stroke="var(--foreground-muted)"
                                strokeWidth={1}
                                strokeDasharray="5 5"
                                dot={false}
                                isAnimationActive={false}
                                connectNulls
                            />
                        )}
                    </LineChart>
                </ResponsiveContainer>
            </div>
            )}
        </div>
    );
}

export default function InteractiveStreamsChart(props: InteractiveStreamsChartProps) {
    return (
        <ChartErrorBoundary chartName="Interactive Streams Chart">
            <InteractiveStreamsChartInner {...props} />
        </ChartErrorBoundary>
    );
}
