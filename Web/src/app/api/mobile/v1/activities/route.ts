import { resolveTrainingVdot } from '@/lib/metrics/trainingVdot';
import { trainingProfileFields } from '@/lib/services/training-vdot';
import { createHash } from 'node:crypto';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
export const dynamic = 'force-dynamic';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { ActivityType } from '@/generated/prisma/browser';
import { errorResponses, handleApiError } from '@/lib/api/apiResponse';
import { enrichActivityMetrics, type MetricsInput } from '@/lib/strava/transform';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { lockActivityImportUser, findDuplicateActivity } from '@/lib/activities/dedupe';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { mobileActivitySelect, serializeMobileActivity } from '@/lib/mobile/activityList';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { logger } from '@/lib/logging/logger';

type ActivityWhereClause = {
    userId: string;
    type?: ActivityType;
    distance?: { gte: number };
    startDate?: { gte: Date };
};

export async function GET(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.activities);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(
                rateLimitResult.retryAfter
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return errorResponses.unauthorized();
        }

        const { searchParams } = new URL(request.url);
        const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '50'), 1), 1000);
        const offset = Math.max(parseInt(searchParams.get('offset') || '0'), 0);
        const type = searchParams.get('type');

        const where: ActivityWhereClause = { userId: user.id };

        if (type) {
            const validTypes: ActivityType[] = ['RUN', 'VIRTUAL_RIDE', 'RIDE', 'WALK', 'HIKE', 'SWIM', 'WORKOUT', 'OTHER'];
            const upperType = type.toUpperCase() as ActivityType;
            if (validTypes.includes(upperType)) {
                where.type = upperType;
            }
        }

        const [activities, total] = await Promise.all([
            prisma.activity.findMany({
                where,
                orderBy: { startDate: 'desc' },
                take: limit,
                skip: offset,
                select: mobileActivitySelect,
            }),
            prisma.activity.count({ where }),
        ]);

        const serialized = activities.map(serializeMobileActivity);

        return NextResponse.json({
            activities: serialized,
            total,
            limit,
            offset,
            hasMore: offset + activities.length < total
        }, { headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        return handleApiError(error, {
            path: '/api/mobile/v1/activities'
        });
    }
}

const streamsSchema = z.object({
    time: z.array(z.number()).optional(),
    latlng: z.array(z.tuple([z.number(), z.number()])).optional(),
    altitude: z.array(z.number()).optional(),
    heartrate: z.array(z.number()).optional(),
    cadence: z.array(z.number()).optional(),
    velocity_smooth: z.array(z.number()).optional(),
    watts: z.array(z.number()).optional(),
}).optional();

// Older clients sent both recordings and imports without provenance.
const mobileSources = ['RUNFLOW', 'HEALTH_CONNECT', 'INTERVALS_ICU'] as const;
const createActivitySchema = z.object({
    source: z.enum(mobileSources).default('HEALTH_CONNECT'),
    name: z.string().min(1).max(200),
    type: z.enum(['RUN', 'VIRTUAL_RIDE', 'RIDE', 'WALK', 'HIKE', 'SWIM', 'WORKOUT', 'OTHER']),
    // Bounded like the web activitySchema: an unbounded backdated date would
    // make the post-create DailyFitness rebuild iterate years of day-rows.
    startDate: z.string().datetime().refine((value) => {
        const t = new Date(value).getTime();
        if (Number.isNaN(t)) return false;
        const now = Date.now();
        return t > now - 20 * 365 * 24 * 60 * 60 * 1000 && t < now + 24 * 60 * 60 * 1000;
    }, { message: 'startDate must be within the last 20 years and not more than 1 day in the future' }),
    timezone: z.string().min(1).max(100).optional().nullable(),
    distance: z.number().min(0),
    movingTime: z.number().int().min(0),
    elapsedTime: z.number().int().min(0),
    averageSpeed: z.number().optional(),
    maxSpeed: z.number().optional(),
    averageHr: z.number().optional(),
    maxHr: z.number().int().optional(),
    averageCadence: z.number().optional(),
    hasHeartrate: z.boolean().optional().default(false),
    totalElevation: z.number().optional(),
    calories: z.number().optional(),
    averageWatts: z.number().optional(),
    npWatts: z.number().optional(),
    trainingType: z.enum([
        'EASY', 'LONG_RUN', 'TEMPO', 'INTERVALS', 'FARTLEK', 'REPETITIONS',
        'RECOVERY', 'RACE', 'REST', 'CROSS_TRAIN', 'RIDE', 'SWIM', 'STRENGTH',
        'OTHER', 'BRICK', 'OPEN_WATER_SWIM', 'LONG_RIDE', 'RIDE_INTERVALS',
        'SWIM_DRILL', 'TRANSITION_PRACTICE', 'DOUBLE_DAY',
    ]).optional(),
    notes: z.string().max(2000).optional().nullable(),
    description: z.string().max(2000).optional().nullable(),
    streams: streamsSchema,
    hrZone1Time: z.number().int().optional(),
    hrZone2Time: z.number().int().optional(),
    hrZone3Time: z.number().int().optional(),
    hrZone4Time: z.number().int().optional(),
    hrZone5Time: z.number().int().optional(),
    hrZone6Time: z.number().int().optional(),
    hrZone7Time: z.number().int().optional(),
});

