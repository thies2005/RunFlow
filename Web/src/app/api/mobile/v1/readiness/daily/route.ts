import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { handleError } from '@/lib/errors/handler';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses } from '@/lib/api/apiResponse';
import {
    serializeDailyRecord, parseDateOnly, readinessEtag, READINESS_WRITE_CONTRACT_HEADER,
} from '@/lib/readiness/serialization';
import { nextReadinessTimestamp, withReadinessWrite } from '@/lib/readiness/write';
import { Prisma } from '@/generated/prisma/client';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';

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

        const { searchParams } = new URL(request.url);
        const dateStr = searchParams.get('date');
        if (!dateStr) return errorResponses.badRequest('Missing date');

        const date = parseDateOnly(dateStr);

        const record = await prisma.dailyReadinessRecord.findUnique({
            where: { userId_date: { userId: authUser.id, date } },
        });

        const headers = {
            ...rateLimitHeaders(rateLimitResult),
            [READINESS_WRITE_CONTRACT_HEADER]: '1',
            'Cache-Control': 'private, no-store',
            ...(record && { ETag: readinessEtag(record) }),
        };
        return NextResponse.json(record ? serializeDailyRecord(record) : null, { headers });
    } catch (error) {
        return handleError(error);
    }
}

export async function POST(request: NextRequest) {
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

        // Re-ingestion gate for withdrawn HEALTH_DATA consent (p3:
        // HEALTH_DATA_WITHDRAWN_INCOMPLETE_CASCADE): withdrawal deletes the
        // user's readiness records, so silently re-upserting them must be
        // refused.
        if (await healthDataConsentWithdrawn(authUser.id)) {
            return errorResponses.badRequest(HEALTH_DATA_WITHDRAWN_MESSAGE);
        }

        const body = await request.json();
        const { date: dateStr } = body;
        if (!dateStr) return errorResponses.badRequest('Missing date');

        const date = parseDateOnly(dateStr);

        const ifMatch = request.headers.get('If-Match');
        const ifNoneMatch = request.headers.get('If-None-Match');
        if ((ifMatch !== null && ifNoneMatch !== null) || (ifNoneMatch !== null && ifNoneMatch !== '*')) {
            return errorResponses.badRequest('Invalid readiness precondition');
        }

        const userId = authUser.id;
        const where = { userId_date: { userId, date } };
        const result = await withReadinessWrite(userId, date, async (tx) => {
            // Re-read under the per-user lock: a withdrawal that committed
            // after the pre-check above has deleted this day's row, so
            // upserting it back would silently undo the deletion.
            if (await healthDataConsentWithdrawn(userId, tx)) {
                return { withdrawn: true } as const;
            }

            const current = await tx.dailyReadinessRecord.findUnique({ where });
            if ((ifMatch !== null && (!current || ifMatch !== readinessEtag(current))) ||
                (ifNoneMatch === '*' && current)) {
                return { conflict: true, record: current } as const;
            }

            // Omission leaves existing JSON intact. Explicit null clears it.
            const nullableJson = (value: Prisma.InputJsonValue | null | undefined) =>
                value === null ? Prisma.DbNull : value;
            const data = {
                compositeScore: body.compositeScore ?? 0,
                state: body.state ?? 'unavailable',
                confidence: body.confidence ?? 'unavailable',
                componentScores: body.componentScores ?? [],
                reasons: body.reasons ?? [],
                rhrJson: nullableJson(body.rhrJson),
                sleepJson: nullableJson(body.sleepJson),
                loadJson: nullableJson(body.loadJson),
                subjectiveJson: nullableJson(body.subjectiveJson),
                hrvJson: nullableJson(body.hrvJson),
                overrideJson: nullableJson(body.overrideJson),
                computedAt: body.computedAt ? new Date(body.computedAt) : null,
                syncedAt: new Date(),
                updatedAt: nextReadinessTimestamp(current),
                maxHr: body.maxHr,
                restingHr: body.restingHr,
            };
            const record = await tx.dailyReadinessRecord.upsert({
                where,
                create: { userId, date, ...data },
                update: data,
            });
            return { conflict: false, record } as const;
        });

        if ('withdrawn' in result) {
            return errorResponses.badRequest(HEALTH_DATA_WITHDRAWN_MESSAGE);
        }

        const headers = {
            ...rateLimitHeaders(rateLimitResult),
            [READINESS_WRITE_CONTRACT_HEADER]: '1',
            'Cache-Control': 'private, no-store',
            ...(result.record && { ETag: readinessEtag(result.record) }),
        };
        if (result.conflict) {
            return NextResponse.json({
                code: 'READINESS_CONFLICT',
                current: result.record ? serializeDailyRecord(result.record) : null,
            }, { status: 409, headers });
        }
        return NextResponse.json(serializeDailyRecord(result.record), { headers });
    } catch (error) {
        return handleError(error);
    }
}
