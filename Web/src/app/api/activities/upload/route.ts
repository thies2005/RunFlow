import { ACCOUNT_CHANGED, activityAccountChanged } from '@/lib/activities/account';
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { parseActivityFile, MAX_ACTIVITY_FILE_BYTES, type ParsedLap } from '@/lib/activities/fileParser';
import { findDuplicateActivity, lockActivityImportUser, shouldEnrichExisting, type ActivitySource } from '@/lib/activities/dedupe';
import { autoPairActivitiesToWorkouts } from '@/lib/plans/autoPair';
import { calculateZoneTimes } from '@/lib/strava/transform';
import { calculateTrimp, type Sex } from '@/lib/metrics/trimp';
import { calculateRunningTss, getActivityContribution } from '@/lib/metrics/fitness';
import { calculateNormalizedPower, calculateIntensityFactor, calculateBikeTss, calculatePowerZoneTimes } from '@/lib/metrics/power';
import { calculateCalories, calculateAge } from '@/lib/metrics/calories';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { readFormDataWithLimit } from '@/lib/api/bodyLimit';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';

const MULTIPART_OVERHEAD_BYTES = 1024 * 1024; // 1 MB form framing allowance

function mapParsedLapsForCreate(activityId: string, laps: ParsedLap[]) {
    return laps.map((lap) => ({
        activityId,
        index: lap.index,
        startDate: lap.startDate,
        endDate: new Date(lap.startDate.getTime() + Math.max(1, lap.elapsedTime || lap.movingTime) * 1000),
        movingTime: lap.movingTime,
        distance: lap.distance,
        totalElevationGain: lap.totalElevationGain,
        averageHr: lap.averageHr,
        averageWatts: lap.averageWatts,
        averageSpeed: lap.averageSpeed,
    }));
}

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.activities);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const authUser = await getAuthenticatedUser(request);
        if (!authUser?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const userId = authUser.id;

        if (activityAccountChanged(request, userId)) {
            return NextResponse.json({ error: ACCOUNT_CHANGED }, { status: 409 });
        }

        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json(
                { error: 'Health data processing consent has been withdrawn.' },
                { status: 403 }
            );
        }

        const formData = await readFormDataWithLimit(request, MAX_ACTIVITY_FILE_BYTES + MULTIPART_OVERHEAD_BYTES);
        if (!formData) {
            return NextResponse.json({ error: 'File exceeds the 20 MB limit.' }, { status: 413 });
        }
        const file = formData.get('file');
        const customName = formData.get('name');

        if (!file || !(file instanceof File)) {
            return NextResponse.json({ error: 'Missing file in form data.' }, { status: 400 });
        }
        if (file.size > MAX_ACTIVITY_FILE_BYTES) {
            return NextResponse.json({ error: 'File exceeds the 20 MB limit.' }, { status: 413 });
        }

        const arrayBuf = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuf);
        const fileHash = createHash('sha256').update(bytes).digest('hex').slice(0, 24);

        let parsed;
        try {
            parsed = parseActivityFile(file.name, bytes);
        } catch (parseErr) {
            return NextResponse.json(
                { error: parseErr instanceof Error ? parseErr.message : 'Failed to parse activity file.' },
                { status: 400 }
            );
        }

        if (typeof customName === 'string' && customName.trim()) {
            parsed.name = customName.trim().slice(0, 140);
        }

        const startMs = parsed.startDate.getTime();
        const nowMs = Date.now();
        const minAllowedMs = nowMs - 20 * 365 * 24 * 60 * 60 * 1000;
        const maxAllowedMs = nowMs + 24 * 60 * 60 * 1000;
        if (!Number.isFinite(startMs) || startMs < minAllowedMs || startMs > maxAllowedMs) {
            return NextResponse.json(
                { error: 'Activity start date is out of supported range.' },
                { status: 400 }
            );
        }
        const MAX_DURATION_SECONDS = 7 * 24 * 3600;
        parsed.movingTime = Math.min(MAX_DURATION_SECONDS, Math.max(1, Math.round(parsed.movingTime)));
        parsed.elapsedTime = Math.min(MAX_DURATION_SECONDS, Math.max(parsed.movingTime, Math.round(parsed.elapsedTime)));

        const uploadSource: ActivitySource = `${parsed.format}_UPLOAD` as ActivitySource;

        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                hrMax: true,
                hrRest: true,
                sex: true,
                weight: true,
                birthDate: true,
                ftpWatts: true,
                thresholdPace: true,
                hrZone1Max: true,
                hrZone2Max: true,
                hrZone3Max: true,
                hrZone4Max: true,
                hrZone5Max: true,
                hrZone6Max: true,
            },
        });

        const hrMax = user?.hrMax ?? 185;
        const hrRest = user?.hrRest ?? 60;

        let trimp: number | null = null;
        if (parsed.averageHr && parsed.averageHr > 0) {
            trimp = calculateTrimp({
                durationMinutes: parsed.movingTime / 60,
                averageHr: parsed.averageHr,
                hrMax,
                hrRest,
                sex: (user?.sex || 'MALE') as Sex,
            }).trimp;
        }

        const zoneTimes = parsed.streams.heartrate
            ? calculateZoneTimes(parsed.streams.heartrate, parsed.streams.time, {
                z1: user?.hrZone1Max ?? 130,
                z2: user?.hrZone2Max ?? 148,
                z3: user?.hrZone3Max ?? 160,
                z4: user?.hrZone4Max ?? 170,
                z5: user?.hrZone5Max ?? 178,
                z6: user?.hrZone6Max ?? 187,
            })
            : { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 };

        let runningTss: number | null = null;
        if (getActivityContribution(parsed.type).contributesToRunningTss && parsed.distance > 0) {
            runningTss = calculateRunningTss(parsed.movingTime, parsed.distance, user?.thresholdPace ?? 300);
        }

        let npWatts: number | null = null;
        let intensityFactor: number | null = null;
        let bikeTss: number | null = null;
        let powerZoneTimes: number[] | null = null;
        const isBike = parsed.type === 'RIDE' || parsed.type === 'VIRTUAL_RIDE';
        if (isBike && (parsed.streams.watts || parsed.averageWatts)) {
            npWatts = calculateNormalizedPower(parsed.streams.watts ?? null, parsed.streams.time, undefined, parsed.averageWatts ?? undefined);
            const ftp = user?.ftpWatts ?? null;
            if (ftp && ftp > 0) {
                if (parsed.streams.watts) {
                    powerZoneTimes = calculatePowerZoneTimes(parsed.streams.watts, parsed.streams.time, ftp);
                }
                if (npWatts) {
                    intensityFactor = calculateIntensityFactor(npWatts, ftp);
                    if (intensityFactor) {
                        bikeTss = calculateBikeTss(parsed.movingTime, npWatts, intensityFactor, ftp);
                    }
                }
            }
        }

        const calories = parsed.calories ?? calculateCalories({
            durationMinutes: parsed.movingTime / 60,
            activityType: parsed.type,
            weightKg: user?.weight ?? undefined,
            averageHr: parsed.averageHr ?? undefined,
            age: user?.birthDate ? calculateAge(user.birthDate) : undefined,
            sex: (user?.sex || 'MALE') as 'MALE' | 'FEMALE',
            averageSpeedMps: parsed.averageSpeed,
        }).calories;

        const streamsJson = parsed.streams.time.length > 0
            ? (parsed.streams as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull;

        type TxOutcome =
            | { kind: 'consent_withdrawn' }
            | { kind: 'deduplicated'; existingId: string; existingSource: string }
            | { kind: 'enriched'; activity: { id: string; type: typeof parsed.type; startDate: Date; distance: number; movingTime: number; [key: string]: unknown } }
            | { kind: 'created'; activity: { id: string; type: typeof parsed.type; startDate: Date; distance: number; movingTime: number; [key: string]: unknown } };

        let outcome: TxOutcome;
        try {
            outcome = await prisma.$transaction(async (tx): Promise<TxOutcome> => {
                // Acquire health-data consent lock first, then activity import lock, and re-check consent atomically
                await lockHealthDataUser(tx, userId);
                await lockActivityImportUser(tx, userId);
                if (await healthDataConsentWithdrawn(userId, tx)) {
                    return { kind: 'consent_withdrawn' };
                }
                // Exact file-hash match first
                const exactMatch = await tx.activity.findUnique({
                    where: {
                        userId_source_externalId: {
                            userId,
                            source: uploadSource,
                            externalId: fileHash,
                        },
                    },
                    select: { id: true, source: true },
                });
                if (exactMatch) {
                    return { kind: 'deduplicated', existingId: exactMatch.id, existingSource: exactMatch.source };
                }

                // Cross-source deduplication
                const existingDup = await findDuplicateActivity(tx, {
                    userId,
                    type: parsed.type,
                    startDate: parsed.startDate,
                    movingTime: parsed.movingTime,
                    distance: parsed.distance,
                });

                if (existingDup) {
                    if (shouldEnrichExisting(existingDup.source, uploadSource) && existingDup.source !== uploadSource) {
                        const keepIntervalsKey = existingDup.source === 'INTERVALS_ICU';
                        const updated = await tx.activity.update({
                            where: { id: existingDup.id },
                            data: {
                                ...(keepIntervalsKey ? {} : { source: uploadSource, externalId: fileHash }),
                                distance: parsed.distance,
                                movingTime: parsed.movingTime,
                                elapsedTime: parsed.elapsedTime,
                                averageSpeed: parsed.averageSpeed,
                                maxSpeed: parsed.maxSpeed,
                                ...(parsed.averageHr != null ? { averageHr: parsed.averageHr, hasHeartrate: true } : {}),
                                ...(parsed.maxHr != null ? { maxHr: parsed.maxHr } : {}),
                                ...(parsed.averageCadence != null ? { averageCadence: parsed.averageCadence } : {}),
                                totalElevation: parsed.totalElevation,
                                calories,
                                ...(trimp != null ? { trimp } : {}),
                                ...(runningTss != null ? { runningTss } : {}),
                                ...(parsed.streams.heartrate
                                    ? {
                                        hrZone1Time: zoneTimes.z1,
                                        hrZone2Time: zoneTimes.z2,
                                        hrZone3Time: zoneTimes.z3,
                                        hrZone4Time: zoneTimes.z4,
                                        hrZone5Time: zoneTimes.z5,
                                        hrZone6Time: zoneTimes.z6,
                                        hrZone7Time: zoneTimes.z7,
                                    }
                                    : {}),
                                ...(parsed.averageWatts != null ? { averageWatts: parsed.averageWatts, deviceWatts: true } : {}),
                                ...(parsed.maxWatts != null ? { maxWatts: parsed.maxWatts } : {}),
                                ...(npWatts != null ? { npWatts } : {}),
                                ...(intensityFactor != null ? { intensityFactor } : {}),
                                ...(bikeTss != null ? { bikeTss } : {}),
                                ...(powerZoneTimes
                                    ? {
                                        powerZone1Time: powerZoneTimes[0] ?? null,
                                        powerZone2Time: powerZoneTimes[1] ?? null,
                                        powerZone3Time: powerZoneTimes[2] ?? null,
                                        powerZone4Time: powerZoneTimes[3] ?? null,
                                        powerZone5Time: powerZoneTimes[4] ?? null,
                                        powerZone6Time: powerZoneTimes[5] ?? null,
                                        powerZone7Time: powerZoneTimes[6] ?? null,
                                    }
                                    : {}),
                                ...(parsed.streams.time.length > 0 ? { streams: streamsJson } : {}),
                            },
                        });

                        if (parsed.laps.length > 0) {
                            await tx.lap.deleteMany({ where: { activityId: updated.id } });
                            await tx.lap.createMany({
                                data: mapParsedLapsForCreate(updated.id, parsed.laps),
                            });
                        }

                        return { kind: 'enriched', activity: updated as unknown as TxOutcome extends { activity: infer A } ? A : never };
                    }

                    return { kind: 'deduplicated', existingId: existingDup.id, existingSource: existingDup.source };
                }

                const created = await tx.activity.create({
                    data: {
                        userId,
                        stravaId: null,
                        source: uploadSource,
                        externalId: fileHash,
                        name: parsed.name,
                        type: parsed.type,
                        sportType: parsed.sportType,
                        startDate: parsed.startDate,
                        distance: parsed.distance,
                        movingTime: parsed.movingTime,
                        elapsedTime: parsed.elapsedTime,
                        averageSpeed: parsed.averageSpeed,
                        maxSpeed: parsed.maxSpeed,
                        averageHr: parsed.averageHr,
                        maxHr: parsed.maxHr,
                        averageCadence: parsed.averageCadence,
                        hasHeartrate: parsed.averageHr != null,
                        totalElevation: parsed.totalElevation,
                        calories,
                        trimp,
                        runningTss,
                        hrZone1Time: zoneTimes.z1,
                        hrZone2Time: zoneTimes.z2,
                        hrZone3Time: zoneTimes.z3,
                        hrZone4Time: zoneTimes.z4,
                        hrZone5Time: zoneTimes.z5,
                        hrZone6Time: zoneTimes.z6,
                        hrZone7Time: zoneTimes.z7,
                        averageWatts: parsed.averageWatts,
                        maxWatts: parsed.maxWatts,
                        deviceWatts: parsed.averageWatts != null,
                        npWatts,
                        intensityFactor,
                        bikeTss,
                        powerZone1Time: powerZoneTimes?.[0] ?? null,
                        powerZone2Time: powerZoneTimes?.[1] ?? null,
                        powerZone3Time: powerZoneTimes?.[2] ?? null,
                        powerZone4Time: powerZoneTimes?.[3] ?? null,
                        powerZone5Time: powerZoneTimes?.[4] ?? null,
                        powerZone6Time: powerZoneTimes?.[5] ?? null,
                        powerZone7Time: powerZoneTimes?.[6] ?? null,
                        streams: streamsJson,
                        trainingType: parsed.type === 'RIDE' || parsed.type === 'VIRTUAL_RIDE' ? 'RIDE' : 'EASY',
                    },
                });

                if (parsed.laps.length > 0) {
                    await tx.lap.createMany({
                        data: mapParsedLapsForCreate(created.id, parsed.laps),
                    });
                }

                return { kind: 'created', activity: created as unknown as TxOutcome extends { activity: infer A } ? A : never };
            });
        } catch (txErr) {
            if (txErr instanceof Prisma.PrismaClientKnownRequestError && txErr.code === 'P2002') {
                return NextResponse.json({
                    deduplicated: true,
                    message: 'This activity file has already been uploaded.',
                }, { status: 200 });
            }
            throw txErr;
        }

        if (outcome.kind === 'consent_withdrawn') {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        if (outcome.kind === 'deduplicated') {
            return NextResponse.json({
                deduplicated: true,
                existingActivityId: outcome.existingId,
                message: `Matched existing activity (${outcome.existingSource}) within 5 minutes.`,
            }, { status: 200 });
        }

        const savedActivity = outcome.activity;

        const pairResult = await autoPairActivitiesToWorkouts(userId, [{
            id: savedActivity.id,
            type: savedActivity.type,
            startDate: savedActivity.startDate,
            distance: savedActivity.distance,
            movingTime: savedActivity.movingTime,
        }]).catch(() => ({ pairedCount: 0, pairs: [] }));

        await Promise.all([
            updateFitnessCache(userId, [{ startDate: savedActivity.startDate }]).catch(() => {}),
            invalidateUserDashboardCache(userId).catch(() => {}),
        ]);

        // Strip large streams array from response payload
        const { streams: _omittedStreams, ...activitySummary } = savedActivity;
        void _omittedStreams;

        return NextResponse.json({
            deduplicated: outcome.kind === 'enriched',
            enriched: outcome.kind === 'enriched',
            activity: {
                ...activitySummary,
                stravaId: savedActivity.stravaId != null ? String(savedActivity.stravaId) : null,
            },
            lapCount: parsed.laps.length,
            pairedWorkouts: pairResult.pairedCount,
        }, { status: outcome.kind === 'enriched' ? 200 : 201 });
    } catch (error) {
        return handleError(error);
    }
}
