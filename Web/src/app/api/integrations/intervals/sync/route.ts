import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { syncIntervalsForUser } from '@/lib/integrations/intervals';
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

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json().catch(() => ({}));
        const daysBack = typeof body.daysBack === 'number' && Number.isFinite(body.daysBack) ? body.daysBack : 14;

        const result = await syncIntervalsForUser(session.user.id, daysBack);
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof Error && error.message.includes('not configured')) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        return handleError(error);
    }
}
