/**
 * Strava Persistence Module
 * 
 * Handles all database operations for Strava sync:
 * - Activity creation and updates
 * - Batch operations
 * - User profile updates
 * - Sync state management
 */

import { prisma } from '@/lib/db';
import { getRedisClient } from '@/lib/redis';
import { safeBigInt } from '@/lib/utils/bigint';
import type { ActivityData } from './transform';
import { logger } from '@/lib/logging/logger';
import { ActivityType } from '@/generated/prisma/browser';
import { Prisma, type StravaWebhookJob } from '@/generated/prisma/client';
import { findDuplicateActivity, lockActivityImportUser, shouldEnrichExisting } from '@/lib/activities/dedupe';

export function validateActivityType(type: string): ActivityType {
    const valid: ActivityType[] = ['RUN', 'RIDE', 'VIRTUAL_RIDE', 'WALK', 'HIKE', 'SWIM', 'WORKOUT', 'OTHER'];
    if (valid.includes(type as ActivityType)) return type as ActivityType;
    return 'OTHER';
}

export async function resolveStravaGear(
    userId: string,
    activity: {
        gear_id?: string | null;
        gear?: { id: string; name?: string | null; distance?: number | null } | null;
        type?: string;
    }
): Promise<string | null> {
    const stravaGearId = activity.gear_id || activity.gear?.id || null;
    if (!stravaGearId) return null;
    try {
        const isBike =
            stravaGearId.startsWith('b') ||
            activity.type === 'Ride' ||
            activity.type === 'VirtualRide' ||
            activity.type === 'GravelRide' ||
            activity.type === 'MountainBikeRide' ||
            activity.type === 'EBikeRide' ||
            activity.type === 'EMountainBikeRide' ||
            activity.type === 'Handcycle' ||
            activity.type === 'Velomobile';
        const gearName = (activity.gear?.name && activity.gear.name.trim()) || stravaGearId;
        let gear: { id: string; name: string } | null = null;
        try {
            gear = await prisma.gear.upsert({
                where: { userId_externalId: { userId, externalId: stravaGearId } },
                create: {
                    userId,
                    externalId: stravaGearId,
                    name: gearName,
                    type: isBike ? 'BIKE' : 'SHOE',
                    maxDistanceMeters: isBike ? 20_000_000 : 700_000,
                    isPrimary: false,
                },
                update: {},
                select: { id: true, name: true },
            });
        } catch (upsertErr) {
            if (upsertErr instanceof Prisma.PrismaClientKnownRequestError && upsertErr.code === 'P2002') {
                gear = await prisma.gear.findUnique({
                    where: { userId_externalId: { userId, externalId: stravaGearId } },
                    select: { id: true, name: true },
                });
            } else {
                throw upsertErr;
            }
        }
        if (!gear) return null;
        if (activity.gear?.name && gear.name === stravaGearId && gearName !== stravaGearId) {
            await prisma.gear.update({ where: { id: gear.id }, data: { name: gearName } }).catch(() => {});
        }
        return gear.id;
    } catch (err) {
        logger.warn('Failed to resolve Strava gear', {
            userId,
            stravaGearId,
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}

export async function persistActivityLaps(
    activityDbId: string,
    laps: Array<{
        lap_index?: number;
        start_date?: string;
        elapsed_time?: number;
        moving_time?: number;
        distance?: number;
        average_speed?: number;
        average_heartrate?: number;
        average_watts?: number;
        total_elevation_gain?: number;
    }> | undefined | null,
    fallbackStartDate: Date
): Promise<void> {
    // Guard: never wipe previously persisted laps on summary re-syncs that omit laps.
    if (!Array.isArray(laps) || laps.length === 0) return;
    try {
        await prisma.$transaction([
            prisma.lap.deleteMany({ where: { activityId: activityDbId } }),
            prisma.lap.createMany({
                data: laps.map((lap, idx) => {
                    const rawStart = lap.start_date ? new Date(lap.start_date) : null;
                    const startDate = rawStart && Number.isFinite(rawStart.getTime()) ? rawStart : fallbackStartDate;
                    const durSec = Math.max(0, Math.round(lap.elapsed_time ?? lap.moving_time ?? 0));
                    return {
                    activityId: activityDbId,
                    index: lap.lap_index ?? idx + 1,
                    startDate,
                    endDate: new Date(startDate.getTime() + durSec * 1000),
                    movingTime: Math.max(0, Math.round(lap.moving_time ?? lap.elapsed_time ?? 0)),
                    distance: typeof lap.distance === 'number' && Number.isFinite(lap.distance) ? lap.distance : 0,
                    totalElevationGain: typeof lap.total_elevation_gain === 'number' && Number.isFinite(lap.total_elevation_gain)
                        ? lap.total_elevation_gain
                        : 0,
                    averageHr: typeof lap.average_heartrate === 'number' && Number.isFinite(lap.average_heartrate)
                        ? lap.average_heartrate
                        : null,
                    averageWatts: typeof lap.average_watts === 'number' && Number.isFinite(lap.average_watts)
                        ? lap.average_watts
                        : null,
                    averageSpeed: typeof lap.average_speed === 'number' && Number.isFinite(lap.average_speed)
                        ? lap.average_speed
                        : null,
                    };
                }),
            }),
        ]);
    } catch (err) {
        logger.warn('Failed to persist activity laps', {
            activityDbId,
            lapCount: laps.length,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

export async function saveActivitiesToDatabase(
    userId: string,
    activities: Array<{ activityId: number; data: ActivityData; isNew: boolean }>
): Promise<{ created: number; updated: number }> {
    let created = 0;
    let updated = 0;

    await prisma.$transaction(async (tx) => {
        // Batch fetch all existing activities by stravaId scoped to userId to avoid N+1
        const stravaIds = activities.map(a => safeBigInt(a.activityId));
        const existingActivities = await tx.activity.findMany({
            where: { userId, stravaId: { in: stravaIds } },
            select: { id: true, stravaId: true }
        });
        const existingMap = new Map(existingActivities.map(a => [a.stravaId?.toString() ?? '', a]));

        // Batch fetch potential duplicates for new activities
        const newActivities = activities.filter(a => a.isNew);
        const fiveMinutes = 5 * 60 * 1000;
        const duplicateCandidates = newActivities.length > 0 ? await tx.activity.findMany({
            where: {
                userId,
                OR: [{ stravaId: { lt: BigInt(0) } }, { stravaId: null, source: { in: ['MANUAL', 'HEALTH_CONNECT', 'GPX_UPLOAD', 'TCX_UPLOAD'] } }],
                startDate: {
                    gte: new Date(Math.min(...newActivities.map(a => a.data.startDate.getTime())) - fiveMinutes),
                    lte: new Date(Math.max(...newActivities.map(a => a.data.startDate.getTime())) + fiveMinutes),
                }
            },
            select: { id: true, type: true, startDate: true }
        }) : [];

        for (const { activityId, data, isNew } of activities) {
            if (isNew) {
                const duplicate = duplicateCandidates.find(d => {
                    const activityTimestamp = data.startDate.getTime();
                    return d.type === validateActivityType(data.type) &&
                        Math.abs(d.startDate.getTime() - activityTimestamp) <= fiveMinutes;
                });

                if (duplicate) {
                    await tx.activity.update({
                        where: { id: duplicate.id },
                        data: {
                            stravaId: safeBigInt(activityId),
                            source: 'STRAVA',
                            externalId: String(activityId),
                            ...data,
                            type: validateActivityType(data.type),
                            updatedAt: new Date()
                        }
                    });
                    updated++;
                } else {
                    await tx.activity.create({
                        data: {
                            userId,
                            stravaId: safeBigInt(activityId),
                            source: 'STRAVA',
                            externalId: String(activityId),
                            ...data,
                            type: validateActivityType(data.type),
                        },
                    });
                    created++;
                }
            } else {
                const existing = existingMap.get(activityId.toString());

                if (existing) {
                    await tx.activity.update({
                        where: { id: existing.id },
                        data: {
                            ...data,
                            type: validateActivityType(data.type),
                            updatedAt: new Date()
                        }
                    });
                    updated++;
                }
            }
        }
    });

    return { created, updated };
}

export async function updateExistingActivity(
    userId: string,
    activityId: number,
    data: ActivityData
): Promise<void> {
    const existing = await prisma.activity.findFirst({
        where: { userId, stravaId: safeBigInt(activityId) },
        select: { id: true }
    });

    if (existing) {
        await prisma.activity.update({
            where: { id: existing.id },
            data: {
                ...data,
                type: validateActivityType(data.type),
                updatedAt: new Date()
            }
        });
    }
}

export type WebhookActivityJob = Pick<StravaWebhookJob, 'userId' | 'activityId' | 'version' | 'fitnessFrom'>;

export async function upsertWebhookActivity(
    job: WebhookActivityJob,
    data: ActivityData,
    gearId?: string | null
): Promise<{ created: boolean; id: string; startDate: Date; skipped?: boolean } | null> {
    const { userId, activityId, version, fitnessFrom } = job;
    const type = validateActivityType(data.type);
    return prisma.$transaction(async tx => {
        await lockActivityImportUser(tx, userId);

        const existing = await tx.activity.findUnique({
            where: { stravaId: activityId },
            select: { id: true, userId: true, startDate: true, source: true, gearId: true },
        });
        if (existing && existing.userId !== userId) throw new Error('Strava activity belongs to another user');

        const activityTimestamp = data.startDate.getTime();
        const dup = existing
            ? null
            : await findDuplicateActivity(tx, {
                userId,
                type,
                startDate: data.startDate,
                movingTime: data.movingTime,
                distance: data.distance,
            });
        const skipHigherPriority = dup != null && (dup.source === 'STRAVA' || !shouldEnrichExisting(dup.source, 'STRAVA'));
        const previous = existing ?? (dup && !skipHigherPriority ? dup : null);

        const startDate = new Date(Math.min(activityTimestamp, +(previous?.startDate ?? dup?.startDate ?? data.startDate),
            +(fitnessFrom ?? data.startDate)));
        // Keep the original day even if the worker crashes after the activity moves.
        const marked = await tx.stravaWebhookJob.updateMany({
            where: { userId, activityId, version }, data: { fitnessFrom: startDate },
        });
        if (marked.count === 0) return null;

        if (skipHigherPriority && dup) {
            return { created: false, id: dup.id, startDate, skipped: true };
        }

        if (previous) {
            const keepHigherPrioritySource = !shouldEnrichExisting(previous.source, 'STRAVA');
            if (keepHigherPrioritySource) {
                if (gearId && (!existing || !existing.gearId)) {
                    await tx.activity.update({
                        where: { id: previous.id },
                        data: { gearId, updatedAt: new Date() },
                    });
                }
                return { created: false, id: previous.id, startDate, skipped: true };
            }
            await tx.activity.update({
                where: { id: previous.id },
                data: {
                    ...data,
                    stravaId: activityId,
                    source: 'STRAVA',
                    externalId: String(activityId),
                    ...(gearId ? { gearId } : {}),
                    type,
                    updatedAt: new Date(),
                },
            });
            return { created: false, id: previous.id, startDate };
        }
        const activity = await tx.activity.create({
            data: {
                ...data,
                userId,
                stravaId: activityId,
                source: 'STRAVA',
                externalId: String(activityId),
                ...(gearId ? { gearId } : {}),
                type,
            },
        });
        return { created: true, id: activity.id, startDate };
    });
}

export async function createNewActivityNotification(
    userId: string,
    activityName: string
): Promise<void> {
    try {
        await prisma.notification.create({
            data: {
                userId,
                message: `New activity imported: ${activityName}`,
            }
        });
    } catch (err) {
        logger.warn('Failed to create notification', { userId, activityName, error: err instanceof Error ? err.message : String(err) });
    }
}

export async function updateUserProfile(
    userId: string,
    data: {
        hrMax?: number;
        sex?: 'MALE' | 'FEMALE';
    }
): Promise<void> {
    const updateData: any = {};
    if (data.hrMax !== undefined) updateData.hrMax = data.hrMax;
    if (data.sex !== undefined) updateData.sex = data.sex;

    if (Object.keys(updateData).length > 0) {
        await prisma.user.update({
            where: { id: userId },
            data: updateData,
        });
    }
}

export async function updateSyncStatus(
    userId: string,
    status: {
        syncInProgress?: boolean;
        lastSyncAt?: Date;
    }
): Promise<void> {
    await prisma.user.update({
        where: { id: userId },
        data: status,
    });

    // Bust the dashboard Redis cache: the cache key embeds this version, so
    // sync start/completion is reflected immediately instead of after the
    // 60s TTL (fixes "new activities only appear after page reload").
    try {
        const redisClient = await getRedisClient();
        await redisClient?.incr(`dashboard:cachever:${userId}`);
    } catch {
        // Best-effort: entries still expire via TTL if this fails.
    }
}

export async function fetchExistingActivities(stravaIds: bigint[], userId: string): Promise<Map<string, any>> {
    const existingActivities = await prisma.activity.findMany({
        where: { stravaId: { in: stravaIds }, userId },
    });

    const existingMap = new Map();
    for (const a of existingActivities) {
        if (a.stravaId !== null) existingMap.set(a.stravaId.toString(), a);
    }
    return existingMap;
}

export async function getLastActivityDate(userId: string): Promise<Date | null> {
    const lastActivity = await prisma.activity.findFirst({
        where: { userId },
        orderBy: { startDate: 'desc' },
        select: { startDate: true }
    });
    return lastActivity?.startDate ?? null;
}
