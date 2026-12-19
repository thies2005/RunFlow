import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';
import { evaluateIntervalCompliance } from '@/lib/metrics/compliance';
import { invalidateUserDashboardCache } from '@/lib/redis';

const VALID_FEELS = new Set(['GREAT', 'GOOD', 'OK', 'TIRED', 'DRAINED']);

type ActivityUpdateData = {
    name?: string;
    actualRpe?: number | null;
    feel?: string | null;
    gearId?: string | null;
};

export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.activities);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }
        const { id } = await params;
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const activity = await prisma.activity.findUnique({
            where: { id, userId: session.user.id },
            include: {
                laps: {
                    orderBy: { index: 'asc' },
                },
                splits: {
                    orderBy: { index: 'asc' },
                },
                gear: {
                    select: { id: true, name: true, type: true, brand: true, model: true, isRetired: true },
                },
                linkedWorkouts: {
                    select: { id: true, description: true, structuredSteps: true, targetDuration: true, targetDistance: true, plannedTss: true },
                    take: 1,
                },
            },
        });

        if (!activity) {
            return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
        }

        const primaryWorkout = activity.linkedWorkouts?.[0];
        const intervalCompliance = primaryWorkout?.structuredSteps && activity.laps?.length
            ? evaluateIntervalCompliance(primaryWorkout.structuredSteps, activity.laps)
            : null;

        const serialized = {
            ...activity,
            stravaId: activity.stravaId?.toString() ?? null,
            intervalCompliance,
            averageWatts: activity.averageWatts ?? null,
            weightedAverageWatts: activity.weightedAverageWatts ?? null,
            deviceWatts: activity.deviceWatts ?? false,
            maxWatts: activity.maxWatts ?? null,
            kilojoules: activity.kilojoules ?? null,
            npWatts: activity.npWatts ?? null,
            intensityFactor: activity.intensityFactor ?? null,
            variabilityIndex: activity.variabilityIndex ?? null,
            bikeTss: activity.bikeTss ?? null,
            efficiencyFactor: activity.efficiencyFactor ?? null,
            aerobicDecoupling: activity.aerobicDecoupling ?? null,
            powerZone1Time: activity.powerZone1Time ?? null,
            powerZone2Time: activity.powerZone2Time ?? null,
            powerZone3Time: activity.powerZone3Time ?? null,
            powerZone4Time: activity.powerZone4Time ?? null,
            powerZone5Time: activity.powerZone5Time ?? null,
            powerZone6Time: activity.powerZone6Time ?? null,
            powerZone7Time: activity.powerZone7Time ?? null,
        };

        return NextResponse.json(serialized);
    } catch (error) {
        return handleError(error);
    }
}

export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        // Rate limiting check (async for Redis support)
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);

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

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
        }
        const { name, actualRpe, feel, gearId } = body as Record<string, unknown>;

        // Basic validation
        if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0)) {
            return NextResponse.json({ error: 'Invalid name' }, { status: 400 });
        }
        if (actualRpe !== undefined && actualRpe !== null && (typeof actualRpe !== 'number' || !Number.isInteger(actualRpe) || actualRpe < 1 || actualRpe > 10)) {
            return NextResponse.json({ error: 'actualRpe must be an integer between 1 and 10' }, { status: 400 });
        }
        if (feel !== undefined && feel !== null && (typeof feel !== 'string' || !VALID_FEELS.has(feel.toUpperCase()))) {
            return NextResponse.json({ error: 'Invalid feel value' }, { status: 400 });
        }
        if (gearId !== undefined && gearId !== null && (typeof gearId !== 'string' || gearId.trim().length === 0)) {
            return NextResponse.json({ error: 'Invalid gearId' }, { status: 400 });
        }

        const activity = await prisma.activity.findUnique({
            where: { id, userId: session.user.id },
            select: { userId: true }
        });

        if (!activity) {
            return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
        }

        const dataToUpdate: ActivityUpdateData = {};
        if (name !== undefined) {
            // Sanitize: trim and limit length
            dataToUpdate.name = name.trim().substring(0, 200);
        }
        if (actualRpe !== undefined) {
            dataToUpdate.actualRpe = actualRpe;
        }
        if (feel !== undefined) {
            dataToUpdate.feel = feel ? feel.toUpperCase() : null;
        }
        if (gearId !== undefined) {
            if (gearId === null) {
                dataToUpdate.gearId = null;
            } else {
                const ownedGear = await prisma.gear.findFirst({
                    where: { id: (gearId as string).trim(), userId: session.user.id },
                    select: { id: true },
                });
                if (!ownedGear) {
                    return NextResponse.json({ error: 'Gear not found' }, { status: 404 });
                }
                dataToUpdate.gearId = ownedGear.id;
            }
        }

        if (Object.keys(dataToUpdate).length === 0) {
            return NextResponse.json({ error: 'No fields to update' }, { status: 400 });
        }

        const updatedActivity = await prisma.activity.update({
            where: { id, userId: session.user.id },
            data: dataToUpdate,
        });

        await invalidateUserDashboardCache(session.user.id).catch(() => {});

        return NextResponse.json({
            ...updatedActivity,
            ...('stravaId' in updatedActivity ? { stravaId: updatedActivity.stravaId?.toString() ?? null } : {}),
        });
    } catch (error) {
        return handleError(error);
    }
}
