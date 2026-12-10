import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { saveIntervalsConnection } from '@/lib/integrations/intervals';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';

export async function GET(request: NextRequest) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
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

        const conn = await prisma.syncConnection.findUnique({
            where: { userId_provider: { userId: session.user.id, provider: 'INTERVALS_ICU' } },
            select: {
                id: true,
                provider: true,
                externalAthleteId: true,
                autoPullActivities: true,
                autoPushWorkouts: true,
                lastSyncAt: true,
                lastSyncStatus: true,
            },
        });

        return NextResponse.json({
            connected: Boolean(conn && conn.autoPullActivities),
            connection: conn
                ? {
                    ...conn,
                    syncEnabled: conn.autoPullActivities,
                    lastError: conn.lastSyncStatus?.startsWith('ERROR:') ? conn.lastSyncStatus : null,
                }
                : null,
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

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
        }

        const record = body as Record<string, unknown>;
        const athleteId = typeof record.athleteId === 'string' ? record.athleteId.trim() : '';
        const apiKey = typeof record.apiKey === 'string' ? record.apiKey.trim() : '';

        if (!athleteId || !apiKey) {
            return NextResponse.json({ error: 'athleteId and apiKey are required.' }, { status: 400 });
        }

        const connection = await saveIntervalsConnection(session.user.id, athleteId, apiKey);
        return NextResponse.json({ connected: true, connection }, { status: 201 });
    } catch (error) {
        if (error instanceof Error && (error.message.includes('Invalid Intervals.icu') || error.message.includes('authentication failed'))) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        return handleError(error);
    }
}

export async function DELETE(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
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

        await prisma.syncConnection.deleteMany({
            where: { userId: session.user.id, provider: 'INTERVALS_ICU' },
        });

        return NextResponse.json({ disconnected: true });
    } catch (error) {
        return handleError(error);
    }
}
