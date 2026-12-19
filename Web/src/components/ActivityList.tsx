'use client';

import { useState, memo, useCallback, useRef } from 'react';
import { format } from 'date-fns';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
    Activity,
    Bike,
    Mountain,
    Zap,
} from 'lucide-react';
import type { WorkoutType, ActivityListItem } from '@/lib/types';
import dynamic from 'next/dynamic';

const ActivityDetailsModal = dynamic(() => import('./ActivityDetailsModal'), { ssr: false });
import { resolveActivityEffectiveTss } from '@/lib/metrics/effectiveTss';

export function getDisplayActivityName(activity: {
    name?: string | null;
    type?: string | null;
    trainingType?: string | null;
    startDate?: string | Date | null;
}): string {
    if (activity.name && activity.name.trim().length > 0) {
        return activity.name.trim();
    }
    const d = activity.startDate ? new Date(activity.startDate) : new Date();
    const hour = !isNaN(d.getTime()) ? d.getHours() : 12;
    let timeOfDay = 'Morning';
    if (hour >= 12 && hour < 17) {
        timeOfDay = 'Afternoon';
    } else if (hour >= 17 && hour < 21) {
        timeOfDay = 'Evening';
    } else if (hour >= 21 || hour < 5) {
        timeOfDay = 'Night';
    }

    const type = (activity.type || '').toUpperCase();
    const trainingType = (activity.trainingType || '').toUpperCase();

    let sport = 'Activity';
    if (type === 'VIRTUAL_RIDE') {
        sport = 'Virtual Ride';
    } else if (type === 'RIDE') {
        sport = 'Ride';
    } else if (type === 'RUN') {
        sport = 'Run';
    } else if (type === 'SWIM') {
        sport = 'Swim';
    } else if (type === 'HIKE') {
        sport = 'Hike';
    } else if (type === 'WALK') {
        sport = 'Walk';
    } else if (type === 'WORKOUT' || trainingType === 'STRENGTH') {
        sport = 'Strength Session';
    } else if (type) {
        sport = type.charAt(0) + type.slice(1).toLowerCase();
    }

    return `${timeOfDay} ${sport}`;
}

interface ActivityListProps {
    activities: ActivityListItem[];
    isLoading?: boolean;
    userHrMax?: number;
    vdotCorrectionFactor?: number;
    selectionDisabled?: boolean;
    selectedIds?: Set<string>;
    onSelectionChange?: (id: string, selected: boolean) => void;
}

const activityIcons: Record<string, React.ReactNode> = {
    RUN: <Activity className="w-4 h-4" aria-hidden="true" />,
    VIRTUAL_RIDE: <Bike className="w-4 h-4" aria-hidden="true" />,
    RIDE: <Bike className="w-4 h-4" aria-hidden="true" />,
    WALK: <Activity className="w-4 h-4" aria-hidden="true" />,
    HIKE: <Mountain className="w-4 h-4" aria-hidden="true" />,
    SWIM: <Activity className="w-4 h-4" aria-hidden="true" />,
    WORKOUT: <Zap className="w-4 h-4" aria-hidden="true" />,
    OTHER: <Activity className="w-4 h-4" aria-hidden="true" />,
};

function formatPace(speedMs: number | null | undefined): string {
    if (speedMs === null || speedMs === undefined || !Number.isFinite(speedMs) || speedMs <= 0) return '—';
    const totalSecs = Math.round(1000 / speedMs);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}/km`;
}

function formatDuration(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '0:00';
    const totalSecs = Math.round(seconds);
    const hours = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;

    if (hours > 0) {
        return `${hours}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function isCrossTraining(type: string): boolean {
    return type === 'VIRTUAL_RIDE' || type === 'RIDE';
}

function extractWattsFromTitle(title: string | null | undefined): number | null {
    if (!title) return null;
    const match = title.match(/\b(\d{2,4})\s*w(?:atts)?\b/i);
    if (!match) return null;
    const val = parseInt(match[1], 10);
    return val >= 40 && val <= 1500 ? val : null;
}

