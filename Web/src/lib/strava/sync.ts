import { healthWrite, markFitnessDirty, type SyncLease, ConsentWithdrawnError, LeaseExpiredError } from './write';
import { StravaRateLimitError } from './rateLimit';
/**
 * Strava Activity Sync Service - Orchestration Module
 * 
 * Coordinates the sync workflow using specialized modules:
 * - fetch.ts: API communication
 * - transform.ts: Data transformation
 * - persistence.ts: Database operations
 * - fitness.ts: Metrics calculation
 * 
 * Features:
 * - Paginated fetch (200 per page maximum)
 * - Rate limiting: 100 requests per 15 minutes
 * - Durable cooldown on 429 errors
 * - Stores raw JSON + parsed metrics
 */

import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { refreshStravaToken } from './oauth';
import { StravaTransientFetchError, type StravaActivity, fetchStravaActivities, fetchSingleActivity, fetchActivityStreams, fetchAthleteProfile, shouldFetchActivityStreams, MAX_PER_PAGE } from './fetch';
import { DAY_MS } from '@/lib/constants';
import { enrichActivityMetrics, transformActivityData, type MetricsInput } from './transform';
import { canReplaceStravaDuplicate, parseRunflowExternalId, upsertWebhookActivity, createNewActivityNotification, updateUserProfile, fetchExistingActivities, fetchDeletedStravaIds, resolveStravaGear, persistActivityLaps, validateActivityType, type WebhookActivityJob } from './persistence';
import { autoPairActivitiesToWorkouts } from '@/lib/plans/autoPair';
import { findDuplicateActivity } from '@/lib/activities/dedupe';
import { calculateAndSaveFitnessMetrics, type ModifiedActivity } from './fitness';
import { logger } from '@/lib/logging/logger';
import { bestEffortVdot } from '@/lib/metrics/effectiveVdot';
import { calculatePowerCurve, estimateFtpFromPowerCurve } from '@/lib/metrics/power';
import pLimit from 'p-limit';

const HR_MAX_UPPER_BOUND = 220;
const SYNC_CONCURRENCY = 10;

function getRangeStartTimestamp(range?: string): number | undefined {
    if (!range || range === 'ALL') return undefined;

    const now = Date.now();
    const day = DAY_MS;

    switch (range) {
        case '1_MONTH': return Math.floor((now - 30 * day) / 1000);
        case '3_MONTHS': return Math.floor((now - 90 * day) / 1000);
        case '6_MONTHS': return Math.floor((now - 180 * day) / 1000);
        case '1_YEAR': return Math.floor((now - 365 * day) / 1000);
        case '2_YEARS': return Math.floor((now - 730 * day) / 1000);
        default: return undefined;
    }
}

// Compare fields shared by list and detail responses. Detail-only fields
// (e.g. laps and description) can be absent on an unchanged summary.
function summaryChanged(activity: StravaActivity, previous: Partial<StravaActivity> | null) {
    const keys = ['name', 'sport_type', 'type', 'start_date', 'distance', 'moving_time',
        'elapsed_time', 'total_elevation_gain', 'has_heartrate', 'average_heartrate',
        'max_heartrate', 'average_watts', 'gear_id', 'workout_type', 'description'] as const;
    return keys.some(key => activity[key] !== undefined && activity[key] !== previous?.[key]);
}

export class StravaFitnessRebuildError extends Error {
    constructor(cause: unknown) {
        super('Strava activities were saved, but fitness metrics could not be rebuilt', { cause });
    }
}

