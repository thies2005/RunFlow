import { differenceInCalendarDays, startOfDay } from 'date-fns';

/** A bare schedule date is a calendar day, not a UTC instant. Timestamps are
 * displayed in the browser's local timezone, like activity detail dates. */
export function calendarDate(value: string | Date): Date {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const [year, month, day] = value.split('-').map(Number);
        return new Date(year, month - 1, day);
    }
    return new Date(value);
}

export function toLocalCalendarDate(
    value: string | Date,
    localKey?: string | null,
): Date {
    if (localKey && /^\d{4}-\d{2}-\d{2}$/.test(localKey)) {
        return calendarDate(localKey);
    }
    if (typeof value === 'string' && value.length >= 10 && /^\d{4}-\d{2}-\d{2}/.test(value)) {
        return calendarDate(value.slice(0, 10));
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return new Date(value.getFullYear(), value.getMonth(), value.getDate());
    }
    return calendarDate(value);
}

export function daysUntilRace(
    raceDate: string | Date,
    now: Date = new Date(),
): number {
    return differenceInCalendarDays(
        startOfDay(toLocalCalendarDate(raceDate)),
        startOfDay(now),
    );
}
