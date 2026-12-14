import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';
import { StravaUploadError, uploadActivityToStrava } from '@/lib/strava/upload';

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> },
) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), {
            ...RATE_LIMITS.general,
            limit: 15,
            prefix: 'strava-upload',
        });
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many upload requests. Please try again shortly.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) },
            );
        }

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const result = await uploadActivityToStrava(session.user.id, id);

        return NextResponse.json(result, {
            status: result.status === 'processing' ? 202 : 200,
            headers: rateLimitHeaders(rateLimitResult),
        });
    } catch (error) {
        if (error instanceof StravaUploadError) {
            return NextResponse.json(
                {
                    error: error.message,
                    code: error.code,
                    ...(error.retryAfterSec ? { retryAfter: error.retryAfterSec } : {}),
                },
                { status: error.httpStatus },
            );
        }
        return handleError(error);
    }
}
