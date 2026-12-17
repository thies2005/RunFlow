import { healthWrite, markFitnessDirty } from './write';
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
import { findDuplicateActivity } from '@/lib/activities/dedupe';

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
    },
    tx: Prisma.TransactionClient
): Promise<string | null> {
    const stravaGearId = activity.gear_id || activity.gear?.id || null;
    if (!stravaGearId) return null;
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
    await tx.gear.createMany({
        data: [{
            userId,
            externalId: stravaGearId,
            name: gearName,
            type: isBike ? 'BIKE' : 'SHOE',
            maxDistanceMeters: isBike ? 20_000_000 : 700_000,
            isPrimary: false,
        }],
        skipDuplicates: true,
    });
    const gear = await tx.gear.findUnique({
        where: { userId_externalId: { userId, externalId: stravaGearId } },
        select: { id: true, name: true },
    });
    if (!gear) return null;
    if (activity.gear?.name && gear.name === stravaGearId && gearName !== stravaGearId) {
        await tx.gear.update({ where: { id: gear.id }, data: { name: gearName } });
    }
    return gear.id;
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
    fallbackStartDate: Date,
    tx: Prisma.TransactionClient
): Promise<void> {
    // Guard: never wipe previously persisted laps on summary re-syncs that omit laps.
    if (!Array.isArray(laps) || laps.length === 0) return;
    await tx.lap.deleteMany({ where: { activityId: activityDbId } });
    await tx.lap.createMany({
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
    });
}

// A fingerprint can match an outbound upload before its positive ID is saved.
// Never promote a local original to a Strava-owned row on that basis.
export function canReplaceStravaDuplicate(row: { source: string; stravaId: bigint | null }) {
    return row.source === 'HEALTH_CONNECT' && (row.stravaId === null || row.stravaId < 0n);
}

export function parseRunflowExternalId(externalId: string | null | undefined): string | null {
    if (!externalId) return null;
    const match = externalId.trim().match(/^runflow-([a-zA-Z0-9_-]+?)(?:\.gpx)?$/i);
    return match ? match[1] : null;
}