export async function syncUserActivities(
    userId: string, range: string | undefined, assertLease: SyncLease, recovering = false,
    onInterrupted?: (_ids: string[]) => Promise<void>,
): Promise<{
    synced: number;
    skipped: number;
    errors: number;
    syncedActivityIds: string[];
}> {
    const syncedActivityIds: string[] = [];
    async function pairSavedActivities() {
        if (syncedActivityIds.length > 0) {
            try {
                const pairable = await prisma.activity.findMany({
                    where: { id: { in: syncedActivityIds }, userId },
                    select: { id: true, type: true, startDate: true, distance: true, movingTime: true },
                });
                await autoPairActivitiesToWorkouts(userId, pairable);
            } catch (err) {
                logger.warn('Auto-pair after Strava sync failed', { userId, error: err instanceof Error ? err.message : String(err) });
            }
        }
    }
    const syncStartedAt = new Date();
    try {
        let user = await healthWrite(userId, assertLease, tx => tx.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                hrMax: true,
                hrRest: true,
                sex: true,
                weight: true,
                birthDate: true,
                lastSyncAt: true,
                hrZone1Max: true,
                hrZone2Max: true,
                hrZone3Max: true,
                hrZone4Max: true,
                hrZone5Max: true,
                hrZone6Max: true,
                ftpWatts: true,
                autoEstimateFtp: true,
                goals: {
                    where: { isActive: true, deletedAt: null },
                    select: { currentVdot: true, isActive: true },
                    take: 1
                },
            },
        }));

        let accessToken;
        try {
            accessToken = await refreshStravaToken(userId);
        } catch (tokenErr: unknown) {
            if (tokenErr instanceof StravaRateLimitError) throw tokenErr;
            logger.error('Sync failed: Token refresh error', { userId, error: tokenErr instanceof Error ? tokenErr.message : 'Unknown error' });
            throw new Error(`Authentication failed: ${tokenErr instanceof Error ? tokenErr.message : 'Unknown error'}`);
        }

        if (!accessToken) {
            logger.error('Sync failed: No access token available', { userId });
            throw new Error('Failed to get Strava access token - user may need to re-authenticate');
        }

        if (!user?.hrMax || !user?.sex) {
            try {
                const profile = await fetchAthleteProfile(accessToken);
                if (profile) {
                    type UserProfileUpdate = { sex?: 'FEMALE' | 'MALE' | 'OTHER'; hrMax?: number };
                    const updateData: UserProfileUpdate = {};
                    if (!user?.sex && profile.sex) updateData.sex = profile.sex === 'F' ? 'FEMALE' : 'MALE';
                    if (!user?.hrMax && profile.max_heart_rate) updateData.hrMax = profile.max_heart_rate;

                    if (Object.keys(updateData).length > 0) {
                        const updatedUser = await healthWrite(userId, assertLease, tx => tx.user.update({
                            where: { id: userId },
                            data: updateData,
                            include: {
                                goals: {
                                    where: { isActive: true },
                                    select: { currentVdot: true, isActive: true },
                                    take: 1
                                }
                            }
                        }));
                        user = {
                            ...user,
                            ...updatedUser,
                            hrZone1Max: user?.hrZone1Max ?? updatedUser.hrZone1Max,
                            hrZone2Max: user?.hrZone2Max ?? updatedUser.hrZone2Max,
                            hrZone3Max: user?.hrZone3Max ?? updatedUser.hrZone3Max,
                            hrZone4Max: user?.hrZone4Max ?? updatedUser.hrZone4Max,
                        };
                        logger.info('Updated user profile from Strava', { updateData });
                    }
                }
            } catch (err) {
                if (err instanceof StravaRateLimitError || err instanceof ConsentWithdrawnError || err instanceof LeaseExpiredError) throw err;
                logger.warn('Error fetching/updating athlete profile', { error: err instanceof Error ? err.message : String(err) });
            }
        }

        let after: number | undefined;

        if (range) {
            if (range === 'ALL') {
                after = undefined;
            } else if (range === 'SINCE_LAST_ACTIVITY') {
                // Webhooks can insert a newer activity before a delayed or
                // missed one. Base catch-up on the last successful scan, and
                // overlap to recover uploads dated before that scan.
                const watermark = user?.lastSyncAt;
                if (watermark) after = Math.floor((watermark.getTime() - 2 * DAY_MS) / 1000);
            } else {
                after = getRangeStartTimestamp(range);
            }
        } else {
            after = user?.lastSyncAt
                ? Math.floor(user.lastSyncAt.getTime() / 1000)
                : undefined;
        }

        // Keep a fixed upper bound across daily pages so new uploads don't
        // continuously push older rows out of reach. Restart after a short page.
        const connection = { userId, provider: 'STRAVA' };
        const history = range === 'SINCE_LAST_ACTIVITY' && after !== undefined
            ? await prisma.syncConnection.findUnique({
                where: { userId_provider: connection }, select: { lastSyncAt: true, lastSyncStatus: true },
            }) : null;
        const historyDue = range === 'SINCE_LAST_ACTIVITY' && after !== undefined &&
            (!history?.lastSyncAt || +syncStartedAt - +history.lastSyncAt >= DAY_MS);
        const cursor = /^history:(\d+):(\d+)$/.exec(history?.lastSyncStatus ?? '');
        let historyPage = false;
        let historyStatus: string | undefined;
        let before = Math.floor(+syncStartedAt / 1000) + 1;

        let synced = 0;
        let skipped = 0;
        let errors = 0;
        let page = 1;
        let previousPage: string | undefined;
        const modifiedActivities: ModifiedActivity[] = [];
        let earliestRecoveredActivity: Date | undefined;
        let currentHrMax = user?.hrMax || null;

        function beginHistory(bound: number) {
            historyPage = true;
            before = cursor ? Number(cursor[1]) : bound + 1;
            page = cursor ? Number(cursor[2]) : 1;
            previousPage = undefined;
        }

        while (true) {
            assertLease();
            const activities = await fetchStravaActivities(accessToken, page, historyPage ? undefined : after, before);
            assertLease();

            logger.info('Sync page fetched', { page, activityCount: activities.length, after });

            if (historyPage) {
                historyStatus = activities.length < MAX_PER_PAGE ? 'complete' : `history:${before}:${page + 1}`;
            }
            if (!activities.length) {
                if (!historyPage && historyDue && after !== undefined) {
                    beginHistory(after);
                    continue;
                }
                break;
            }

            // A crashed worker may have saved activities without rebuilding
            // fitness. Rebuild from the oldest row in the replay window even
            // when every activity already has its metrics.
            if (recovering) {
                for (const activity of activities) {
                    const date = new Date(activity.start_date);
                    if (Number.isFinite(+date) && (!earliestRecoveredActivity || date < earliestRecoveredActivity)) {
                        earliestRecoveredActivity = date;
                    }
                }
            }

            const stravaIds = activities.map(a => BigInt(a.id));
            const signature = stravaIds.join(',');
            if (signature === previousPage) throw new Error('Strava pagination did not advance');
            previousPage = signature;
            const [existingMap, deletedIds] = await Promise.all([
                fetchExistingActivities(stravaIds, userId),
                fetchDeletedStravaIds(stravaIds, userId),
            ]);

            const limit = pLimit(SYNC_CONCURRENCY);

            let aborted: Error | undefined;
            const results = await Promise.all(activities.map((activity, index) => limit(async () => {
                try {
                    if (aborted) return { status: 'error' as const };
                    assertLease();
                    const stravaKey = BigInt(activity.id).toString();
                    if (deletedIds.has(stravaKey)) return { status: 'skipped' as const };
                    const existing = existingMap.get(stravaKey) || null;

                    if (existing && existing.source !== 'STRAVA') return { status: 'skipped' as const };
                    const isNew = !existing;
                    let needsUpdate = existing && existing.hasHeartrate && (existing.hrZone1Time === null || existing.hrZone6Time === null);

                    if (existing && !needsUpdate) {
                        if (['RIDE', 'VIRTUAL_RIDE'].includes(existing.type)) {
                            if ((existing.averageWatts !== null || activity.average_watts) && existing.npWatts === null) {
                                needsUpdate = true;
                            }
                        }

                        const calorieActivityTypes = ['RUN', 'RIDE', 'VIRTUAL_RIDE'];
                        if (calorieActivityTypes.includes(existing.type) && existing.calories === null) {
                            needsUpdate = true;
                        }

                        if (existing.type === 'RUN' && existing.sportType !== 'TrailRun' && existing.hasHeartrate && existing.estimatedVdot === null) {
                            needsUpdate = true;
                        }

                        if (existing.hasHeartrate) {
                            const totalZoneTime = (existing.hrZone1Time || 0) + (existing.hrZone2Time || 0) +
                                (existing.hrZone3Time || 0) + (existing.hrZone4Time || 0) +
                                (existing.hrZone5Time || 0);
                            if (totalZoneTime === 0) {
                                needsUpdate = true;
                            }
                        }
                    }

                    if (page === 1 && (skipped + index) < 3) {
                        logger.info('Activity sync status', {
                            activityId: activity.id,
                            isNew,
                            needsUpdate,
                            hasHeartrate: activity.has_heartrate,
                            existingZone1: existing?.hrZone1Time
                        });
                    }

                    if (!isNew && !needsUpdate && !summaryChanged(activity, existing.rawJson)) {
                        return { status: 'skipped' as const };
                    }

                    // H-04 + spike guard: only trust max_heartrate as an hrMax upgrade
                    // candidate when the activity itself was a real high-effort effort.
                    // A single optical-sensor cadence-lock spike (low avg HR, very high
                    // max HR) must not permanently ratchet up hrMax.
                    if (activity.max_heartrate &&
                        activity.max_heartrate > (currentHrMax || 0) + 5 &&
                        activity.max_heartrate < HR_MAX_UPPER_BOUND &&
                        activity.average_heartrate && activity.average_heartrate >= 135 &&
                        (activity.max_heartrate - activity.average_heartrate) <= 45) {

                        // Track highest observed HR max; persist after the loop (H-04)
                        currentHrMax = activity.max_heartrate;
                        logger.info('Auto-detected new HR Max candidate', { userId, hrMax: currentHrMax });
                    }

                    let streams = null;

                    if (shouldFetchActivityStreams(activity)) {
                        streams = await fetchActivityStreams(accessToken, activity.id, true);
                    }

                    assertLease();
                    const metricsInput: MetricsInput = {
                        activity,
                        user: {
                            hrMax: user?.hrMax ?? null,
                            hrRest: user?.hrRest ?? null,
                            sex: user?.sex ?? null,
                            weight: user?.weight ?? null,
                            birthDate: user?.birthDate ?? null,
                            hrZone1Max: user?.hrZone1Max ?? null,
                            hrZone2Max: user?.hrZone2Max ?? null,
                            hrZone3Max: user?.hrZone3Max ?? null,
                            hrZone4Max: user?.hrZone4Max ?? null,
                            hrZone5Max: user?.hrZone5Max ?? null,
                            hrZone6Max: user?.hrZone6Max ?? null,
                            ftpWatts: user?.ftpWatts ?? null,
                        },
                        currentHrMax,
                        streams,
                        goals: user?.goals,
                    };

                    const metrics = enrichActivityMetrics(metricsInput);
                    const activityData = transformActivityData(activity, metrics);
                    activityData.streams = streams ?? undefined;
                    if (existing && activity.description === undefined) activityData.description = existing.description;

                    const savedId = await healthWrite(userId, assertLease, async tx => {
                        if (tx.deletedStravaActivity) {
                            const tombstoned = await tx.deletedStravaActivity.findUnique({
                                where: { userId_stravaId: { userId, stravaId: BigInt(activity.id) } },
                                select: { stravaId: true },
                            });
                            if (tombstoned) return null;
                        }
                        // The page snapshot predates the stream fetch. A file or phone
                        // upload may have taken ownership before we acquired the lock.
                        const stravaId = BigInt(activity.id);
                        const current = existing ? await tx.activity.findUnique({
                            where: { id: existing.id, userId, source: 'STRAVA', stravaId },
                            select: { id: true, startDate: true },
                        }) : null;
                        if (existing && !current) return null;
                        const runflowId = isNew ? parseRunflowExternalId(activity.external_id) : null;
                        if (runflowId) {
                            const runflowMatch = await tx.activity.findFirst({
                                where: { id: runflowId, userId, source: 'RUNFLOW', OR: [{ stravaId: null }, { stravaId: { lt: 0n } }] },
                                select: { id: true, stravaId: true },
                            });
                            if (runflowMatch) {
                                if (runflowMatch.stravaId === null || runflowMatch.stravaId < 0n) {
                                    await tx.activity.update({
                                        where: { id: runflowMatch.id, userId, source: 'RUNFLOW', AND: { stravaId: runflowMatch.stravaId } },
                                        data: {
                                            stravaId: BigInt(activity.id),
                                            stravaUpload: null,
                                            updatedAt: new Date(),
                                        },
                                    });
                                }
                                return null;
                            }
                        }
                        const gearId = await resolveStravaGear(userId, activity, tx);
                        const safeType = validateActivityType(activityData.type);
                        const dup = isNew ? await findDuplicateActivity(tx, {
                            userId, stravaId, type: safeType, startDate: activityData.startDate,
                            movingTime: activityData.movingTime, distance: activityData.distance,
                        }) : null;
                        if (dup && !canReplaceStravaDuplicate(dup)) return null;
                        const previous = current ?? dup;
                        const data = {
                            ...activityData, type: safeType, stravaId, source: 'STRAVA' as const,
                            externalId: String(activity.id),
                            // A missing summary field says nothing about gear. Only clear a previously imported assignment.
                            ...(gearId || (activity.gear_id === null && existing?.rawJson?.gear_id) ? { gearId } : {}),
                        };
                        const saved = previous
                            ? await tx.activity.update({ where: { id: previous.id }, data })
                            : await tx.activity.create({ data: { ...data, userId } });
                        await persistActivityLaps(saved.id, activity.laps, activityData.startDate, tx);
                        const from = new Date(Math.min(+activityData.startDate, +(previous?.startDate ?? activityData.startDate)));
                        await markFitnessDirty(tx, userId, from);
                        await saveEstimatedFtp(tx, userId, user, streams, activity);
                        return saved.id;
                    }, true);
                    if (!savedId) return { status: 'skipped' as const };
                    syncedActivityIds.push(savedId);
                    return { status: 'synced' as const, modifiedDate: activityData.startDate };

                } catch (err) {
                    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
                        logger.warn('Skipping duplicate Strava activity', { activityId: activity.id, userId });
                        return { status: 'skipped' as const };
                    }
                    if (err instanceof ConsentWithdrawnError || err instanceof LeaseExpiredError) {
                        aborted = err;
                    } else if (err instanceof StravaTransientFetchError && !aborted) {
                        aborted = err;
                    } else if (err instanceof StravaRateLimitError && !(aborted instanceof ConsentWithdrawnError || aborted instanceof LeaseExpiredError)) {
                        aborted = err;
                    }
                    logger.error('Error syncing activity', { activityId: activity.id, error: err instanceof Error ? err.message : String(err) });
                    return { status: 'error' as const };
                }
            })));

            if (aborted) throw aborted;
            for (const result of results) {
                if (result.status === 'synced') {
                    synced++;
                    if (result.modifiedDate) {
                        modifiedActivities.push({ startDate: result.modifiedDate });
                    }
                } else if (result.status === 'skipped') {
                    skipped++;
                } else if (result.status === 'error') {
                    errors++;
                }
            }

            if (!historyPage && activities.length < MAX_PER_PAGE && historyDue && after !== undefined) {
                beginHistory(after);
                continue;
            }
            if (historyPage || activities.length < MAX_PER_PAGE) break;
            page++;
        }

        // Commit derived maximum heart rate if we detected a new one (H-04 fix)
        assertLease();
        if (currentHrMax !== null && currentHrMax > (user?.hrMax || 0)) {
            const hrMax = currentHrMax;
            await healthWrite(userId, assertLease, tx => updateUserProfile(userId, { hrMax }, tx));
        }

        assertLease();
        if (earliestRecoveredActivity) modifiedActivities.push({ startDate: earliestRecoveredActivity });
        await pairSavedActivities();
        try {
            await recomputeStravaFitness(userId, modifiedActivities, true, assertLease);
        } catch (error) {
            if (error instanceof ConsentWithdrawnError || error instanceof LeaseExpiredError) throw error;
            throw new StravaFitnessRebuildError(error);
        }
        assertLease();
        // Publish completion after dependent metrics are ready. Failed pages
        // retain the previous successful catch-up timestamp.
        if (errors === 0) {
            await healthWrite(userId, assertLease, async tx => {
                await tx.user.update({
                    where: { id: userId, fitnessDirtyFrom: null }, data: { lastSyncAt: syncStartedAt },
                });
                if (historyStatus) {
                    const state = { lastSyncAt: syncStartedAt, lastSyncStatus: historyStatus };
                    await tx.syncConnection.upsert({
                        where: { userId_provider: connection },
                        create: { ...connection, ...state, autoPushWorkouts: false },
                        update: state,
                    });
                }
            });
        } else {
            logger.warn('Sync completed with errors; not advancing lastSyncAt', { userId, errors });
        }
        return { synced, skipped, errors, syncedActivityIds };
    } catch (error) {
        // A retry skips already committed rows. Finish their downstream work before deferring the scan.
        if (syncedActivityIds.length && (error instanceof StravaTransientFetchError || error instanceof StravaRateLimitError)) {
            assertLease();
            await pairSavedActivities();
            await onInterrupted?.(syncedActivityIds);
        }
        logger.error('Strava activity scan failed', { userId, error: error instanceof Error ? error.message : String(error) });
        throw error;
    }
}

