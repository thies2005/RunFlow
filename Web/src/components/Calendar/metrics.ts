import { calendarDate } from '@/lib/plans/calendar-date';
/**
 * Training-load metrics for the calendar preview.
 *
 * Implements:
 *  - TRIMP colour scale (Runalyze-style red intensity ramp)
 *  - Period aggregations (per-day, per-week, per-month)
 *  - Rolling CTL / ATL / TSB (classic exponentially-weighted moving averages)
 *
 * These mirror the semantics used in the Runalyze fitness chart (CTL=green,
 * ATL=orange, TSB=green>0 / red<0) but computed locally from TRIMP/TSS.
 */

import { addDays, format, startOfWeek } from 'date-fns';
import { dayKey } from './mockData';

export interface DayEntry {
    date: string;
    activities: import('./mockData').MockActivity[];
    workouts: import('./mockData').MockWorkout[];
    trimp: number;
    tss: number;
    plannedTss: number;
    distance: number;
    runDistance: number;
    bikeDistance: number;
    bikeDuration: number;
    duration: number;
    vdots: number[];
    zoneLowSec?: number;
    zoneModSec?: number;
    zoneHighSec?: number;
}

export interface WeekEntry {
    weekStart: Date;
    weekEnd: Date;
    label: string;
    days: DayEntry[];
    trimp: number;
    tss: number;
    plannedTss: number;
    distance: number;
    runDistance: number;
    bikeDistance: number;
    bikeDuration: number;
    avgVdot: number | null;
    ctl: number;
    atl: number;
    tsb: number;
    zoneLowSec?: number;
    zoneModSec?: number;
    zoneHighSec?: number;
}

export interface MonthEntry {
    monthStart: Date;
    label: string;
    days: DayEntry[];
    trimp: number;
    tss: number;
    plannedTss: number;
    distance: number;
    runDistance: number;
    bikeDistance: number;
    bikeDuration: number;
    avgVdot: number | null;
}

/* ------------------------------------------------------------------ TRIMP colour */

/**
 * Runalyze uses a red intensity ramp for daily/period TRIMP load:
 *   0        -> very faint
 *   low load -> #c86060 (light red)
 *   mid load -> #c83232
 *   high load-> #c80000 (dark red)
 *
 * For a *day* cell background we return a fill + text colour tier so the grid
 * visually communicates training stress at a glance (darker = harder day).
 */
export function trimpFill(trimp: number): { bg: string; text: string; tier: string } {
    if (trimp <= 0) return { bg: 'bg-background-secondary', text: 'text-foreground-muted', tier: 'rest' };
    if (trimp < 20) return { bg: 'bg-zone-1/15', text: 'text-zone-1', tier: 'very easy' };
    if (trimp < 40) return { bg: 'bg-zone-1/25', text: 'text-zone-1', tier: 'easy' };
    if (trimp < 70) return { bg: 'bg-zone-3/25', text: 'text-zone-3', tier: 'moderate' };
    if (trimp < 100) return { bg: 'bg-zone-4/30', text: 'text-zone-4', tier: 'hard' };
    if (trimp < 140) return { bg: 'bg-zone-5/35', text: 'text-zone-5', tier: 'very hard' };
    return { bg: 'bg-zone-5/50', text: 'text-negative', tier: 'overload' };
}

/** Compact label for a TRIMP value in a tooltip / detail. */
export function trimpLabel(trimp: number): string {
    return trimpFill(trimp).tier;
}

/* --------------------------------------------------------------- period builders */

/**
 * Build a flat map of yyyy-MM-dd -> aggregated day entry.
 */