function getCyclingClassificationBadge(activity: ActivityListItem): { label: string; className: string } {
    const title = activity.name || '';
    const ifVal = (activity as unknown as { intensityFactor?: number | null }).intensityFactor;
    const tType = activity.trainingType;

    if (/\bftp\s*test\b|\bramp\s*test\b/i.test(title)) {
        return { label: 'FTP test', className: 'text-workout-race' };
    }
    if (tType === 'RACE' || /\brace\b/i.test(title)) {
        return { label: 'Bike race', className: 'text-workout-race' };
    }
    if (
        tType === 'INTERVALS' ||
        tType === 'RIDE_INTERVALS' ||
        /\binterval|\bvo2|\banaerobic|\bsprint|\bhiit\b/i.test(title) ||
        (typeof ifVal === 'number' && ifVal >= 0.88)
    ) {
        return { label: 'Intervals', className: 'text-workout-interval' };
    }
    if (
        tType === 'TEMPO' ||
        /\btempo|\bsweet\s*spot|\bthreshold|\bsst\b/i.test(title) ||
        (typeof ifVal === 'number' && ifVal >= 0.78)
    ) {
        return { label: 'Threshold', className: 'text-workout-tempo' };
    }
    if (
        tType === 'LONG_RIDE' ||
        tType === 'LONG_RUN' ||
        (activity.movingTime && activity.movingTime >= 7200)
    ) {
        return { label: 'Long ride', className: 'text-workout-long-run' };
    }
    if (
        tType === 'RECOVERY' ||
        /\brecovery\b|\beasy\s*spin\b/i.test(title) ||
        (typeof ifVal === 'number' && ifVal > 0 && ifVal < 0.60)
    ) {
        return { label: 'Recovery', className: 'text-workout-recovery' };
    }
    return { label: 'Cycling', className: 'text-accent-blue' };
}

function formatWorkoutTag(type: WorkoutType): { label: string; className: string } {
    switch (type) {
        case 'LONG_RUN':
        case 'LONG_RIDE': return { label: 'Long', className: 'text-workout-long-run' };
        case 'TEMPO': return { label: 'Tempo', className: 'text-workout-tempo' };
        case 'INTERVALS':
        case 'RIDE_INTERVALS': return { label: 'Intervals', className: 'text-workout-interval' };
        case 'FARTLEK': return { label: 'Fartlek', className: 'text-accent-orange' };
        case 'RACE': return { label: 'Race', className: 'text-workout-race' };
        case 'RECOVERY': return { label: 'Recovery', className: 'text-workout-recovery' };
        case 'STRENGTH': return { label: 'Strength', className: 'text-workout-strength' };
        default: return { label: 'Easy', className: 'text-workout-easy' };
    }
}

function computeZoneSegments(activity: ActivityListItem): Array<{ key: string; pct: number; color: string }> {
    const z1 = Math.max(0, activity.hrZone1Time || 0);
    const z2 = Math.max(0, activity.hrZone2Time || 0);
    const z3 = Math.max(0, activity.hrZone3Time || 0);
    const z4 = Math.max(0, activity.hrZone4Time || 0);
    const z5 = Math.max(0, (activity.hrZone5Time || 0) + (activity.hrZone6Time || 0) + (activity.hrZone7Time || 0));
    const total = z1 + z2 + z3 + z4 + z5;
    if (total <= 0) return [];
    return [
        { key: 'Z1', pct: (z1 / total) * 100, color: 'var(--zone-1)' },
        { key: 'Z2', pct: (z2 / total) * 100, color: 'var(--zone-2)' },
        { key: 'Z3', pct: (z3 / total) * 100, color: 'var(--zone-3)' },
        { key: 'Z4', pct: (z4 / total) * 100, color: 'var(--zone-4)' },
        { key: 'Z5', pct: (z5 / total) * 100, color: 'var(--zone-5)' },
    ].filter((seg) => seg.pct > 0);
}