const VALID_ACTIVITY_TYPES: ActivityType[] = ['RUN', 'VIRTUAL_RIDE', 'RIDE', 'WALK', 'HIKE', 'SWIM', 'WORKOUT', 'OTHER'];

const STRAVA_TYPE_MAP: Record<string, string> = {
    'RUN': 'Run',
    'RIDE': 'Ride',
    'VIRTUAL_RIDE': 'VirtualRide',
    'WALK': 'Walk',
    'HIKE': 'Hike',
    'SWIM': 'Swim',
    'WORKOUT': 'Workout',
    'OTHER': 'Workout',
};

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.activities);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(rateLimitResult.retryAfter);
        }

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return errorResponses.unauthorized();
        }

        if (await healthDataConsentWithdrawn(user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const body = await request.json();
        const parsed = createActivitySchema.safeParse(body);

        if (!parsed.success) {
            return errorResponses.validation('Invalid request body', parsed.error.flatten());
        }

        const data = parsed.data;
        const payloadHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
        const startDate = new Date(data.startDate);
        const activityType = data.type as ActivityType;

        if (!VALID_ACTIVITY_TYPES.includes(activityType)) {
            return errorResponses.validation('Invalid activity type');
        }

        const key = request.headers.get('Idempotency-Key');
        if (key !== null && !recordingKey.safeParse(key).success) {
            return errorResponses.badRequest('Invalid recording key');
        }

        const resolvedAverageSpeed = data.averageSpeed ?? (
            data.movingTime > 0 && data.distance > 0 ? data.distance / data.movingTime : null
        );

        const createData = {
            userId: user.id,
            stravaId: null,
            source: data.source,
            name: data.name.trim().substring(0, 200),
            type: activityType,
            startDate,
            timezone: data.timezone?.trim() || null,
            distance: data.distance,
            movingTime: data.movingTime,
            elapsedTime: data.elapsedTime,
            averageSpeed: resolvedAverageSpeed,
            maxSpeed: data.maxSpeed ?? null,
            averageHr: data.averageHr ?? null,
            maxHr: data.maxHr ?? null,
            averageCadence: data.averageCadence ?? null,
            hasHeartrate: data.hasHeartrate ?? false,
            totalElevation: data.totalElevation ?? null,
            calories: data.calories ?? null,
            averageWatts: data.averageWatts ?? null,
            npWatts: data.npWatts ?? data.averageWatts ?? null,
            trainingType: data.trainingType ?? null,
            description: data.notes !== undefined ? data.notes : (data.description ?? null),
            streams: data.streams ?? undefined,
            hrZone1Time: data.hrZone1Time ?? null,
            hrZone2Time: data.hrZone2Time ?? null,
            hrZone3Time: data.hrZone3Time ?? null,
            hrZone4Time: data.hrZone4Time ?? null,
            hrZone5Time: data.hrZone5Time ?? null,
            hrZone6Time: data.hrZone6Time ?? null,
            hrZone7Time: data.hrZone7Time ?? null,
        };

        const result = await prisma.$transaction(async tx => {
            await lockHealthDataUser(tx, user.id);
            await lockActivityImportUser(tx, user.id);
            if (await healthDataConsentWithdrawn(user.id, tx)) return { status: 403 } as const;
            if (key) {
                const receipt = await tx.mobileActivityReceipt.findUnique({
                    where: { userId_key: { userId: user.id, key } }, include: { activity: true },
                });
                if (receipt) {
                    if (receipt.activity?.userId !== user.id) return { status: 410 } as const;
                    // Legacy receipts predate hashes. Their original body cannot be reconstructed after edits.
                    if (receipt.payloadHash && receipt.payloadHash !== payloadHash) return { status: 422 } as const;
                    return { status: 200, activity: receipt.activity, previousStartDate: undefined } as const;
                }
            }
            // Distinct keyed recordings are separate even when a runner ends a
            // short interval and immediately starts another one.
            const match = await findDuplicateActivity(tx, createData, {
                excludeMobileCreates: !!key,
                excludeClaimedRecordings: !!key && data.source === 'RUNFLOW',
                requireUnique: true,
            });
            const duplicate = match && await tx.activity.findFirst({ where: { id: match.id, userId: user.id } });
            // A keyed phone recording is an original. Keep the remote link, but
            // let a subsequent Strava deletion detach it instead of deleting it.
            const promoted = key && data.source === 'RUNFLOW' && duplicate?.source === 'STRAVA' &&
                duplicate.stravaId !== null && duplicate.stravaId > 0n
                ? await tx.activity.update({
                    where: { id: duplicate.id, userId: user.id, source: 'STRAVA', stravaId: duplicate.stravaId },
                    data: {
                        ...createData, stravaId: duplicate.stravaId, externalId: null,
                        description: createData.description ?? duplicate.description,
                        trainingType: createData.trainingType ?? duplicate.trainingType,
                    },
                })
                : null;
            const activity = promoted ?? duplicate ?? await tx.activity.create({ data: createData });
            if (key) await tx.mobileActivityReceipt.create({
                data: { userId: user.id, key, payloadHash, activityId: activity.id, createdHere: !duplicate },
            });
            return { status: duplicate ? 200 : 201, activity, previousStartDate: promoted ? duplicate?.startDate : undefined } as const;
        });
        if (result.status === 403) return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        if (result.status === 422) return NextResponse.json({
            error: 'Recording key already used with different data', code: 'IDEMPOTENCY_KEY_REUSED',
        }, { status: 422 });
        if (result.status === 410) return NextResponse.json({ error: 'Recording deleted' }, { status: 410 });
        const activity = result.activity;
        if (result.status === 200 && !result.previousStartDate) return NextResponse.json({
            activity: { ...activity, stravaId: activity.stravaId?.toString() ?? null, startDate: activity.startDate.toISOString() },
            duplicate: true,
        });

        try {
            const dbUser = await prisma.user.findUnique({
                where: { id: user.id },
                select: {
                    hrMax: true,
                    hrRest: true,
                    sex: true,
                    weight: true,
                    birthDate: true,
                    hrZone1Max: true,
                    hrZone2Max: true,
                    hrZone3Max: true,
                    hrZone4Max: true,
                    hrZone5Max: true,
                    hrZone6Max: true,
                    ftpWatts: true,
                    ...trainingProfileFields(),
                },
            });

            if (dbUser) {
                const stravaType = STRAVA_TYPE_MAP[data.type] ?? 'Workout';
                const metricsInput: MetricsInput = {
                    activity: {
                        name: data.name,
                        moving_time: data.movingTime,
                        distance: data.distance,
                        average_speed: resolvedAverageSpeed ?? 0,
                        type: stravaType,
                        sport_type: stravaType,
                        has_heartrate: data.hasHeartrate ?? false,
                        average_heartrate: data.averageHr ?? null,
                        total_elevation_gain: data.totalElevation ?? 0,
                        calories: data.calories ?? null,
                        average_watts: data.averageWatts ?? undefined,
                        weighted_average_watts: data.npWatts ?? undefined,
                        device_watts: Boolean(data.averageWatts || data.npWatts || data.streams?.watts?.length),
                    } as MetricsInput['activity'],
                    user: {
                        hrMax: dbUser.hrMax,
                        hrRest: dbUser.hrRest,
                        sex: dbUser.sex,
                        weight: dbUser.weight,
                        birthDate: dbUser.birthDate,
                        hrZone1Max: dbUser.hrZone1Max,
                        hrZone2Max: dbUser.hrZone2Max,
                        hrZone3Max: dbUser.hrZone3Max,
                        hrZone4Max: dbUser.hrZone4Max,
                        hrZone5Max: dbUser.hrZone5Max,
                        hrZone6Max: dbUser.hrZone6Max,
                        ftpWatts: dbUser.ftpWatts ?? null,
                    },
                    currentHrMax: dbUser.hrMax,
                    streams: data.streams
                        ? {
                            time: data.streams.time ?? [],
                            heartrate: data.streams.heartrate,
                            velocity_smooth: data.streams.velocity_smooth,
                            altitude: data.streams.altitude,
                            cadence: data.streams.cadence,
                            watts: data.streams.watts,
                            latlng: data.streams.latlng,
                        }
                        : null,
                    trainingVdot: resolveTrainingVdot(dbUser.activities ?? [], dbUser, dbUser.goals?.[0]?.currentVdot).vdot,
                };

                const metrics = enrichActivityMetrics(metricsInput);

                await prisma.activity.update({
                    where: { id: activity.id, userId: user.id, source: activity.source },
                    data: {
                        trimp: metrics.trimp,
                        runningTss: metrics.runningTss,
                        estimatedVdot: metrics.estimatedVdot,
                        calories: metrics.calculatedCalories,
                        hrZone1Time: data.hrZone1Time ?? (metrics.zoneTimes.z1 || null),
                        hrZone2Time: data.hrZone2Time ?? (metrics.zoneTimes.z2 || null),
                        hrZone3Time: data.hrZone3Time ?? (metrics.zoneTimes.z3 || null),
                        hrZone4Time: data.hrZone4Time ?? (metrics.zoneTimes.z4 || null),
                        hrZone5Time: data.hrZone5Time ?? (metrics.zoneTimes.z5 || null),
                        hrZone6Time: data.hrZone6Time ?? (metrics.zoneTimes.z6 || null),
                        hrZone7Time: data.hrZone7Time ?? (metrics.zoneTimes.z7 || null),
                        npWatts: metrics.npWatts ?? data.npWatts ?? data.averageWatts ?? null,
                        intensityFactor: metrics.intensityFactor,
                        variabilityIndex: metrics.variabilityIndex,
                        bikeTss: metrics.bikeTss,
                        efficiencyFactor: metrics.efficiencyFactor,
                        aerobicDecoupling: metrics.aerobicDecoupling,
                        locationLabel: metrics.locationLabel,
                        powerZone1Time: metrics.powerZoneTimes?.[0] ?? null,
                        powerZone2Time: metrics.powerZoneTimes?.[1] ?? null,
                        powerZone3Time: metrics.powerZoneTimes?.[2] ?? null,
                        powerZone4Time: metrics.powerZoneTimes?.[3] ?? null,
                        powerZone5Time: metrics.powerZoneTimes?.[4] ?? null,
                        powerZone6Time: metrics.powerZoneTimes?.[5] ?? null,
                        powerZone7Time: metrics.powerZoneTimes?.[6] ?? null,
                    },
                });
            }
        } catch (enrichErr) {
            logger.warn('Mobile activity enrichment failed', {
                userId: user.id,
                activityId: activity.id,
                error: enrichErr instanceof Error ? enrichErr.message : String(enrichErr),
            });
        }

        const enriched = await prisma.activity.findUnique({
            where: { id: activity.id },
        });

        // Refresh the DailyFitness cache so CTL/ATL/TSB reflect the uploaded
        // activity (after enrichment so stored trimp/runningTss are preferred).
        try {
            const from = result.previousStartDate && result.previousStartDate < activity.startDate
                ? result.previousStartDate : activity.startDate;
            await updateFitnessCache(user.id, [{ startDate: from }]);
        } catch {
            // cache refresh is best-effort; the upload itself already succeeded
        }

        await invalidateUserDashboardCache(user.id);

        const serialized = enriched
            ? { ...enriched, stravaId: (enriched.stravaId?.toString() ?? null), startDate: enriched.startDate.toISOString() }
            : { ...activity, stravaId: (activity.stravaId?.toString() ?? null), startDate: activity.startDate.toISOString() };

        return NextResponse.json({ activity: serialized, ...(result.status === 200 && { duplicate: true }) }, { status: result.status });

    } catch (error) {
        return handleApiError(error, { path: '/api/mobile/v1/activities' });
    }
}