export function buildDays(
    activities: import('./mockData').MockActivity[],
    workouts: import('./mockData').MockWorkout[],
    from: Date,
    to: Date,
): Map<string, DayEntry> {
    const byDay = new Map<string, DayEntry>();

    const ensure = (d: Date): DayEntry => {
        const k = format(d, 'yyyy-MM-dd');
        let e = byDay.get(k);
        if (!e) {
            e = {
                date: k,
                activities: [],
                workouts: [],
                trimp: 0,
                tss: 0,
                plannedTss: 0,
                distance: 0,
                runDistance: 0,
                bikeDistance: 0,
                bikeDuration: 0,
                duration: 0,
                vdots: [],
                zoneLowSec: 0,
                zoneModSec: 0,
                zoneHighSec: 0,
            };
            byDay.set(k, e);
        }
        return e;
    };

    for (let d = new Date(from); d <= to; d = addDays(d, 1)) {
        ensure(new Date(d));
    }

    for (const a of activities) {
        const d = new Date(a.startDate);
        if (dayKey(d) < dayKey(from) || dayKey(d) > dayKey(to)) continue;
        const e = ensure(d);
        e.activities.push(a);
        e.trimp += a.trimp ?? 0;
        const isStrength = (a as any).sport === 'STRENGTH' || a.type === 'STRENGTH' || (a.name && /strength|gym|core|weights/i.test(a.name));
        const resolvedActTss = a.bikeTss ?? a.tss ?? (isStrength ? Math.round((a.duration / 3600) * 36) : a.trimp != null ? Math.round(a.trimp * 0.85) : 0);
        e.tss += resolvedActTss;
        e.distance += a.distance;
        e.duration += a.duration;
        const isRide = a.sport === 'BIKE' || a.type === 'RIDE';
        const isSwim = a.sport === 'SWIM' || a.type === 'SWIM';
        const isRun = !isRide && !isSwim && !isStrength && (
            a.sport === 'RUN' ||
            (!a.sport && a.type !== 'REST' && a.type !== 'BRICK' && a.type !== 'OTHER')
        );
        if (isRide) {
            e.bikeDistance += a.distance ?? 0;
            e.bikeDuration += a.duration ?? 0;
        } else if (isRun) {
            e.runDistance += a.distance ?? 0;
        }
        if (a.vdot != null) e.vdots.push(a.vdot);
        const pLow = (a.powerZone1Time ?? 0) + (a.powerZone2Time ?? 0);
        const pMod = (a.powerZone3Time ?? 0);
        const pHigh = (a.powerZone4Time ?? 0) + (a.powerZone5Time ?? 0) + (a.powerZone6Time ?? 0) + (a.powerZone7Time ?? 0);
        if (pLow + pMod + pHigh > 0) {
            e.zoneLowSec = (e.zoneLowSec ?? 0) + pLow;
            e.zoneModSec = (e.zoneModSec ?? 0) + pMod;
            e.zoneHighSec = (e.zoneHighSec ?? 0) + pHigh;
        } else {
            const hLow = (a.hrZone1Time ?? 0) + (a.hrZone2Time ?? 0);
            const hMod = (a.hrZone3Time ?? 0);
            const hHigh = (a.hrZone4Time ?? 0) + (a.hrZone5Time ?? 0) + (a.hrZone6Time ?? 0) + (a.hrZone7Time ?? 0);
            if (hLow + hMod + hHigh > 0) {
                e.zoneLowSec = (e.zoneLowSec ?? 0) + hLow;
                e.zoneModSec = (e.zoneModSec ?? 0) + hMod;
                e.zoneHighSec = (e.zoneHighSec ?? 0) + hHigh;
            }
        }
    }

    for (const w of workouts) {
        const d = calendarDate(w.scheduledDate);
        if (dayKey(d) < dayKey(from) || dayKey(d) > dayKey(to)) continue;
        const e = ensure(d);
        e.workouts.push(w);
        e.plannedTss += w.plannedTss ?? 0;
    }

    return byDay;
}

