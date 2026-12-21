import { activityLoad } from '@/lib/metrics/activityLoad';
import { ACCOUNT_CHANGED, activityAccountChanged } from '@/lib/activities/account';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { ActivityType } from '@/generated/prisma/browser';
import { cachedResponse } from '@/lib/api/apiResponse';
import { validateBody } from '@/lib/validation/validator';
import { activitySchema } from '@/lib/validation/schemas';
import { handleError } from '@/lib/errors/handler';
import { logger } from '@/lib/logging/logger';
import { recordMetric } from '@/lib/monitoring/metrics';
import { findDuplicateActivity, lockActivityImportUser } from '@/lib/activities/dedupe';
import { calculateAge, calculateCalories } from '@/lib/metrics/calories';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE, HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

// Type for Prisma where clause with optional filters
type ActivityWhereClause = {
    userId: string;
    type?: ActivityType | { in: ActivityType[] };
    distance?: { gte: number };
    startDate?: { gte?: Date; lte?: Date };
    stravaId?: { gt?: bigint; lt?: bigint };
    source?: string | { in: string[] };
    OR?: Array<Record<string, unknown>>;
};

export async function GET(request: NextRequest) {
    const startTime = Date.now();
    let isError = false;

    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.activities);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const session = await auth();

        if (!session?.user?.id) {
            logger.error('Activities GET: No session or user ID', { path: request.nextUrl.pathname });
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (activityAccountChanged(request, session.user.id)) {
            return NextResponse.json({ error: 'Account changed. Reload to continue.' }, { status: 409 });
        }

        const { searchParams } = new URL(request.url);
        const rawLimit = parseInt(searchParams.get('limit') || '20', 10);
        const rawOffset = parseInt(searchParams.get('offset') || '0', 10);
        const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 20, 1), 1000);
        const offset = Math.max(Number.isFinite(rawOffset) ? rawOffset : 0, 0);
        const type = searchParams.get('type');
        const raceEligible = searchParams.get('raceEligible') === 'true';
        const source = searchParams.get('source');
        const startDateParam = searchParams.get('startDate');
        const endDateParam = searchParams.get('endDate');

        const where: ActivityWhereClause = { userId: session.user.id };
        if (source === 'strava') {
            where.source = 'STRAVA';
            where.stravaId = { gt: BigInt(0) };
        }
        if (source === 'runflow') where.OR = [{ source: { not: 'STRAVA' } }, { stravaId: { lt: BigInt(0) } }, { stravaId: null }];
        if (source === 'file_upload') where.source = { in: ['FILE_UPLOAD', 'FIT_UPLOAD', 'GPX_UPLOAD', 'TCX_UPLOAD'] };
        if (source === 'intervals_icu') where.source = 'INTERVALS_ICU';
        if (source === 'manual') where.source = 'MANUAL';
        if (type) {
            // Validate type against allowed values to prevent Prisma errors
            const validTypes: ActivityType[] = ['RUN', 'VIRTUAL_RIDE', 'RIDE', 'WALK', 'HIKE', 'SWIM', 'WORKOUT', 'OTHER'];
            const upperType = type.toUpperCase() as ActivityType;
            if (validTypes.includes(upperType)) {
                where.type = upperType === 'RIDE' && searchParams.get('includeVirtual') === 'true'
                    ? { in: ['RIDE', 'VIRTUAL_RIDE'] } : upperType;
            }
        }

        if (startDateParam || endDateParam) {
            const dateFilter: { gte?: Date; lte?: Date } = {};
            if (startDateParam) {
                const parsedStart = new Date(startDateParam);
                if (!Number.isNaN(parsedStart.getTime())) {
                    dateFilter.gte = parsedStart;
                }
            }
            if (endDateParam) {
                const parsedEnd = new Date(endDateParam);
                if (!Number.isNaN(parsedEnd.getTime())) {
                    dateFilter.lte = parsedEnd;
                }
            }
            if (dateFilter.gte || dateFilter.lte) {
                where.startDate = dateFilter;
            }
        }

        // Race-eligible filter: runs >= 4.5km from last 6 months
        if (raceEligible) {
            const sixMonthsAgo = new Date();
            sixMonthsAgo.setDate(sixMonthsAgo.getDate() - 180);
            where.type = 'RUN';
            where.distance = { gte: 4500 };
            where.startDate = { gte: sixMonthsAgo };
        }

        const [activities, total, settings] = await Promise.all([
            prisma.activity.findMany({
                where,
                orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
                take: limit,
                skip: offset,
                select: {
                    id: true,
                    stravaId: true,
                    source: true,
                    type: true,
                    sportType: true,
                    name: true,
                    description: true,
                    startDate: true,
                    distance: true,
                    movingTime: true,
                    averageSpeed: true,
                    maxSpeed: true,
                    gradeAdjustedSpeed: true,
                    averageHr: true,
                    maxHr: true,
                    averageCadence: true,
                    hasHeartrate: true,
                    totalElevation: true,
                    elevHigh: true,
                    elevLow: true,
                    calories: true,
                    trimp: true,
                    runningTss: true,
                    bikeTss: true,
                    averageWatts: true,
                    weightedAverageWatts: true,
                    npWatts: true,
                    estimatedVdot: true,
                    trainingType: true,
                    hrZone1Time: true,
                    hrZone2Time: true,
                    hrZone3Time: true,
                    hrZone4Time: true,
                    hrZone5Time: true,
                    hrZone6Time: true,
                    hrZone7Time: true,
                    powerZone1Time: true,
                    powerZone2Time: true,
                    powerZone3Time: true,
                    powerZone4Time: true,
                    powerZone5Time: true,
                    powerZone6Time: true,
                    powerZone7Time: true,
                    gearId: true,
                    actualRpe: true,
                    feel: true,
                    _count: {
                        select: {
                            laps: true,
                            splits: true,
                        },
                    },
                },
            }),
            prisma.activity.count({ where }),
            prisma.user.findUnique({
                where: { id: session.user.id },
                select: { thresholdPace: true, ftpWatts: true },
            }),
        ]);

        const activityIds = activities.map(a => a.id);
        const linkedWorkouts = await prisma.workout.findMany({
            where: {
                linkedActivityId: { in: activityIds }
            },
            select: { linkedActivityId: true }
        });
        const linkedActivityIds = new Set(linkedWorkouts.map(w => w.linkedActivityId));

        // Convert BigInt to string and add isLinked flag
        const serialized = activities.map(a => ({
            ...a,
            load: activityLoad(a, settings),
            stravaId: a.stravaId?.toString() ?? null,
            isLinked: linkedActivityIds.has(a.id)
        }));

        return cachedResponse({
            activities: serialized,
            total,
            limit,
            offset,
        }, { maxAge: 120, staleWhileRevalidate: 60 });
    } catch (error) {
        isError = true;
        return handleError(error);
    } finally {
        const duration = Date.now() - startTime;
        recordMetric('api.activities.get.response_time', duration);
        recordMetric('api.activities.get.error', isError ? 1 : 0);
    }
}