export async function recomputeStravaFitness(userId: string, activities: ModifiedActivity[], throwOnError: boolean, lease: SyncLease) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { fitnessDirtyFrom: true } });
    const dirty = user?.fitnessDirtyFrom;
    const changes = dirty ? [...activities, { startDate: dirty }] : activities;
    if (!changes.length) return;
    await calculateAndSaveFitnessMetrics(userId, changes, throwOnError, lease);
    await updateAutoRevolvingVo2max(userId, throwOnError, lease);
    if (dirty) await healthWrite(userId, lease, tx => tx.user.updateMany({
        where: { id: userId, fitnessDirtyFrom: dirty }, data: { fitnessDirtyFrom: null },
    }));
}

async function updateAutoRevolvingVo2max(userId: string, throwOnError: boolean, lease: SyncLease): Promise<void> {
    try {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { vdotCorrectionFactor: true }
        });

        const sixMonthsAgo = new Date();
        sixMonthsAgo.setDate(sixMonthsAgo.getDate() - 180);

        const runActivities = await prisma.activity.findMany({
            where: {
                userId,
                type: 'RUN',
                startDate: { gte: sixMonthsAgo },
            },
            select: {
                startDate: true,
                distance: true,
                movingTime: true,
                type: true,
            },
            orderBy: { startDate: 'desc' },
        });

        if (runActivities.length === 0) return;

        // Persist the best-effort (performance) VDOT so the stored value is
        // never the HR-based aerobic-fitness number. bestEffortVdot filters to
        // runs >= 5 km within the last 90 days itself.
        const correctionFactor = user?.vdotCorrectionFactor || 1.0;
        const vdot = bestEffortVdot(runActivities, correctionFactor);

        if (vdot > 0) {
            await healthWrite(userId, lease, tx => tx.user.update({
                where: { id: userId },
                data: {
                    autoRevolvingVo2max: vdot,
                    autoRevolvingCalculatedAt: new Date(),
                }
            }));
        }
    } catch (err) {
        logger.error('Failed to update auto revolving VO2max', { userId, error: err instanceof Error ? err.message : String(err) });
        if (throwOnError) throw err;
    }
}