/** Weeks (Mon-Sun) between `from` and `to`, in order. */
export function buildWeeks(
    days: Map<string, DayEntry>,
    from: Date,
    to: Date,
): WeekEntry[] {
    // align to Monday
    let cursor = startOfWeek(new Date(from), { weekStartsOn: 1 });
    cursor.setHours(0, 0, 0, 0);

    const weeks: WeekEntry[] = [];
    while (cursor <= to) {
        const ws = new Date(cursor);
        const we = addDays(ws, 6);
        const dayEntries: DayEntry[] = [];
        for (let i = 0; i < 7; i++) {
            const dayDate = addDays(ws, i);
            const k = format(dayDate, 'yyyy-MM-dd');
            const e = days.get(k);
            if (e) dayEntries.push(e);
        }
        const trimp = dayEntries.reduce((s, d) => s + d.trimp, 0);
        const tss = dayEntries.reduce((s, d) => s + d.tss, 0);
        const plannedTss = dayEntries.reduce((s, d) => s + d.plannedTss, 0);
        const distance = dayEntries.reduce((s, d) => s + d.distance, 0);
        const runDistance = dayEntries.reduce((s, d) => s + d.runDistance, 0);
        const bikeDistance = dayEntries.reduce((s, d) => s + d.bikeDistance, 0);
        const bikeDuration = dayEntries.reduce((s, d) => s + d.bikeDuration, 0);
        const zoneLowSec = dayEntries.reduce((s, d) => s + (d.zoneLowSec ?? 0), 0);
        const zoneModSec = dayEntries.reduce((s, d) => s + (d.zoneModSec ?? 0), 0);
        const zoneHighSec = dayEntries.reduce((s, d) => s + (d.zoneHighSec ?? 0), 0);
        const allVdots = dayEntries.flatMap((d) => d.vdots);
        const avgVdot = allVdots.length ? allVdots.reduce((a, b) => a + b, 0) / allVdots.length : null;

        const fmt = (d: Date) =>
            d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

        weeks.push({
            weekStart: ws,
            weekEnd: we,
            label: `${fmt(ws)} – ${fmt(we)}`,
            days: dayEntries,
            trimp,
            tss,
            plannedTss,
            distance,
            runDistance,
            bikeDistance,
            bikeDuration,
            avgVdot,
            ctl: 0, // filled below
            atl: 0,
            tsb: 0,
            zoneLowSec,
            zoneModSec,
            zoneHighSec,
        });
        cursor = addDays(cursor, 7);
    }
    return weeks;
}

/* --------------------------------------------------------- CTL / ATL / TSB (EWMA) */

export interface FitnessHistoryPoint {
    date: string;
    ctl: number;
    atl: number;
    tsb: number;
}

/** Use recorded fitness where available and advance the model for every other day. */
export function fillFitness(
    weeks: WeekEntry[],
    opts?: { initialCtl?: number; initialAtl?: number; history?: FitnessHistoryPoint[]; todayKey?: string },
): WeekEntry[] {
    const historyByDate = new Map((opts?.history ?? []).map((p) => [p.date, p]));
    const todayKey = opts?.todayKey ?? format(new Date(), 'yyyy-MM-dd');
    let ctl = historyByDate.size > 0 ? 0 : (opts?.initialCtl ?? 50);
    let atl = historyByDate.size > 0 ? 0 : (opts?.initialAtl ?? 55);
    const ctlDecay = Math.exp(-1 / 42);
    const atlDecay = Math.exp(-1 / 7);

    for (const week of weeks) {
        const dayByKey = new Map(week.days.map((d) => [d.date, d]));
        for (let i = 0; i < 7; i++) {
            const dateKey = format(addDays(week.weekStart, i), 'yyyy-MM-dd');
            const historyPoint = historyByDate.get(dateKey);
            if (historyPoint) {
                ctl = historyPoint.ctl;
                atl = historyPoint.atl;
            } else {
                const day = dayByKey.get(dateKey);
                const actualLoad = day && day.tss > 0 ? day.tss : 0;
                const load = actualLoad > 0 ? actualLoad : (dateKey > todayKey ? (day?.plannedTss ?? 0) : 0);
                ctl = ctl * ctlDecay + load * (1 - ctlDecay);
                atl = atl * atlDecay + load * (1 - atlDecay);
            }
        }
        const c = Math.round(ctl);
        const a = Math.round(atl);
        week.ctl = c;
        week.atl = a;
        week.tsb = c - a;
    }
    return weeks;
}

/* --------------------------------------------------------------- month grouping */

