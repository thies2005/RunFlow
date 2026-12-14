import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { WorkoutType } from '@/lib/types';
import { logger } from '@/lib/logging/logger';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { invalidateUserDashboardCache } from '@/lib/redis';

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
    if (!rateLimitResult.allowed) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
    }

    const { id } = await params;
    const session = await auth();
    if (!session?.user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
        }
        const { trainingType } = body as { trainingType?: WorkoutType };

        const validTypes: WorkoutType[] = [
            'EASY', 'LONG_RUN', 'TEMPO', 'INTERVALS',
            'FARTLEK',
            'REPETITIONS', 'RECOVERY', 'RACE',
            'REST', 'CROSS_TRAIN', 'RIDE', 'SWIM',
            'STRENGTH', 'OTHER', 'BRICK',
            'OPEN_WATER_SWIM', 'LONG_RIDE', 'RIDE_INTERVALS',
            'SWIM_DRILL', 'TRANSITION_PRACTICE', 'DOUBLE_DAY'
        ];

        if (!trainingType || !validTypes.includes(trainingType)) {
            return NextResponse.json({ error: 'Invalid training type' }, { status: 400 });
        }

        const activity = await prisma.activity.findFirst({
            where: { id, userId: session.user.id },
            select: { id: true }
        });

        if (!activity) {
            return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
        }

        const updatedActivity = await prisma.activity.update({
            where: { id, userId: session.user.id },
            data: { trainingType },
        });
        await invalidateUserDashboardCache(session.user.id).catch(() => {});

        return NextResponse.json({ ...updatedActivity, stravaId: updatedActivity.stravaId?.toString() ?? null });
    } catch (error) {
        logger.error('Error updating activity type', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
