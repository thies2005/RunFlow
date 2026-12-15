import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses, handleApiError } from '@/lib/api/apiResponse';
import { StravaUploadError, uploadActivityToStrava } from '@/lib/strava/upload';

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    const { id } = await params;
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), {
            ...RATE_LIMITS.general,
            limit: 15,
            prefix: 'mobile-strava-upload',
        });
        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(rateLimitResult.retryAfter);
        }

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return errorResponses.unauthorized();
        }

        const result = await uploadActivityToStrava(user.id, id, {
            automatic: request.headers.get('X-RunFlow-Automatic') === 'true',
        });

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
                {
                    status: error.httpStatus,
                    headers: error.retryAfterSec ? { 'Retry-After': String(error.retryAfterSec) } : undefined,
                },
            );
        }
        return handleApiError(error, { path: `/api/mobile/v1/activities/${id}/strava-upload` });
    }
}