export async function POST(request: NextRequest) {
    const startTime = Date.now();
    let isError = false;

    try {
        // Rate limiting check (async for Redis support)
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.activities);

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

        if (activityAccountChanged(request, session.user.id)) {
            return NextResponse.json({ error: ACCOUNT_CHANGED }, { status: 409 });
        }

        if (await healthDataConsentWithdrawn(session.user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const validation = await validateBody(activitySchema, request);
        if (!validation.success) {
            return validation.error;
        }

        const { name, date, type, distance, duration, hr, hrZones } = validation.data;

        const parsedDate = new Date(date);
        const parsedDistance = distance;
        const parsedDuration = duration;
        const parsedHr = hr;
        const activityType = type || 'RUN';

        // Calories: manual entries carry none at input — compute them the same
        // way the Strava import and mobile upload paths do (Keytel HR formula
        // when an average HR was given, MET estimate otherwise), so manually
        // logged workouts don't show up as the only calorie-less activities.
        let calories: number | null = null;
        try {
            const dbUser = await prisma.user.findUnique({
                where: { id: session.user.id },
                select: { sex: true, weight: true, birthDate: true },
            });
            if (dbUser && parsedDuration > 0) {
                const averageSpeedMps = parsedDistance * 1000 / (parsedDuration * 60);
                calories = calculateCalories({
                    durationMinutes: parsedDuration,
                    activityType: activityType as ActivityType,
                    weightKg: dbUser.weight ?? undefined,
                    averageHr: parsedHr ?? undefined,
                    age: calculateAge(dbUser.birthDate),
                    sex: (dbUser.sex as 'MALE' | 'FEMALE' | 'OTHER') ?? 'MALE',
                    averageSpeedMps,
                }).calories || null;
            }
        } catch {
            // calorie computation is best-effort; the activity still saves
        }

        const { activity, duplicate } = await prisma.$transaction(async (tx) => {
            await lockHealthDataUser(tx, session.user.id);
            await lockActivityImportUser(tx, session.user.id);
            if (await healthDataConsentWithdrawn(session.user.id, tx)) {
                throw new HealthDataWithdrawnError();
            }
            // Serialize the lookup with other imports. Two nearby efforts can differ substantially.
            const match = await findDuplicateActivity(tx, {
                userId: session.user.id,
                type: activityType,
                startDate: parsedDate,
                distance: parsedDistance * 1000,
                movingTime: parsedDuration * 60,
            });
            if (match) {
                const existing = await tx.activity.findFirst({ where: { id: match.id, userId: session.user.id } });
                if (existing) return { activity: existing, duplicate: true };
            }
            const created = await tx.activity.create({
                data: {
                    userId: session.user.id,
                    stravaId: null,
                    source: 'MANUAL',
                    sportType: activityType === 'RUN' ? validation.data.sportType : undefined,
                    name: name.trim().substring(0, 200), // Sanitize
                    type: activityType as ActivityType,
                    startDate: parsedDate,
                    distance: parsedDistance * 1000, // km -> meters
                    movingTime: parsedDuration * 60,   // min -> seconds
                    elapsedTime: parsedDuration * 60,
                    averageHr: parsedHr ?? null,
                    hasHeartrate: parsedHr != null,
                    calories,

                    // HR Zones
                    hrZone1Time: hrZones?.z1,
                    hrZone2Time: hrZones?.z2,
                    hrZone3Time: hrZones?.z3,
                    hrZone4Time: hrZones?.z4,
                    hrZone5Time: hrZones?.z5,
                    hrZone6Time: hrZones?.z6,
                    hrZone7Time: hrZones?.z7,

                    // Defaults for manual entry
                    totalElevation: 0,
                },
            });
            return { activity: created, duplicate: false };
        });

        if (duplicate) {
            return NextResponse.json({
                ...activity,
                stravaId: activity.stravaId?.toString() ?? null,
                duplicate: true,
                message: 'Activity already exists',
            });
        }

        // Refresh the DailyFitness cache so CTL/ATL/TSB reflect this activity
        await updateFitnessCache(session.user.id, [{ startDate: activity.startDate }]);
        await invalidateUserDashboardCache(session.user.id).catch(() => {});

        // Convert BigInt for response
        return NextResponse.json({
            ...activity,
            stravaId: activity.stravaId?.toString() ?? null,
        });

    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        isError = true;
        return handleError(error);
    } finally {
        const duration = Date.now() - startTime;
        recordMetric('api.activities.post.response_time', duration);
        recordMetric('api.activities.post.error', isError ? 1 : 0);
    }
}


// Delete only explicitly selected, owned activities and unlink their planned workouts.
export async function DELETE(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.activities);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }
        const session = await auth();
        if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const body = await request.json().catch(() => null);
        if (!Array.isArray(body?.ids) || body.ids.length === 0 || body.ids.length > 1000 ||
            body.ids.some((id: unknown) => typeof id !== 'string' || !id || id.length > 200)) {
            return NextResponse.json({ error: 'Select between 1 and 1000 activities.' }, { status: 400 });
        }
        const ids: string[] = [...new Set<string>(body.ids)];
        const userId = session.user.id;
        const deleted = await prisma.$transaction(async (tx) => {
            const owned = await tx.activity.findMany({
                where: { userId, id: { in: ids } }, select: { id: true, startDate: true, stravaId: true },
            });
            // Fail as a unit if any ID is missing or belongs to another user.
            if (owned.length !== ids.length) return null;
            await tx.workout.updateMany({
                where: { linkedActivityId: { in: ids }, goal: { userId } },
                data: { linkedActivityId: null },
            });
            const stravaIdsToTombstone = owned
                .map(a => a.stravaId)
                .filter((stravaId): stravaId is bigint => stravaId !== null && stravaId > 0n);
            if (stravaIdsToTombstone.length > 0) {
                await tx.deletedStravaActivity.createMany({
                    data: stravaIdsToTombstone.map(stravaId => ({ userId, stravaId })),
                    skipDuplicates: true,
                });
            }
            const result = await tx.activity.deleteMany({ where: { userId, id: { in: ids } } });
            if (result.count !== ids.length) throw new Error('ACTIVITY_DELETE_CONFLICT');
            return owned;
        });
        if (!deleted) return NextResponse.json({ error: 'One or more activities were not found.' }, { status: 404 });
        await updateFitnessCache(userId, deleted);
        await invalidateUserDashboardCache(userId).catch(() => {});
        return NextResponse.json({ success: true, deleted: deleted.length });
    } catch (error) {
        if (error instanceof Error && error.message === 'ACTIVITY_DELETE_CONFLICT') {
            return NextResponse.json({ error: 'Activities changed. Refresh and try again.' }, { status: 409 });
        }
        return handleError(error);
    }
}