function leaseIsActive(expiresAt: Date | null | undefined): boolean {
    return Boolean(expiresAt && expiresAt.getTime() > Date.now());
}

export async function getSyncProgress(userId: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { stravaSyncExpiresAt: true, stravaSyncRange: true, lastSyncAt: true },
    });
    return { syncInProgress: Boolean(user?.stravaSyncRange) || leaseIsActive(user?.stravaSyncExpiresAt), lastSyncAt: user?.lastSyncAt ?? null };
}

export async function getSyncStatus(userId: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { stravaSyncExpiresAt: true, stravaSyncRange: true, lastSyncAt: true, _count: { select: { activities: true } } },
    });
    return {
        syncInProgress: Boolean(user?.stravaSyncRange) || leaseIsActive(user?.stravaSyncExpiresAt),
        lastSyncAt: user?.lastSyncAt ?? null,
        totalActivities: user?._count?.activities ?? 0,
    };
}

export async function syncActivityById(job: WebhookActivityJob, assertLease: SyncLease) {
    const { userId, activityId } = job;
    const accessToken = await refreshStravaToken(userId);
    if (!accessToken) {
        throw new Error('Strava access token unavailable');
    }

    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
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
            autoEstimateFtp: true,
            goals: {
                where: { isActive: true, deletedAt: null },
                select: { currentVdot: true, isActive: true },
                take: 1,
            },
        },
    });

    if (!user) {
        throw new Error('Strava user unavailable');
    }

    const activity = await fetchSingleActivity(accessToken, Number(activityId));

    let streams = null;

    if (shouldFetchActivityStreams(activity)) {
        streams = await fetchActivityStreams(accessToken, activity.id, true);
    }
    assertLease();

    const metricsInput: MetricsInput = {
        activity,
        user: {
            hrMax: user.hrMax,
            hrRest: user.hrRest,
            sex: user.sex,
            weight: user.weight,
            birthDate: user.birthDate,
            hrZone1Max: user.hrZone1Max,
            hrZone2Max: user.hrZone2Max,
            hrZone3Max: user.hrZone3Max,
            hrZone4Max: user.hrZone4Max,
            hrZone5Max: user.hrZone5Max,
            hrZone6Max: user.hrZone6Max,
            ftpWatts: user.ftpWatts ?? null,
        },
        currentHrMax: user.hrMax,
        streams,
        goals: user.goals,
    };

    const metrics = enrichActivityMetrics(metricsInput);
    const activityData = transformActivityData(activity, metrics);
    activityData.streams = streams ?? undefined;

    const result = await healthWrite(userId, assertLease, async tx => {
        const current = await tx.stravaWebhookJob.updateMany({
            where: { userId, activityId, version: job.version, completedAt: null }, data: { unavailableAttempts: 0 },
        });
        if (!current.count) return null;
        const gearId = await resolveStravaGear(userId, activity, tx);
        const saved = await upsertWebhookActivity(job, activityData, gearId, tx, activity.external_id);
        if (saved && !saved.skipped) {
            await persistActivityLaps(saved.id, activity.laps, activityData.startDate, tx);
            await saveEstimatedFtp(tx, userId, user, streams, activity);
        }
        return saved;
    }, true);
    if (!result) return null;
    if (result.created) await createNewActivityNotification(userId, activityData.name);
    const { id, startDate } = result;
    if (result.skipped) return { id, startDate };
    try {
        await autoPairActivitiesToWorkouts(userId, [{
            id,
            type: activityData.type,
            startDate: activityData.startDate,
            distance: activityData.distance,
            movingTime: activityData.movingTime,
        }]);
    } catch (err) {
        logger.warn('Auto-pair after webhook sync failed', { userId, activityId: id, error: err instanceof Error ? err.message : String(err) });
    }
    return { id, startDate };
}

async function saveEstimatedFtp(
    tx: import('@/generated/prisma/client').Prisma.TransactionClient, userId: string,
    user: { autoEstimateFtp: boolean; ftpWatts: number | null } | null,
    streams: MetricsInput['streams'], activity: MetricsInput['activity'],
) {
    if (!user?.autoEstimateFtp || !streams?.watts?.length) return;
    const curve = calculatePowerCurve(streams.watts, streams.time);
    const ftp = estimateFtpFromPowerCurve(curve, activity.weighted_average_watts ?? activity.average_watts, {
        durationSeconds: activity.moving_time ?? activity.elapsed_time,
    });
    if (ftp && ftp > (user.ftpWatts ?? 0)) {
        await tx.user.updateMany({
            where: { id: userId, autoEstimateFtp: true, OR: [{ ftpWatts: null }, { ftpWatts: { lt: ftp } }] },
            data: { ftpWatts: ftp },
        });
    }
}
