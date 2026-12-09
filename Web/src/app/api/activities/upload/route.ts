import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { parseActivityFile, MAX_ACTIVITY_FILE_BYTES } from '@/lib/activities/fileParser';
import { findDuplicateActivity } from '@/lib/activities/dedupe';
import { autoPairActivitiesToWorkouts } from '@/lib/plans/autoPair';
import { calculateZoneTimes } from '@/lib/strava/transform';
import { calculateTrimp, type Sex } from '@/lib/metrics/trimp';
import { calculateRunningTss, getActivityContribution } from '@/lib/metrics/fitness';
import { calculateNormalizedPower, calculateIntensityFactor, calculateBikeTss, calculatePowerZoneTimes } from '@/lib/metrics/power';
import { calculateCalories, calculateAge } from '@/lib/metrics/calories';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';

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

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const userId = session.user.id;

        const formData = await request.formData();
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

        // Cross-source deduplication
        const existingDup = await findDuplicateActivity(prisma, {
            userId,
            type: parsed.type,
            startDate: parsed.startDate,
            movingTime: parsed.movingTime,
            distance: parsed.distance,
        });

        if (existingDup) {
            return NextResponse.json({
                deduplicated: true,
                existingActivityId: existingDup.id,
                message: `Matched existing activity (${existingDup.source}) within 5 minutes.`,
            }, { status: 200 });
        }

        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                hrMax: true,
                hrRest: true,
                sex: true,
                weight: true,
                birthDate: true,
                ftpWatts: true,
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
            runningTss = calculateRunningTss(parsed.movingTime, parsed.distance, 300);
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

        const created = await prisma.activity.create({
            data: {
                userId,
                stravaId: null,
                source: 'FILE_UPLOAD',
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
                streams: parsed.streams.time.length > 0
                    ? (parsed.streams as unknown as Prisma.InputJsonValue)
                    : Prisma.JsonNull,
                trainingType: parsed.type === 'RIDE' || parsed.type === 'VIRTUAL_RIDE' ? 'RIDE' : 'EASY',
            },
        });

        if (parsed.laps.length > 0) {
            await prisma.lap.createMany({
                data: parsed.laps.map((lap) => ({
                    activityId: created.id,
                    index: lap.index,
                    startDate: lap.startDate,
                    endDate: new Date(lap.startDate.getTime() + Math.max(1, lap.elapsedTime || lap.movingTime) * 1000),
                    movingTime: lap.movingTime,
                    distance: lap.distance,
                    totalElevationGain: lap.totalElevationGain,
                    averageHr: lap.averageHr,
                    averageWatts: lap.averageWatts,
                    averageSpeed: lap.averageSpeed,
                })),
            });
        }

        const pairResult = await autoPairActivitiesToWorkouts(userId, [{
            id: created.id,
            type: created.type,
            startDate: created.startDate,
            distance: created.distance,
            movingTime: created.movingTime,
        }]).catch(() => ({ pairedCount: 0, pairs: [] }));

        return NextResponse.json({
            deduplicated: false,
            activity: {
                ...created,
                stravaId: null,
            },
            lapCount: parsed.laps.length,
            pairedWorkouts: pairResult.pairedCount,
        }, { status: 201 });
    } catch (error) {
        return handleError(error);
    }
}
