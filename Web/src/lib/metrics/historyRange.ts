// Exclude the partial day at the beginning of a rolling window. Keep the
// current (open) UTC day, consistent with DailyFitness and the weekly buckets.
export function historyCutoff(now: Date, months: number) {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() - months;
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month, Math.min(last, now.getUTCDate()) + 1));
}

export function lastSevenDays(now: Date) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6));
}