export async function saveActivitiesToDatabase(
    userId: string,
    activities: Array<{ activityId: number; data: ActivityData; isNew: boolean }>
): Promise<{ created: number; updated: number }> {
    let created = 0;
    let updated = 0;

    await healthWrite(userId, undefined, async (tx) => {
        // Batch fetch all existing activities by stravaId scoped to userId to avoid N+1
        const stravaIds = activities.map(a => safeBigInt(a.activityId));
        const existingActivities = await tx.activity.findMany({
            where: { userId, stravaId: { in: stravaIds } },
            select: { id: true, stravaId: true, source: true }
        });
        const existingMap = new Map(existingActivities.map(a => [a.stravaId?.toString() ?? '', a]));
        const deletedRows = tx.deletedStravaActivity
            ? await tx.deletedStravaActivity.findMany({
                where: { userId, stravaId: { in: stravaIds } },
                select: { stravaId: true },
            })
            : [];
        const deletedSet = new Set(deletedRows.map(r => r.stravaId.toString()));

        // Batch fetch potential duplicates for new activities
        const newActivities = activities.filter(a => a.isNew);
        const fiveMinutes = 5 * 60 * 1000;
        const duplicateCandidates = newActivities.length > 0 ? await tx.activity.findMany({
            where: {
                userId,
                OR: [{ stravaId: { lt: BigInt(0) } }, { stravaId: null, source: { in: ['MANUAL', 'RUNFLOW', 'HEALTH_CONNECT', 'GPX_UPLOAD', 'TCX_UPLOAD', 'FIT_UPLOAD'] } }],
                startDate: {
                    gte: new Date(Math.min(...newActivities.map(a => a.data.startDate.getTime())) - fiveMinutes),
                    lte: new Date(Math.max(...newActivities.map(a => a.data.startDate.getTime())) + fiveMinutes),
                }
            },
            select: { id: true, type: true, startDate: true, source: true, stravaId: true }
        }) : [];

        for (const { activityId, data, isNew } of activities) {
            if (deletedSet.has(activityId.toString())) continue;
            const existing = existingMap.get(activityId.toString());
            if (existing && (isNew || existing.source !== 'STRAVA')) continue;
            if (isNew) {
                const duplicate = duplicateCandidates.find(d => {
                    const activityTimestamp = data.startDate.getTime();
                    return d.type === validateActivityType(data.type) &&
                        Math.abs(d.startDate.getTime() - activityTimestamp) <= fiveMinutes;
                });

                if (duplicate) {
                    if (!canReplaceStravaDuplicate(duplicate)) continue;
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
    }, true);

    return { created, updated };
}

export async function updateExistingActivity(
    userId: string,
    activityId: number,
    data: ActivityData
): Promise<void> {
    await healthWrite(userId, undefined, async tx => {
        const existing = await tx.activity.findFirst({
            where: { userId, source: 'STRAVA', stravaId: safeBigInt(activityId) },
            select: { id: true }
        });

        if (existing) {
            await tx.activity.update({
                where: { id: existing.id },
                data: {
                    ...data,
                    type: validateActivityType(data.type),
                    updatedAt: new Date()
                }
            });
        }
    }, true);
}

export type WebhookActivityJob = Pick<StravaWebhookJob, 'userId' | 'activityId' | 'version' | 'fitnessFrom'>;

export async function upsertWebhookActivity(
    job: WebhookActivityJob,
    data: ActivityData,
    gearId: string | null,
    tx: Prisma.TransactionClient,
    stravaExternalId?: string | null
): Promise<{ created: boolean; id: string; startDate: Date; skipped?: boolean } | null> {
    const { userId, activityId, version, fitnessFrom } = job;
    const type = validateActivityType(data.type);
    const tombstoned = tx.deletedStravaActivity
        ? await tx.deletedStravaActivity.findUnique({
            where: { userId_stravaId: { userId, stravaId: activityId } },
            select: { stravaId: true },
        })
        : null;
    if (tombstoned) {
        return { created: false, id: '', startDate: fitnessFrom ?? data.startDate, skipped: true };
    }
    const existing = await tx.activity.findUnique({
        where: { stravaId: activityId },
        select: { id: true, userId: true, startDate: true, source: true },
    });
    if (existing && existing.userId !== userId) throw new Error('Strava activity belongs to another user');

    const activityTimestamp = data.startDate.getTime();
    const runflowId = existing ? null : parseRunflowExternalId(stravaExternalId);
    const runflowMatch = runflowId
        ? await tx.activity.findFirst({
            where: { id: runflowId, userId, source: 'RUNFLOW', OR: [{ stravaId: null }, { stravaId: { lt: 0n } }] },
            select: { id: true, startDate: true, source: true, stravaId: true },
        })
        : null;
    if (runflowMatch) {
        const startDate = new Date(Math.min(activityTimestamp, +runflowMatch.startDate, +(fitnessFrom ?? data.startDate)));
        const marked = await tx.stravaWebhookJob.updateMany({
            where: { userId, activityId, version }, data: { fitnessFrom: startDate },
        });
        if (marked.count === 0) return null;
        if (runflowMatch.stravaId === null || runflowMatch.stravaId < 0n) {
            await tx.activity.update({
                where: { id: runflowMatch.id, userId, source: 'RUNFLOW', AND: { stravaId: runflowMatch.stravaId } },
                data: {
                    stravaId: activityId,
                    stravaUpload: null,
                    updatedAt: new Date(),
                },
            });
        }
        return { created: false, id: runflowMatch.id, startDate, skipped: true };
    }
    const dup = existing
        ? null
        : await findDuplicateActivity(tx, {
            userId,
            stravaId: activityId,
            type,
            startDate: data.startDate,
            movingTime: data.movingTime,
            distance: data.distance,
        });
    const previous = existing ?? dup;

    const startDate = new Date(Math.min(activityTimestamp, +(previous?.startDate ?? data.startDate),
        +(fitnessFrom ?? data.startDate)));
    // Keep the original day even if the worker crashes after the activity moves.
    const marked = await tx.stravaWebhookJob.updateMany({
        where: { userId, activityId, version }, data: { fitnessFrom: startDate },
    });
    if (marked.count === 0) return null;
    await markFitnessDirty(tx, userId, startDate);

    if (previous) {
        if ((existing && existing.source !== 'STRAVA') || (dup && !canReplaceStravaDuplicate(dup))) {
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
}

export async function createNewActivityNotification(
    userId: string,
    activityName: string,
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
    },
    tx: Prisma.TransactionClient
): Promise<void> {
    const updateData: any = {};
    if (data.hrMax !== undefined) updateData.hrMax = data.hrMax;
    if (data.sex !== undefined) updateData.sex = data.sex;

    if (Object.keys(updateData).length > 0) {
        await tx.user.update({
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

export async function fetchDeletedStravaIds(stravaIds: bigint[], userId: string): Promise<Set<string>> {
    if (stravaIds.length === 0 || !prisma.deletedStravaActivity) return new Set();
    const deleted = await prisma.deletedStravaActivity.findMany({
        where: { userId, stravaId: { in: stravaIds } },
        select: { stravaId: true },
    });
    return new Set(deleted.map(d => d.stravaId.toString()));
}

export async function getLastActivityDate(userId: string): Promise<Date | null> {
    const lastActivity = await prisma.activity.findFirst({
        where: { userId },
        orderBy: { startDate: 'desc' },
        select: { startDate: true }
    });
    return lastActivity?.startDate ?? null;
}
