import { activityAccountChanged } from '@/lib/activities/account';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';
import { isValidIsoDate } from '@/lib/readiness/serialization';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

const VALID_STATUSES = new Set(['SICK', 'INJURED', 'TRAVEL', 'REST']);
const ALLOWED_SPORTS = new Set(['RUN', 'BIKE', 'SWIM', 'STRENGTH', 'OTHER']);

export async function GET(request: NextRequest) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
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

        if (activityAccountChanged(request, user.id)) {
            return NextResponse.json({ error: 'Account changed. Reload to continue.' }, { status: 409 });
        }

        const { searchParams } = new URL(request.url);
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        const where: {
            userId: string;
            endDate?: { gte: Date };
            startDate?: { lte: Date };
        } = { userId: user.id };

        if (from && isValidIsoDate(from)) {
            where.endDate = { gte: new Date(`${from}T00:00:00.000Z`) };
        }
        if (to && isValidIsoDate(to)) {
            where.startDate = { lte: new Date(`${to}T23:59:59.999Z`) };
        }

        const tags = await prisma.calendarStatusTag.findMany({
            where,
            orderBy: { startDate: 'asc' },
        });

        return NextResponse.json({
            tags: tags.map((t) => ({
                ...t,
                type: t.status,
                startDate: t.startDate.toISOString().slice(0, 10),
                endDate: t.endDate.toISOString().slice(0, 10),
            })),
        });
    } catch (error) {
        return handleError(error);
    }
}

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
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

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
        }
        const rawStatus = typeof body.status === 'string' ? body.status : typeof body.type === 'string' ? body.type : '';
        const status = rawStatus.toUpperCase();
        const startDateStr = typeof body.startDate === 'string' ? body.startDate.trim() : '';
        const endDateStr = typeof body.endDate === 'string' ? body.endDate.trim() : startDateStr;
        const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : null;
        const affectedSports: string[] = Array.isArray(body.affectedSports)
            ? Array.from(new Set(
                (body.affectedSports as unknown[])
                    .filter((s): s is string => typeof s === 'string')
                    .map((s: string) => s.trim().toUpperCase())
                    .filter((s: string) => ALLOWED_SPORTS.has(s))
            )).slice(0, 10)
            : [];
        const defaultReduction = status === 'TRAVEL' ? 30 : 100;
        const volumeReductionPct = typeof body.volumeReductionPct === 'number' && Number.isFinite(body.volumeReductionPct)
            ? Math.min(100, Math.max(0, Math.round(body.volumeReductionPct)))
            : defaultReduction;

        if (!VALID_STATUSES.has(status)) {
            return NextResponse.json(
                { error: 'Invalid status. Must be SICK, INJURED, TRAVEL, or REST.' },
                { status: 400 }
            );
        }
        if (!isValidIsoDate(startDateStr) || !isValidIsoDate(endDateStr)) {
            return NextResponse.json(
                { error: 'startDate and endDate must be YYYY-MM-DD.' },
                { status: 400 }
            );
        }
        if (endDateStr < startDateStr) {
            return NextResponse.json(
                { error: 'endDate must be on or after startDate.' },
                { status: 400 }
            );
        }

        const isHealthTag = status === 'SICK' || status === 'INJURED';
        if (isHealthTag && await healthDataConsentWithdrawn(user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const tag = await prisma.$transaction(async (tx) => {
            if (isHealthTag) {
                await lockHealthDataUser(tx, user.id);
                if (await healthDataConsentWithdrawn(user.id, tx)) {
                    return null;
                }
            }
            return tx.calendarStatusTag.create({
                data: {
                    userId: user.id,
                    status,
                    startDate: new Date(`${startDateStr}T00:00:00.000Z`),
                    endDate: new Date(`${endDateStr}T23:59:59.999Z`),
                    affectedSports,
                    volumeReductionPct,
                    notes,
                },
            });
        });

        if (!tag) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        return NextResponse.json({
            tag: {
                ...tag,
                type: tag.status,
                startDate: startDateStr,
                endDate: endDateStr,
            },
        }, { status: 201 });
    } catch (error) {
        return handleError(error);
    }
}
