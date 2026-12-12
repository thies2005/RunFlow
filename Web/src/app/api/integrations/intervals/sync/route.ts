import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { syncIntervalsForUser } from '@/lib/integrations/intervals';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.activities);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (await healthDataConsentWithdrawn(user.id)) {
            return NextResponse.json(
                { error: 'Health data consent is required before syncing activities from Intervals.icu.' },
                { status: 403 }
            );
        }

        const rawBody = await request.json().catch(() => ({}));
        const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
            ? (rawBody as Record<string, unknown>)
            : {};
        const daysBack = typeof body.daysBack === 'number' && Number.isFinite(body.daysBack) ? body.daysBack : 14;

        const result = await syncIntervalsForUser(user.id, daysBack);
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof Error && error.message.includes('not configured')) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        return handleError(error);
    }
}