const ActivityRow = memo(function ActivityRow({ activity }: { activity: ActivityListItem }) {
    const crossTraining = isCrossTraining(activity.type);
    const cyclingBadge = crossTraining ? getCyclingClassificationBadge(activity) : null;
    const runTag = !crossTraining && activity.trainingType && activity.trainingType !== 'EASY' && activity.trainingType !== 'OTHER'
        ? formatWorkoutTag(activity.trainingType)
        : null;
    const tag = cyclingBadge ?? runTag;

    const rawAny = activity as unknown as { npWatts?: number | null; averageWatts?: number | null; bikeTss?: number | null };
    const rideWatts = crossTraining
        ? (rawAny.npWatts ?? rawAny.averageWatts ?? extractWattsFromTitle(activity.name))
        : null;
    const unifiedTss = resolveActivityEffectiveTss(
        activity,
        activity.runningTss || 0,
        rawAny.bikeTss || 0,
        activity.trimp || 0
    );

    const parsedDate = new Date(activity.startDate);
    const dateShort = !isNaN(parsedDate.getTime()) ? format(parsedDate, 'MMM d') : '—';
    const dayLabel = !isNaN(parsedDate.getTime()) ? format(parsedDate, 'EEE') : '';
    const zones = computeZoneSegments(activity);

    const effectiveSpeed =
        typeof activity.averageSpeed === 'number' && activity.averageSpeed > 0
            ? activity.averageSpeed
            : typeof activity.distance === 'number' &&
              activity.distance > 0 &&
              typeof activity.movingTime === 'number' &&
              activity.movingTime > 0
                ? activity.distance / activity.movingTime
                : null;
    const estimatedLoad =
        unifiedTss <= 0 &&
        typeof activity.movingTime === 'number' && activity.movingTime > 0 &&
        typeof activity.averageHr === 'number' && activity.averageHr > 0
            ? Math.round(
                (activity.movingTime / 3600) * Math.max(30, Math.min(95, (activity.averageHr - 90) * 1.1)),
            )
            : null;

    const primaryMetric = crossTraining
        ? (rideWatts && rideWatts > 0
            ? `${Math.round(rideWatts)} W`
            : effectiveSpeed !== null
                ? `${(effectiveSpeed * 3.6).toFixed(1)} km/h`
                : '—')
        : activity.type === 'RUN' && effectiveSpeed !== null
            ? formatPace(effectiveSpeed)
            : '—';

    return (
        <div className="w-full text-left px-4 py-3 hover:bg-surface-hover transition-colors">
            {/* Desktop tabular row */}
            <div className="hidden md:grid md:grid-cols-[72px_minmax(0,1.7fr)_76px_68px_92px_138px_118px] md:items-center md:gap-3 text-sm">
                <div className="font-mono tabular-nums text-xs text-foreground-muted whitespace-nowrap">
                    <span className="text-foreground-secondary">{dateShort}</span>
                    {dayLabel && <span className="ml-1 opacity-75">{dayLabel}</span>}
                </div>

                <div className="flex items-center gap-2.5 min-w-0">
                    <span className={`shrink-0 ${crossTraining ? 'text-accent-blue' : 'text-[var(--accent-cobalt)]'}`}>
                        {activityIcons[activity.type] ?? activityIcons.OTHER}
                    </span>
                    <span className="font-medium text-foreground truncate">
                        {getDisplayActivityName(activity)}
                    </span>
                    {tag && (
                        <span className={`shrink-0 text-[11px] font-medium ${tag.className}`}>
                            · {tag.label}
                        </span>
                    )}
                </div>

                <div className="text-right font-mono tabular-nums text-xs text-foreground whitespace-nowrap">
                    {activity.distance > 0 ? `${(activity.distance / 1000).toFixed(1)} km` : '—'}
                </div>

                <div className="text-right font-mono tabular-nums text-xs text-foreground-secondary whitespace-nowrap">
                    {formatDuration(activity.movingTime)}
                </div>

                <div className={`text-right font-mono tabular-nums text-xs whitespace-nowrap ${crossTraining && rideWatts ? 'text-accent-blue font-semibold' : 'text-foreground-secondary'}`}>
                    {primaryMetric}
                </div>

                <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                    {activity.hasHeartrate && activity.averageHr ? (
                        <>
                            <span className="font-mono tabular-nums text-xs text-foreground-secondary">
                                {Math.round(activity.averageHr)} bpm
                            </span>
                            {zones.length > 0 && (
                                <span
                                    className="inline-flex h-1.5 w-14 rounded-[2px] overflow-hidden bg-background-tertiary shrink-0"
                                    title={zones.map((z) => `${z.key}: ${Math.round(z.pct)}%`).join(', ')}
                                    aria-label={`HR zones ${zones.map((z) => `${z.key} ${Math.round(z.pct)}%`).join(', ')}`}
                                >
                                    {zones.map((seg) => (
                                        <span
                                            key={seg.key}
                                            style={{ width: `${seg.pct}%`, backgroundColor: seg.color }}
                                            className="h-full block"
                                        />
                                    ))}
                                </span>
                            )}
                        </>
                    ) : (
                        <span className="font-mono text-xs text-foreground-muted">—</span>
                    )}
                </div>

                <div className="text-right font-mono tabular-nums text-xs whitespace-nowrap">
                    {unifiedTss > 0 ? (
                        <span className="text-foreground font-semibold">{Math.round(unifiedTss)} TSS</span>
                    ) : estimatedLoad !== null ? (
                        <span className="text-foreground-secondary" title="Estimated from duration and average HR">{estimatedLoad} est.</span>
                    ) : activity.trimp ? (
                        <span className="text-foreground font-semibold">{Math.round(activity.trimp)} TRIMP</span>
                    ) : (
                        <span className="text-foreground-muted">—</span>
                    )}
                    {!crossTraining && activity.estimatedVdot && activity.estimatedVdot > 0 && (
                        <span className="text-foreground-muted ml-1.5">· {activity.estimatedVdot.toFixed(1)}</span>
                    )}
                </div>
            </div>

            {/* Mobile compact row */}
            <div className="md:hidden flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className={`shrink-0 ${crossTraining ? 'text-accent-blue' : 'text-[var(--accent-cobalt)]'}`}>
                            {activityIcons[activity.type] ?? activityIcons.OTHER}
                        </span>
                        <span className="font-medium text-sm text-foreground truncate">
                            {getDisplayActivityName(activity)}
                        </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-foreground-muted shrink-0">
                        {dateShort}
                    </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-foreground-secondary pl-6">
                    <div className="flex items-center gap-3">
                        {activity.distance > 0 && <span>{(activity.distance / 1000).toFixed(1)} km</span>}
                        <span>{formatDuration(activity.movingTime)}</span>
                        {primaryMetric !== '—' && (
                            <span className={crossTraining && rideWatts ? 'text-accent-blue font-semibold' : ''}>
                                {primaryMetric}
                            </span>
                        )}
                        {activity.hasHeartrate && activity.averageHr && (
                            <span>{Math.round(activity.averageHr)} bpm</span>
                        )}
                    </div>
                    {unifiedTss > 0 ? (
                        <span className="text-foreground font-semibold">{Math.round(unifiedTss)} TSS</span>
                    ) : estimatedLoad !== null ? (
                        <span className="text-foreground-muted" title="Estimated from duration and average HR">
                            {estimatedLoad} est.
                        </span>
                    ) : null}
                </div>
            </div>
        </div>
    );
});

