'use client';

import { formatDistanceWithUnit, useUnits, formatSpeed, formatSpeedAsPace } from '@/lib/units';
import { useMemo } from 'react';
import Link from 'next/link';
import { addDays, endOfDay, format, isToday, startOfDay } from 'date-fns';
import { Check, Clock, MapPin, AlertCircle, GripVertical, Plus } from 'lucide-react';
import { useDroppable, useDraggable } from '@dnd-kit/core';
import { toast } from 'sonner';
import { downloadWorkoutFit } from '@/lib/plans/fit-export';
import { generateMyWhooshZwoXml } from '@/lib/plans/zwoExporter';
import type { WeekEntry } from './metrics';
import { COMPLIANCE_BORDER_CLASS, fmtDuration, fmtKm, fmtPace, getComplianceBand, resolveActivityTss } from './metrics';
import { colorsFor } from './workoutColors';
import type { MockActivity, MockWorkout } from './mockData';

export interface CalendarStatusTagItem {
    id: string;
    startDate: string;
    endDate?: string | null;
    status: string;
    type?: string;
    notes?: string | null;
}

interface WeeklyViewProps {
    weeks: WeekEntry[];
    statusTags?: CalendarStatusTagItem[];
    ftpWatts?: number;
    vdot?: number;
    onWorkoutClick?: (workout: MockWorkout) => void;
    onActivityClick?: (activity: MockActivity) => void;
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function WeeklyView({ weeks, statusTags = [], ftpWatts, vdot, onWorkoutClick, onActivityClick }: WeeklyViewProps) {
    if (weeks.length === 0) {
        return (
            <div className="flex items-center justify-center h-full text-foreground-muted text-sm">
                No data in range.
            </div>
        );
    }

    const now = new Date();
    return (
        <div className="flex flex-col gap-3 p-4">
            {weeks.map((week) => {
                const isCurrentWeek = now >= startOfDay(week.weekStart) && now <= endOfDay(addDays(week.weekStart, 6));
                return (
                    <WeekCard
                        key={week.weekStart.toISOString()}
                        week={week}
                        highlight={isCurrentWeek}
                        statusTags={statusTags}
                        ftpWatts={ftpWatts}
                        vdot={vdot}
                        onWorkoutClick={onWorkoutClick}
                        onActivityClick={onActivityClick}
                    />
                );
            })}
        </div>
    );
}

function WeekCard({
    week,
    highlight,
    statusTags,
    ftpWatts,
    vdot,
    onWorkoutClick,
    onActivityClick,
}: {
    week: WeekEntry;
    highlight: boolean;
    statusTags: CalendarStatusTagItem[];
    ftpWatts?: number;
    vdot?: number;
    onWorkoutClick?: (workout: MockWorkout) => void;
    onActivityClick?: (activity: MockActivity) => void;
}) {
    const days = useMemo(
        () => Array.from({ length: 7 }, (_, i) => addDays(week.weekStart, i)),
        [week],
    );

    return (
        <div className={`rounded-md border bg-background-secondary overflow-hidden ${highlight ? 'border-[var(--accent-cobalt)]/50' : 'border-line'}`}>
            {/* summary bar */}
            <WeekSummary week={week} />

            {/* 7-day rows */}
            <div className="divide-y divide-glass-border">
                {days.map((day, i) => {
                    const key = format(day, 'yyyy-MM-dd');
                    const dayEntry = week.days.find((d) => d.date === key);
                    const dayTags = statusTags.filter((t) => {
                        const start = (t.startDate || '').slice(0, 10);
                        const end = (t.endDate || t.startDate || '').slice(0, 10);
                        return Boolean(start) && key >= start && key <= end;
                    });
                    return (
                        <DayRow
                            key={key}
                            day={day}
                            dayName={DAY_NAMES[i]}
                            entry={dayEntry}
                            dayTags={dayTags}
                            ftpWatts={ftpWatts}
                            vdot={vdot ?? week.avgVdot ?? undefined}
                            onWorkoutClick={onWorkoutClick}
                            onActivityClick={onActivityClick}
                        />
                    );
                })}
            </div>
        </div>
    );
}

const PHASE_PILL_LABELS: Record<string, string> = {
    BASE: 'Base',
    BUILD: 'Build',
    PEAK: 'Peak',
    TAPER: 'Taper',
};

function WeekSummary({ week }: { week: WeekEntry }) {
    const { useImperial } = useUnits();
    const tsbPositive = week.tsb >= 0;
    const weekPhaseRaw = week.days
        .flatMap((d) => d.workouts)
        .map((w) => w.phase)
        .find((p): p is NonNullable<typeof p> => Boolean(p && PHASE_PILL_LABELS[p]));
    const weekPhaseLabel = weekPhaseRaw ? PHASE_PILL_LABELS[weekPhaseRaw] : null;
    const totalZoneSec = (week.zoneLowSec ?? 0) + (week.zoneModSec ?? 0) + (week.zoneHighSec ?? 0);
    const [lowPct, modPct, highPct] = (() => {
        if (totalZoneSec <= 0) return [0, 0, 0];
        const raw = [
            ((week.zoneLowSec ?? 0) / totalZoneSec) * 100,
            ((week.zoneModSec ?? 0) / totalZoneSec) * 100,
            ((week.zoneHighSec ?? 0) / totalZoneSec) * 100,
        ];
        const floored = raw.map((v) => Math.floor(v));
        let rem = 100 - (floored[0] + floored[1] + floored[2]);
        const order = [0, 1, 2].sort((a, b) => (raw[b] - floored[b]) - (raw[a] - floored[a]));
        for (let k = 0; k < rem; k++) {
            floored[order[k]] += 1;
        }
        return floored;
    })();
    return (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 border-b border-line bg-background-secondary">
            <div className="flex items-center gap-3">
                <span className="text-sm font-semibold text-foreground">{week.label}</span>
                {weekPhaseLabel && (
                    <span className="rounded-[4px] border border-line bg-background-tertiary px-1.5 py-0.5 text-[11px] font-medium text-foreground-muted">
                        {weekPhaseLabel}
                    </span>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <Stat label="TRIMP" value={week.trimp.toFixed(0)} className="text-negative" />
                <Stat label="Run" value={formatDistanceWithUnit(week.runDistance, useImperial, 1)} className="text-accent-blue" />
                {week.bikeDuration > 0 && (
                    <Stat label="Bike" value={`${(week.bikeDuration / 3600).toFixed(1)}h`} className="text-accent-blue" />
                )}
                <Stat
                    label="VO₂"
                    value={week.avgVdot != null ? week.avgVdot.toFixed(1) : '—'}
                    className="text-positive"
                />
                <Stat label="CTL" value={week.ctl.toFixed(0)} className="text-accent-blue" />
                <Stat label="ATL" value={week.atl.toFixed(0)} className="text-workout-tempo" />
                <Stat
                    label="TSB"
                    value={`${week.tsb >= 0 ? '+' : ''}${week.tsb.toFixed(0)}`}
                    className={tsbPositive ? 'text-positive' : 'text-negative'}
                />
                <Stat
                    label="TSS"
                    value={`${week.tss.toFixed(0)} / ${week.plannedTss.toFixed(0)}`}
                    className="text-workout-tempo"
                />
                {totalZoneSec > 0 && (
                    <span
                        className="inline-flex items-center gap-1.5 shrink-0"
                        role="img"
                        aria-label={`Intensity distribution: Low ${lowPct} percent, Moderate ${modPct} percent, High ${highPct} percent`}
                        title={`Intensity distribution — Low (Z1–Z2): ${lowPct}%, Moderate (Z3): ${modPct}%, High (Z4+): ${highPct}%`}
                    >
                        <span className="flex h-2 w-16 shrink-0 overflow-hidden rounded-full bg-background-tertiary border border-line/60">
                            <span style={{ width: `${lowPct}%` }} className="bg-emerald-500" />
                            <span style={{ width: `${modPct}%` }} className="bg-amber-500 dark:bg-amber-400" />
                            <span style={{ width: `${highPct}%` }} className="bg-rose-500" />
                        </span>
                        <span className="text-[10px] font-mono text-foreground-muted tabular-nums">
                            {lowPct}/{modPct}/{highPct}%
                        </span>
                    </span>
                )}
            </div>
        </div>
    );
}

function Stat({ label, value, className }: { label: string; value: string; className?: string }) {
    return (
        <span className="inline-flex items-baseline gap-1">
            <span className="text-[10px] text-foreground-muted">{label}</span>
            <span className={`font-medium font-mono ${className ?? 'text-foreground-secondary'}`}>{value}</span>
        </span>
    );
}

function DayRow({
    day,
    dayName: _dayName,
    entry,
    dayTags = [],
    ftpWatts,
    vdot,
    onWorkoutClick,
    onActivityClick,
}: {
    day: Date;
    dayName: string;
    entry?: import('./metrics').DayEntry;
    dayTags?: CalendarStatusTagItem[];
    ftpWatts?: number;
    vdot?: number;
    onWorkoutClick?: (workout: MockWorkout) => void;
    onActivityClick?: (activity: MockActivity) => void;
}) {
    const { useImperial } = useUnits();
    const key = format(day, 'yyyy-MM-dd');
    const { isOver, setNodeRef } = useDroppable({
        id: `day-${key}`,
        data: { date: key },
    });

    const today = isToday(day);
    const trimp = entry?.trimp ?? 0;
    const fill = trimpFillBg(trimp);

    const todayKey = format(new Date(), 'yyyy-MM-dd');
    const isPastDay = key < todayKey;
    const activities = entry?.activities ?? [];
    const planned = entry?.workouts ?? [];
    const unfulfilled = planned.filter((w) => !w.completed);

    return (
        <div
            ref={setNodeRef}
            id={today ? 'calendar-today-anchor' : undefined}
            className={`group flex items-stretch hover:bg-background-tertiary transition-colors ${fill} ${
                isOver ? 'ring-1 ring-inset ring-[var(--accent-cobalt)]/50 bg-[var(--accent-cobalt-soft)]/30' : ''
            }`}
        >
            {/* date column */}
            <div className="w-16 shrink-0 flex flex-col items-center justify-center py-2 border-r border-line">
                <span className="text-[10px] text-foreground">{format(day, 'EEE')}</span>
                <span className={`text-base font-semibold font-mono ${today ? 'text-accent-orange' : 'text-foreground'}`}>
                    {format(day, 'd')}
                </span>
                {trimp > 0 && <span className="text-[10px] text-foreground font-mono">{trimp.toFixed(0)}</span>}
            </div>

            {/* cards */}
            <div className="flex-1 flex flex-wrap items-center gap-1.5 py-2 px-3">
                {dayTags.map((tag) => {
                    const label = tag.status || tag.type || 'REST';
                    return (
                        <span
                            key={tag.id}
                            title={tag.notes || label}
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide border ${
                                label === 'INJURED' || label === 'SICK'
                                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                    : label === 'TRAVEL'
                                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                        : 'border-accent-blue/40 bg-accent-blue/10 text-accent-blue'
                            }`}
                        >
                            {label}
                        </span>
                    );
                })}
                {activities.length === 0 && unfulfilled.length === 0 && dayTags.length === 0 && (
                    <span className="text-xs text-foreground-muted italic self-center">Rest</span>
                )}

                {/* completed activities */}
                {activities.map((a) => {
                    const c = colorsFor(a.type);
                    const isBike = a.sport ? a.sport === 'BIKE' : a.type === 'RIDE';
                    const isSwim = a.sport ? a.sport === 'SWIM' : a.type === 'SWIM';
                    const isRun = a.sport ? a.sport === 'RUN' : (a.type as string) === 'RUN';

                    let effortMetric: string | null = null;
                    if (isBike) {
                        const titleWattsMatch = (a.name || '').match(/\b(\d{2,4})\s*w(?:atts)?\b/i);
                        const titleWatts = titleWattsMatch ? parseInt(titleWattsMatch[1], 10) : null;
                        const watts = a.npWatts ?? a.averageWatts ?? (titleWatts && titleWatts >= 40 && titleWatts <= 1500 ? titleWatts : null);
                        if (watts && watts > 0) {
                            effortMetric = `${Math.round(watts)}W`;
                        } else if (a.duration > 0 && a.distance > 0) {
                            effortMetric = `${formatSpeed(a.distance / a.duration, useImperial)} ${useImperial ? 'mph' : 'km/h'}`;
                        }
                    } else if (isSwim) {
                        if (a.duration > 0 && a.distance > 0) {
                            effortMetric = fmtPace(a.duration / (a.distance / 100), '100m');
                        }
                    } else if (isRun) {
                        if (a.duration > 0 && a.distance > 0) {
                            effortMetric = formatSpeedAsPace(a.distance / a.duration, useImperial);
                        }
                    }

                    const loadMetric = isBike && a.bikeTss != null
                        ? `TSS ${Math.round(a.bikeTss)}`
                        : a.trimp != null
                            ? `TRIMP ${Math.round(a.trimp)}`
                            : null;

                    const linkedWorkout = planned.find((w) => w.linkedActivityId === a.id);
                    const actualTss = resolveActivityTss(a);
                    const complianceBand = getComplianceBand(actualTss, linkedWorkout?.plannedTss, false);

                    return (
                        <button
                            key={a.id}
                            type="button"
                            onClick={() => onActivityClick?.(a)}
                            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs text-left cursor-pointer hover:brightness-110 transition-[filter] ${c.bg} ${c.text} ${COMPLIANCE_BORDER_CLASS[complianceBand]} ring-1 ring-inset ring-foreground/40`}
                            title="Completed activity — click for details"
                        >
                            <Check className="w-3 h-3 text-positive shrink-0" />
                            <span className="font-medium text-foreground">{a.name}</span>
                            {a.distance > 0 ? (
                                <span className="flex items-center gap-0.5 text-foreground-secondary font-mono">
                                    <MapPin className="w-3 h-3" />
                                    {useImperial ? formatDistanceWithUnit(a.distance, true, 1) : fmtKm(a.distance)}
                                </span>
                            ) : a.duration > 0 ? (
                                <span className="flex items-center gap-0.5 text-foreground-secondary font-mono">
                                    <Clock className="w-3 h-3" />
                                    {fmtDuration(a.duration)}
                                </span>
                            ) : null}
                            {effortMetric && <span className="text-foreground-secondary font-mono">{effortMetric}</span>}
                            {linkedWorkout?.plannedTss ? (
                                <span className="text-foreground-secondary font-mono">
                                    {Math.round(actualTss ?? 0)} / {Math.round(linkedWorkout.plannedTss)} TSS
                                </span>
                            ) : (
                                loadMetric && <span className="text-foreground-secondary font-mono">{loadMetric}</span>
                            )}
                        </button>
                    );
                })}

                {/* planned-only workouts */}
                {unfulfilled.map((w) => (
                    <DraggableWorkoutPill
                        key={w.id}
                        workout={w}
                        isPastMissed={isPastDay && w.type !== 'REST'}
                        ftpWatts={ftpWatts}
                        vdot={vdot}
                        onClick={() => onWorkoutClick?.(w)}
                    />
                ))}
            </div>

            <div className="flex items-center pr-2 shrink-0">
                <Link
                    href="/plan-advanced"
                    aria-label={`Add workout on ${key}`}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1 rounded text-foreground-muted hover:text-foreground transition-opacity"
                >
                    <Plus className="w-3.5 h-3.5" />
                </Link>
            </div>
        </div>
    );
}

function DraggableWorkoutPill({
    workout,
    isPastMissed = false,
    ftpWatts,
    vdot,
    onClick,
}: {
    workout: MockWorkout;
    isPastMissed?: boolean;
    ftpWatts?: number;
    vdot?: number;
    onClick?: () => void;
}) {
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } = useDraggable({
        id: workout.id,
        data: { workout },
    });

    const style = transform
        ? {
              transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
              zIndex: 40,
          }
        : undefined;

    const c = colorsFor(workout.type);
    const isBike = workout.type === 'RIDE' || workout.sport === 'BIKE';
    const isSwim = workout.type === 'SWIM' || workout.sport === 'SWIM';

    const scheduled = new Date(workout.scheduledDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const isPastDue = scheduled < today && !workout.completed;

    const handleExportFit = (e: React.MouseEvent) => {
        e.stopPropagation();
        try {
            downloadWorkoutFit(workout, undefined, { ftpWatts, vdot });
            toast.success('Downloaded .fit file');
        } catch {
            toast.error('Failed to export .fit file');
        }
    };

    const handleExportZwo = (e: React.MouseEvent) => {
        e.stopPropagation();
        try {
            const xml = generateMyWhooshZwoXml({
                name: workout.name,
                description: `Target TSS: ${workout.plannedTss || 50}`,
                workoutType: workout.type,
                targetDurationSeconds: workout.targetDuration || 3600,
                phase: workout.phase,
                structuredSteps: (workout as any).structuredSteps || null,
            });
            const blob = new Blob([xml], { type: 'application/xml' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${(workout.name || workout.type).replace(/[^a-z0-9-_]+/gi, '_')}.zwo`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast.success('Downloaded .zwo file');
        } catch {
            toast.error('Failed to export .zwo file');
        }
    };

    let targetChip: string | null = null;
    if (isBike) {
        if (workout.targetPowerMinWatts && workout.targetPowerMaxWatts) {
            targetChip = `${workout.targetPowerMinWatts}-${workout.targetPowerMaxWatts}W`;
        } else if (workout.targetPowerWatts) {
            targetChip = `${workout.targetPowerWatts}W`;
        }
    } else if (isSwim) {
        if (workout.targetPaceMinSecondsPerKm) {
            targetChip = fmtPace(workout.targetPaceMinSecondsPerKm, '100m');
        }
    } else {
        if (workout.targetPaceMinSecondsPerKm && workout.targetPaceMaxSecondsPerKm) {
            targetChip = `${fmtPace(workout.targetPaceMinSecondsPerKm, '')}–${fmtPace(workout.targetPaceMaxSecondsPerKm, 'km')}`;
        } else if (workout.targetPaceMinSecondsPerKm) {
            targetChip = fmtPace(workout.targetPaceMinSecondsPerKm, 'km');
        }
    }

    return (
        <div
            ref={setNodeRef}
            style={style}
            {...listeners}
            onClick={onClick}
            className={`group flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-2 sm:py-1.5 rounded-md text-xs cursor-pointer select-none transition-all min-w-0 ${
                isDragging ? 'opacity-50 ring-2 ring-accent-orange' : 'opacity-90 hover:opacity-100 hover:brightness-110'
            } ${c.bg} ${c.text} ${isPastMissed ? COMPLIANCE_BORDER_CLASS.red : ''} border border-dashed border-foreground/20`}
            title="Planned workout — click for details, drag to reschedule"
        >
            <GripVertical className="w-4 h-4 shrink-0 text-foreground-secondary" aria-hidden="true" />
            {isPastDue ? (
                <span title="Past due" className="inline-flex shrink-0">
                    <AlertCircle className="w-3 h-3 text-workout-tempo" />
                </span>
            ) : (
                <span title="Scheduled" className="inline-flex shrink-0">
                    <Clock className="w-3 h-3 text-foreground-muted" />
                </span>
            )}
            <button
                type="button"
                ref={setActivatorNodeRef}
                {...attributes}
                className="font-medium text-foreground text-left min-h-6 break-words min-w-0 flex-1 sm:flex-none basis-[calc(100%-1.5rem)] sm:basis-auto"
            >
                {workout.name}
            </button>
            {workout.targetDistance ? (
                <span className="flex items-center gap-0.5 text-foreground-secondary font-mono">
                    <MapPin className="w-3 h-3" />
                    {fmtKm(workout.targetDistance)}
                </span>
            ) : workout.targetDuration ? (
                <span className="flex items-center gap-0.5 text-foreground-secondary font-mono">
                    <Clock className="w-3 h-3" />
                    {fmtDuration(workout.targetDuration)}
                </span>
            ) : null}
            {targetChip && (
                <span className="text-foreground-secondary font-mono font-medium">{targetChip}</span>
            )}
            {workout.plannedTss != null && workout.plannedTss > 0 && (
                <span className="text-foreground-muted font-mono">TSS {workout.plannedTss.toFixed(0)}</span>
            )}
            <div className="flex items-center gap-1 ml-auto shrink-0 sm:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                {workout.type !== 'REST' && <button
                    type="button"
                    onClick={handleExportFit}
                    className="px-1.5 min-h-6 rounded text-[11px] font-mono font-semibold bg-background-tertiary hover:bg-background border border-line text-foreground-muted hover:text-foreground"
                    title="Export as Garmin/Wahoo/Coros .fit"
                >
                    .FIT
                </button>}
                {isBike && (
                    <button
                        type="button"
                        onClick={handleExportZwo}
                        className="px-1.5 min-h-6 rounded text-[11px] font-mono font-semibold bg-background-tertiary hover:bg-background border border-line text-positive hover:text-positive"
                        title="Export as MyWhoosh/Zwift .zwo"
                    >
                        .ZWO
                    </button>
                )}
            </div>
        </div>
    );
}

function trimpFillBg(trimp: number): string {
    if (trimp <= 0) return '';
    if (trimp < 20) return 'bg-zone-1/5';
    if (trimp < 40) return 'bg-zone-1/10';
    if (trimp < 70) return 'bg-zone-3/10';
    if (trimp < 100) return 'bg-zone-4/15';
    if (trimp < 140) return 'bg-zone-5/20';
    return 'bg-zone-5/30';
}