export function buildMonth(
    days: Map<string, DayEntry>,
    year: number,
    month: number, // 0-based
): MonthEntry {
    const monthStart = new Date(year, month, 1);
    const monthEnd = new Date(year, month + 1, 0);
    const dayEntries: DayEntry[] = [];
    for (let d = new Date(monthStart); d <= monthEnd; d = addDays(d, 1)) {
        const e = days.get(format(d, 'yyyy-MM-dd'));
        if (e) dayEntries.push(e);
    }
    const trimp = dayEntries.reduce((s, d) => s + d.trimp, 0);
    const tss = dayEntries.reduce((s, d) => s + d.tss, 0);
    const plannedTss = dayEntries.reduce((s, d) => s + d.plannedTss, 0);
    const distance = dayEntries.reduce((s, d) => s + d.distance, 0);
    const runDistance = dayEntries.reduce((s, d) => s + d.runDistance, 0);
    const bikeDistance = dayEntries.reduce((s, d) => s + d.bikeDistance, 0);
    const bikeDuration = dayEntries.reduce((s, d) => s + d.bikeDuration, 0);
    const allVdots = dayEntries.flatMap((d) => d.vdots);
    const avgVdot = allVdots.length ? allVdots.reduce((a, b) => a + b, 0) / allVdots.length : null;

    return {
        monthStart,
        label: monthStart.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
        days: dayEntries,
        trimp,
        tss,
        plannedTss,
        distance,
        runDistance,
        bikeDistance,
        bikeDuration,
        avgVdot,
    };
}

export type ComplianceBand = 'green' | 'yellow' | 'red' | 'unplanned';

export function resolveActivityTss(
    activity: { bikeTss?: number | null; tss?: number | null; trimp?: number | null },
): number | null {
    if (typeof activity.bikeTss === 'number' && Number.isFinite(activity.bikeTss) && activity.bikeTss > 0) {
        return activity.bikeTss;
    }
    if (typeof activity.tss === 'number' && Number.isFinite(activity.tss) && activity.tss > 0) {
        return activity.tss;
    }
    if (typeof activity.trimp === 'number' && Number.isFinite(activity.trimp) && activity.trimp > 0) {
        return Math.round(activity.trimp * 0.85);
    }
    return activity.bikeTss ?? activity.tss ?? null;
}

export function getComplianceBand(
    actualTss: number | null | undefined,
    plannedTss: number | null | undefined,
    isPastMissed: boolean = false,
): ComplianceBand {
    if (isPastMissed) return 'red';
    if (typeof plannedTss !== 'number' || plannedTss <= 0) return 'unplanned';
    const actual = typeof actualTss === 'number' && Number.isFinite(actualTss) ? actualTss : 0;
    const ratio = actual / plannedTss;
    if (ratio >= 0.8 && ratio <= 1.2) return 'green';
    if ((ratio >= 0.5 && ratio < 0.8) || (ratio > 1.2 && ratio <= 1.5)) return 'yellow';
    return 'red';
}

export const COMPLIANCE_BORDER_CLASS: Record<ComplianceBand, string> = {
    green: 'border-l-[3px] border-l-positive',
    yellow: 'border-l-[3px] border-l-workout-tempo',
    red: 'border-l-[3px] border-l-negative',
    unplanned: 'border-l-[3px] border-l-foreground-muted/40',
};

/* --------------------------------------------------------------- formatting */

export function fmtKm(m: number): string {
    return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)}k`;
}

export function fmtDuration(sec: number): string {
    if (!Number.isFinite(sec) || sec <= 0) return '0m';
    const totalMin = Math.round(sec / 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h > 0) return `${h}h${m.toString().padStart(2, '0')}m`;
    return `${m}m`;
}

export function fmtPace(sec: number, unit: string = 'km'): string {
    if (!Number.isFinite(sec) || sec <= 0) return '—';
    const totalSec = Math.round(sec);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return unit ? `${m}:${s.toString().padStart(2, '0')}/${unit}` : `${m}:${s.toString().padStart(2, '0')}`;
}