// An upload whose response was lost can be cancelled without replaying the
// deleted recording or guessing its server ID from a fuzzy duplicate.
const recordingKey = z.uuid();

export async function DELETE(request: NextRequest) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) return errorResponses.unauthorized();
        const key = recordingKey.safeParse(request.headers.get('Idempotency-Key'));
        if (!key.success) return errorResponses.badRequest('Invalid recording key');
        const quota = await checkRateLimitAsync(user.id, RATE_LIMITS.activities);
        if (!quota.allowed) return errorResponses.rateLimited(quota.retryAfter);
        const removed = await prisma.$transaction(async tx => {
            await lockHealthDataUser(tx, user.id);
            await lockActivityImportUser(tx, user.id);
            const where = { userId_key: { userId: user.id, key: key.data } };
            const receipt = await tx.mobileActivityReceipt.findUnique({ where, include: { activity: true } });
            if (!receipt) {
                await tx.mobileActivityReceipt.create({ data: { ...where.userId_key, createdHere: false } });
                return null;
            }
            await tx.mobileActivityReceipt.update({ where, data: { activityId: null } });
            const activity = receipt.activity;
            if (!receipt.createdHere || !activity || activity.userId !== user.id ||
                !mobileSources.some(source => source === activity.source) || activity.externalId !== null ||
                (activity.stravaId !== null && activity.stravaId > 0n)) return null;
            if (await tx.mobileActivityReceipt.findFirst({ where: { activityId: activity.id } })) return null;
            await tx.activity.delete({ where: { id: activity.id } });
            return activity.startDate;
        });
        if (removed) {
            await updateFitnessCache(user.id, [{ startDate: removed }]);
            await invalidateUserDashboardCache(user.id);
        }
        return new NextResponse(null, { status: 204 });
    } catch (error) {
        return handleApiError(error, { path: '/api/mobile/v1/activities' });
    }
}
