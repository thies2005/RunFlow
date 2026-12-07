import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { handleError } from '@/lib/errors/handler';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses } from '@/lib/api/apiResponse';
import { serializeBaseline } from '@/lib/readiness/serialization';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export async function GET(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(rateLimitResult.retryAfter);
        }

        const authUser = await getAuthenticatedUser(request);
        if (!authUser) {
            return errorResponses.unauthorized();
        }

        const baseline = await prisma.readinessBaseline.findUnique({
            where: { userId: authUser.id },
        });

        if (!baseline) {
            return NextResponse.json(null, { headers: rateLimitHeaders(rateLimitResult) });
        }

        return NextResponse.json(serializeBaseline(baseline), { headers: rateLimitHeaders(rateLimitResult) });
    } catch (error) {
        return handleError(error);
    }
}

export async function PUT(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(rateLimitResult.retryAfter);
        }

        const authUser = await getAuthenticatedUser(request);
        if (!authUser) {
            return errorResponses.unauthorized();
        }

        const body = await request.json();

        // Take the shared per-user health-data lock and re-read consent inside
        // the write transaction so a concurrent withdrawal cannot be defeated
        // by an in-flight baseline sync.
        const baseline = await prisma.$transaction(async (tx) => {
            await lockHealthDataUser(tx, authUser.id);
            if (await healthDataConsentWithdrawn(authUser.id, tx)) {
                return null;
            }
            return tx.readinessBaseline.upsert({
                where: { userId: authUser.id },
                create: {
                    userId: authUser.id,
                    rhrMedian30Day: body.rhrMedian30Day,
                    sleepAverage28Day: body.sleepAverage28Day,
                    lastUpdated: new Date(),
                },
                update: {
                    rhrMedian30Day: body.rhrMedian30Day,
                    sleepAverage28Day: body.sleepAverage28Day,
                    lastUpdated: new Date(),
                },
            });
        });

        if (!baseline) {
            return errorResponses.badRequest(HEALTH_DATA_WITHDRAWN_MESSAGE);
        }

        return NextResponse.json(serializeBaseline(baseline), { headers: rateLimitHeaders(rateLimitResult) });
    } catch (error) {
        return handleError(error);
    }
}
