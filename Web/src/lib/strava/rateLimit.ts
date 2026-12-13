export class StravaRateLimitError extends Error {
    readonly retryAt: Date;
    constructor(header?: string | null) {
        super('Strava rate limit exceeded');
        const now = Date.now();
        const delay = header && /^\d+$/.test(header.trim()) ? Number(header) * 1000
            : Date.parse(header ?? '') - now;
        this.retryAt = new Date(now + (Number.isFinite(delay) && delay >= 0
            ? Math.max(1000, Math.min(delay, 86_400_000)) : 900_000));
    }
}

export function checkRateLimit(response: Response) {
    if (response.status === 429) throw new StravaRateLimitError(response.headers?.get('Retry-After'));
}
