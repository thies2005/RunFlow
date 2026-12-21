// A tab can retain the original form briefly after another tab changes the session cookie.
// Older clients and native uploads do not send this additional consistency check.
export function activityAccountChanged(request: Request, userId: string) {
    const expected = request.headers.get('X-RunFlow-Athlete');
    return expected !== null && expected !== userId;
}

export const ACCOUNT_CHANGED = 'Account changed. Switch back to the original account before saving.';

export function athleteRead(userId: string | undefined, signal?: AbortSignal): RequestInit {
    if (!userId) throw new Error('Sign in before loading activities.');
    return { cache: 'no-store', signal, headers: { 'X-RunFlow-Athlete': userId } };
}