ActivityRow.displayName = 'ActivityRow';

export function ActivityList({
    activities,
    isLoading,
    userHrMax,
    vdotCorrectionFactor,
    selectedIds,
    onSelectionChange,
    selectionDisabled,
}: ActivityListProps) {
    const [selectedActivity, setSelectedActivity] = useState<ActivityListItem | null>(null);
    const parentRef = useRef<HTMLDivElement>(null);

    const isVirtualized = !isLoading && activities.length > 40;
    const getItemKey = useCallback((index: number) => activities[index].id, [activities]);

    const rowVirtualizer = useVirtualizer({
        enabled: isVirtualized,
        getItemKey,
        count: activities.length,
        getScrollElement: () => parentRef.current,
        estimateSize: () => 56,
        overscan: 8,
    });

    const handleActivityClick = useCallback((activity: ActivityListItem) => {
        setSelectedActivity(activity);
    }, []);

    const handleModalClose = useCallback(() => {
        setSelectedActivity(null);
    }, []);

    if (isLoading) {
        return (
            <div className="glass-card divide-y divide-line overflow-hidden">
                {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="px-4 py-3.5 flex items-center justify-between gap-4">
                        <div className="h-4 bg-background-tertiary rounded w-16" />
                        <div className="h-4 bg-background-tertiary rounded flex-1 max-w-xs" />
                        <div className="h-4 bg-background-tertiary rounded w-20" />
                    </div>
                ))}
            </div>
        );
    }

    if (activities.length === 0) {
        return (
            <div className="glass-card p-8 text-center">
                <Activity className="w-10 h-10 mx-auto text-foreground-muted mb-3 block" aria-hidden="true" />
                <p className="text-sm font-medium text-foreground">No activities yet</p>
                <p className="text-xs text-foreground-muted mt-1">
                    Connect Strava or log a session to populate your training log.
                </p>
            </div>
        );
    }

    const rows = isVirtualized
        ? rowVirtualizer.getVirtualItems().map(({ index, start }) => ({ index, start }))
        : activities.map((_, index) => ({ index, start: undefined }));

    return (
        <>
            <div className="glass-card overflow-hidden">
                {/* Desktop table header */}
                <div
                    className={`hidden md:grid items-center gap-3 px-4 py-2.5 border-b border-line bg-background-tertiary/60 text-xs font-medium text-foreground-muted ${
                        onSelectionChange
                            ? 'md:grid-cols-[32px_72px_minmax(0,1.7fr)_76px_68px_92px_138px_118px]'
                            : 'md:grid-cols-[72px_minmax(0,1.7fr)_76px_68px_92px_138px_118px]'
                    }`}
                >
                    {onSelectionChange && <span className="sr-only">Select</span>}
                    <span>Date</span>
                    <span>Session</span>
                    <span className="text-right">Distance</span>
                    <span className="text-right">Duration</span>
                    <span className="text-right">Pace / Power</span>
                    <span className="text-right">Avg HR &amp; zones</span>
                    <span className="text-right">Load</span>
                </div>

                <div
                    ref={parentRef}
                    role={isVirtualized ? 'region' : undefined}
                    aria-label={isVirtualized ? 'Activities' : undefined}
                    tabIndex={isVirtualized ? 0 : undefined}
                    style={isVirtualized ? { height: 560, overflow: 'auto' } : undefined}
                >
                    <div
                        className={isVirtualized ? 'relative' : 'divide-y divide-line'}
                        style={isVirtualized ? { height: rowVirtualizer.getTotalSize() } : undefined}
                    >
                        {rows.map(({ index, start }) => {
                            const activity = activities[index];
                            const name = getDisplayActivityName(activity);
                            return (
                                <div
                                    key={activity.id}
                                    ref={isVirtualized ? rowVirtualizer.measureElement : undefined}
                                    data-index={isVirtualized ? index : undefined}
                                    className={`flex items-center${isVirtualized ? ' absolute inset-x-0 top-0 border-b border-line' : ''}`}
                                    style={start === undefined ? undefined : { transform: `translateY(${start}px)` }}
                                >
                                    {onSelectionChange && (
                                        <div className="pl-4 shrink-0">
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${name}`}
                                                disabled={selectionDisabled}
                                                checked={selectedIds?.has(activity.id) ?? false}
                                                onChange={(event) => onSelectionChange(activity.id, event.target.checked)}
                                                className="h-6 w-6 accent-[var(--accent-cobalt)] rounded"
                                            />
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        className="appearance-none cursor-pointer text-left bg-transparent border-0 p-0 w-full focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-cobalt)]"
                                        onClick={() => handleActivityClick(activity)}
                                    >
                                        <span className="sr-only">View details for </span>
                                        <ActivityRow activity={activity} />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>

            {selectedActivity && (
                <ActivityDetailsModal
                    isOpen={true}
                    onClose={handleModalClose}
                    activity={selectedActivity}
                    userHrMax={userHrMax}
                    vdotCorrectionFactor={vdotCorrectionFactor}
                />
            )}
        </>
    );
}
