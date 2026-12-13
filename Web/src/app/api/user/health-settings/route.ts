import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

export async function PUT(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const enableTracking = Boolean(body?.healthTrackingEnabled);

        if (enableTracking) {
            const txResult = await prisma.$transaction(async (tx) => {
                await lockHealthDataUser(tx, session.user.id);
                if (await healthDataConsentWithdrawn(session.user.id, tx)) {
                    return { withdrawn: true as const };
                }
                const user = await tx.user.update({
                    where: { id: session.user.id },
                    data: { healthTrackingEnabled: true },
                });
                return { withdrawn: false as const, user };
            });

            if (txResult.withdrawn) {
                return NextResponse.json(
                    { error: HEALTH_DATA_WITHDRAWN_MESSAGE },
                    { status: 403, headers: rateLimitHeaders(rateLimitResult) }
                );
            }

            return NextResponse.json(
                { healthTrackingEnabled: txResult.user.healthTrackingEnabled },
                { headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const user = await prisma.user.update({
            where: { id: session.user.id },
            data: { healthTrackingEnabled: false }
        });

        return NextResponse.json(
            { healthTrackingEnabled: user.healthTrackingEnabled },
            { headers: rateLimitHeaders(rateLimitResult) }
        );
    } catch (error) {
        return handleError(error);
    }
}
