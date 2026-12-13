import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { safeFetch } from '@/lib/ai/safeFetch';
import { decryptToken, encryptToken } from '@/lib/crypto';
import { findDuplicateActivity, lockActivityImportUser } from '@/lib/activities/dedupe';
import { autoPairActivitiesToWorkouts, type PairableActivity } from '@/lib/plans/autoPair';
import { resolveWorkoutSport } from '@/lib/plans/structured';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';
import { lockHealthDataUser, withReadinessWrite, nextReadinessTimestamp, readinessInputObject } from '@/lib/readiness/write';
import { parseDateOnly, isValidIsoDate, deriveReadinessState } from '@/lib/readiness/serialization';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { bestEffortVdot } from '@/lib/metrics/effectiveVdot';
import { calculateTrainingPaces, type TrainingPaces } from '@/lib/metrics/vdot';
import {
    ATHLETE_ID_RE,
    validateIntervalsAthleteId,
    mapIntervalsSport,
    formatWorkoutForIntervals,
    resolveIntervalsEventTarget,
} from '@/lib/integrations/intervalsFormat';

export { validateIntervalsAthleteId, mapIntervalsSport, formatWorkoutForIntervals, resolveIntervalsEventTarget };

const INTERVALS_BASE = 'https://intervals.icu';
const INTERVALS_ALLOWED_URLS = [INTERVALS_BASE];

function buildAuthHeader(apiKey: string): string {
    const token = Buffer.from(`API_KEY:${apiKey}`, 'utf8').toString('base64');
    return `Basic ${token}`;
}

export async function verifyIntervalsCredentials(athleteId: string, apiKey: string): Promise<{ id: string; name?: string }> {
    const validId = validateIntervalsAthleteId(athleteId);
    const url = `${INTERVALS_BASE}/api/v1/athlete/${validId}`;
    const res = await safeFetch(url, {
        method: 'GET',
        headers: {
            Authorization: buildAuthHeader(apiKey),
            Accept: 'application/json',
        },
        allowedUrls: INTERVALS_ALLOWED_URLS,
    });
    if (!res.ok) {
        throw new Error(`Intervals.icu authentication failed (HTTP ${res.status}).`);
    }
    const data = await res.json();
    return {
        id: typeof data.id === 'string' && ATHLETE_ID_RE.test(data.id) ? data.id : validId,
        name: typeof data.name === 'string' ? data.name : undefined,
    };
}

export async function saveIntervalsConnection(userId: string, athleteId: string, apiKey: string) {
    const trimmedKey = apiKey.trim();
    const verified = await verifyIntervalsCredentials(athleteId, trimmedKey);
    const encryptedApiKey = encryptToken(trimmedKey);
    return prisma.syncConnection.upsert({
        where: { userId_provider: { userId, provider: 'INTERVALS_ICU' } },
        create: {
            userId,
            provider: 'INTERVALS_ICU',
            externalAthleteId: verified.id,
            encryptedApiKey,
            autoPullActivities: true,
            autoPushWorkouts: true,
            lastSyncStatus: 'CONNECTED',
        },
        update: {
            externalAthleteId: verified.id,
            encryptedApiKey,
            autoPullActivities: true,
            lastSyncStatus: 'CONNECTED',
        },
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
}

export async function syncIntervalsForUser(userId: string, daysBack = 14): Promise<{
    activitiesImported: number;
    activitiesDeduplicated: number;
    wellnessSynced: number;
    pairedWorkouts: number;
}> {
    const conn = await prisma.syncConnection.findUnique({
        where: { userId_provider: { userId, provider: 'INTERVALS_ICU' } },
    });
    if (!conn || !conn.autoPullActivities || !conn.encryptedApiKey || !conn.externalAthleteId) {
        throw new Error('Intervals.icu connection is not configured.');
    }

    const athleteId = validateIntervalsAthleteId(conn.externalAthleteId);

    const boundedDays = Math.min(90, Math.max(1, Math.round(daysBack)));
    const newest = new Date().toISOString().slice(0, 10);
    const oldest = new Date(Date.now() - boundedDays * 86_400_000).toISOString().slice(0, 10);

    let activitiesImported = 0;
    let activitiesDeduplicated = 0;
    let wellnessSynced = 0;
    const pairable: PairableActivity[] = [];

    if (await healthDataConsentWithdrawn(userId)) {
        throw new Error('Health data consent is required for Intervals.icu sync.');
    }

    try {
        const apiKey = decryptToken(conn.encryptedApiKey);
        const authHeader = buildAuthHeader(apiKey);
        // 1. Pull activities
        const actUrl = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/activities?oldest=${oldest}&newest=${newest}`;
        const actRes = await safeFetch(actUrl, {
            method: 'GET',
            headers: { Authorization: buildAuthHeader(apiKey), Accept: 'application/json' },
            allowedUrls: INTERVALS_ALLOWED_URLS,
        });
        if (!actRes.ok) {
            throw new Error(`Intervals.icu activities fetch failed (HTTP ${actRes.status}).`);
        }
        const actList = await actRes.json();
        if (Array.isArray(actList)) {
            for (const raw of actList) {
                if (!raw || typeof raw !== 'object' || !raw.id || (!raw.start_date && !raw.start_date_utc && !raw.start_date_local)) continue;
                // Skip Strava-restricted stub placeholders returned by Intervals.icu without telemetry
                if (raw._note || (raw.source === 'STRAVA' && !raw.type && !raw.moving_time && !raw.distance)) {
                    continue;
                }
                const externalId = String(raw.id);
                // Prefer UTC start_date (Intervals.icu standard field) before falling back to local wall-clock
                const startDate = new Date(raw.start_date || raw.start_date_utc || raw.start_date_local);
                if (Number.isNaN(startDate.getTime())) continue;

                const { type, sportType } = mapIntervalsSport(raw.type);
                const distance = typeof raw.distance === 'number' && Number.isFinite(raw.distance) && raw.distance >= 0
                    ? raw.distance
                    : 0;
                const movingTime = typeof raw.moving_time === 'number' && Number.isFinite(raw.moving_time) && raw.moving_time >= 0
                    ? Math.round(raw.moving_time)
                    : 0;
                const elapsedTime = typeof raw.elapsed_time === 'number' && Number.isFinite(raw.elapsed_time) && raw.elapsed_time >= 0
                    ? Math.round(raw.elapsed_time)
                    : movingTime;
                if (movingTime <= 0 && distance <= 0) continue;

                const avgHr = typeof raw.average_heartrate === 'number' && Number.isFinite(raw.average_heartrate) && raw.average_heartrate > 0
                    ? raw.average_heartrate
                    : null;
                const maxHr = typeof raw.max_heartrate === 'number' && Number.isFinite(raw.max_heartrate) && raw.max_heartrate > 0
                    ? Math.round(raw.max_heartrate)
                    : null;
                const rawCadence = typeof raw.average_cadence === 'number' && Number.isFinite(raw.average_cadence) && raw.average_cadence > 0
                    ? raw.average_cadence
                    : null;
                const averageCadence = rawCadence !== null
                    ? ((type === 'RUN' || type === 'WALK' || type === 'HIKE') && rawCadence < 130 ? rawCadence * 2 : rawCadence)
                    : null;
                const trainingType =
                    type === 'RIDE' || type === 'VIRTUAL_RIDE' ? 'RIDE'
                        : type === 'SWIM' ? 'SWIM'
                            : type === 'WORKOUT' ? 'STRENGTH'
                                : type === 'RUN' ? 'EASY'
                                    : 'OTHER';

                try {
                    const txResult = await prisma.$transaction(async (tx) => {
                        await lockHealthDataUser(tx, userId);
                        await lockActivityImportUser(tx, userId);
                        if (await healthDataConsentWithdrawn(userId, tx)) {
                            return { kind: 'consent_withdrawn' as const };
                        }

                        const existingByExternal = await tx.activity.findUnique({
                            where: {
                                userId_source_externalId: {
                                    userId,
                                    source: 'INTERVALS_ICU',
                                    externalId,
                                },
                            },
                            select: { id: true },
                        });
                        if (existingByExternal) {
                            return { kind: 'deduplicated' as const };
                        }

                        const dup = await findDuplicateActivity(tx, {
                            userId,
                            type,
                            startDate,
                            movingTime,
                            distance,
                        });
                        if (dup) {
                            return { kind: 'deduplicated' as const };
                        }

                        const created = await tx.activity.create({
                            data: {
                                userId,
                                stravaId: null,
                                source: 'INTERVALS_ICU',
                                externalId,
                                name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 160) : `${sportType} (Intervals.icu)`,
                                type,
                                sportType,
                                startDate,
                                distance,
                                movingTime,
                                elapsedTime,
                                averageSpeed: movingTime > 0 ? distance / movingTime : 0,
                                averageHr: avgHr,
                                maxHr,
                                hasHeartrate: avgHr !== null,
                                averageCadence,
                                totalElevation: typeof raw.total_elevation_gain === 'number' && Number.isFinite(raw.total_elevation_gain) && raw.total_elevation_gain >= 0
                                    ? raw.total_elevation_gain
                                    : 0,
                                calories: typeof raw.calories === 'number' && Number.isFinite(raw.calories) && raw.calories >= 0
                                    ? Math.round(raw.calories)
                                    : null,
                                trimp: typeof raw.trimp === 'number' && Number.isFinite(raw.trimp) && raw.trimp >= 0
                                    ? raw.trimp
                                    : null,
                                averageWatts: typeof raw.icu_average_watts === 'number' && Number.isFinite(raw.icu_average_watts) && raw.icu_average_watts >= 0
                                    ? raw.icu_average_watts
                                    : null,
                                npWatts: typeof raw.icu_weighted_avg_watts === 'number' && Number.isFinite(raw.icu_weighted_avg_watts) && raw.icu_weighted_avg_watts >= 0
                                    ? raw.icu_weighted_avg_watts
                                    : null,
                                bikeTss: (type === 'RIDE' || type === 'VIRTUAL_RIDE') && typeof raw.icu_training_load === 'number' && Number.isFinite(raw.icu_training_load) && raw.icu_training_load >= 0
                                    ? raw.icu_training_load
                                    : null,
                                runningTss: type === 'RUN' && typeof raw.icu_training_load === 'number' && Number.isFinite(raw.icu_training_load) && raw.icu_training_load >= 0
                                    ? raw.icu_training_load
                                    : null,
                                actualRpe: typeof raw.icu_rpe === 'number' && Number.isFinite(raw.icu_rpe) && raw.icu_rpe >= 1 && raw.icu_rpe <= 10
                                    ? Math.round(raw.icu_rpe)
                                    : null,
                                trainingType,
                            },
                        });
                        return { kind: 'created' as const, created };
                    });

                    if (txResult.kind === 'consent_withdrawn') {
                        break;
                    }
                    if (txResult.kind === 'deduplicated') {
                        activitiesDeduplicated++;
                        continue;
                    }
                    pairable.push({
                        id: txResult.created.id,
                        type: txResult.created.type,
                        startDate: txResult.created.startDate,
                        distance: txResult.created.distance,
                        movingTime: txResult.created.movingTime,
                    });
                    activitiesImported++;
                } catch (createErr) {
                    if (createErr instanceof Prisma.PrismaClientKnownRequestError && createErr.code === 'P2002') {
                        activitiesDeduplicated++;
                        continue;
                    }
                    throw createErr;
                }
            }
        }

        // 2. Pull wellness (only if health data consent is not withdrawn)
        if (!(await healthDataConsentWithdrawn(userId))) {
            const wellUrl = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/wellness?oldest=${oldest}&newest=${newest}`;
            const wellRes = await safeFetch(wellUrl, {
                method: 'GET',
                headers: { Authorization: authHeader, Accept: 'application/json' },
                allowedUrls: INTERVALS_ALLOWED_URLS,
            });
            if (wellRes.ok) {
                const wellList = await wellRes.json();
                if (Array.isArray(wellList)) {
                    for (const row of wellList) {
                        if (!row || !isValidIsoDate(row.id)) continue;
                        const readiness = typeof row.readiness === 'number' && Number.isFinite(row.readiness) ? row.readiness : null;
                        const restingHr = typeof row.restingHR === 'number' && Number.isFinite(row.restingHR) && row.restingHR >= 30 && row.restingHR <= 140
                            ? Math.round(row.restingHR)
                            : null;
                        const hrv = typeof row.hrv === 'number' && Number.isFinite(row.hrv) && row.hrv >= 5 && row.hrv <= 300
                            ? Math.round(row.hrv * 10) / 10
                            : null;
                        const sleepSecs = typeof row.sleepSecs === 'number' && Number.isFinite(row.sleepSecs) && row.sleepSecs > 0 && row.sleepSecs <= 86400
                            ? row.sleepSecs
                            : null;
                        if (readiness === null && restingHr === null && hrv === null && sleepSecs === null) continue;

                        const date = parseDateOnly(row.id);
                        const score = readiness !== null
                            ? Math.min(100, Math.max(0, Math.round(readiness)))
                            : null;
                        const state = score !== null ? deriveReadinessState(score) : null;

                        const didWrite = await withReadinessWrite(userId, date, async (tx) => {
                            if (await healthDataConsentWithdrawn(userId, tx)) return false;
                            const existing = await tx.dailyReadinessRecord.findUnique({
                                where: { userId_date: { userId, date } },
                            });

                            // Persist biometrics (RHR/HRV/sleep) even when Intervals.icu omits composite readiness
                            const hasBiometrics = restingHr !== null || hrv !== null || sleepSecs !== null;
                            if (score === null && !hasBiometrics) {
                                return false;
                            }

                            const updatedAt = nextReadinessTimestamp(existing);
                            const mergedScores = {
                                ...readinessInputObject(existing?.componentScores),
                                ...(score !== null ? { intervalsReadiness: score, wearableBase: score } : {}),
                            };
                            const mergedSleep = sleepSecs !== null
                                ? { ...readinessInputObject(existing?.sleepJson ?? undefined), durationMinutes: Math.round(sleepSecs / 60), source: 'INTERVALS_ICU' }
                                : existing?.sleepJson ?? undefined;
                            const mergedHrv = hrv !== null
                                ? { ...readinessInputObject(existing?.hrvJson ?? undefined), rmssdMs: hrv, source: 'INTERVALS_ICU' }
                                : existing?.hrvJson ?? undefined;
                            const mergedRhr = restingHr !== null
                                ? { ...readinessInputObject(existing?.rhrJson ?? undefined), restingHrBpm: restingHr, source: 'INTERVALS_ICU' }
                                : existing?.rhrJson ?? undefined;

                            if (existing) {
                                await tx.dailyReadinessRecord.update({
                                    where: { userId_date: { userId, date } },
                                    data: {
                                        ...(score !== null && state !== null ? { compositeScore: score, state, componentScores: mergedScores } : {}),
                                        ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                                        ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                                        ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                                        ...(restingHr !== null ? { restingHr } : {}),
                                        syncedAt: updatedAt,
                                        updatedAt,
                                    },
                                });
                            } else {
                                // Never fabricate a composite readiness score when Intervals.icu didn't send one:
                                // store biometrics with state='unavailable' / confidence='unavailable'.
                                const hasScore = score !== null && state !== null;
                                await tx.dailyReadinessRecord.create({
                                    data: {
                                        userId,
                                        date,
                                        compositeScore: hasScore ? score : 0,
                                        state: hasScore ? state : 'unavailable',
                                        confidence: hasScore ? 'HIGH' : 'unavailable',
                                        componentScores: mergedScores,
                                        reasons: hasScore
                                            ? [`Synced from Intervals.icu wellness (${score}/100)`]
                                            : ['Synced biometrics from Intervals.icu wellness'],
                                        ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                                        ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                                        ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                                        ...(restingHr !== null ? { restingHr } : {}),
                                        ...(hasScore ? { computedAt: updatedAt } : {}),
                                        syncedAt: updatedAt,
                                        updatedAt,
                                    },
                                });
                            }
                            return true;
                        });
                        if (didWrite) wellnessSynced++;
                    }
                }
            }
        }

        const pairRes = pairable.length > 0
            ? await autoPairActivitiesToWorkouts(userId, pairable).catch(() => ({ pairedCount: 0, pairs: [] }))
            : { pairedCount: 0, pairs: [] };

        if (pairable.length > 0) {
            await updateFitnessCache(userId, pairable.map((a) => ({ startDate: a.startDate }))).catch(() => {});
        }
        if (pairable.length > 0 || wellnessSynced > 0) {
            await invalidateUserDashboardCache(userId).catch(() => {});
        }

        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: { lastSyncAt: new Date(), lastSyncStatus: 'OK' },
        });

        return {
            activitiesImported,
            activitiesDeduplicated,
            wellnessSynced,
            pairedWorkouts: pairRes.pairedCount,
        };
    } catch (err) {
        const safeMsg = err instanceof Error && err.message.startsWith('Intervals.icu')
            ? err.message.slice(0, 160)
            : 'Sync failed';
        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: { lastSyncAt: new Date(), lastSyncStatus: `ERROR: ${safeMsg}` },
        }).catch(() => {});
        throw err;
    }
}

function getTodayIsoInTimeZone(timeZone?: string | null): string {
    const tz = timeZone && timeZone.trim() ? timeZone.trim() : 'UTC';
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).formatToParts(new Date());
        const year = parts.find((part) => part.type === 'year')?.value;
        const month = parts.find((part) => part.type === 'month')?.value;
        const day = parts.find((part) => part.type === 'day')?.value;
        if (year && month && day) {
            const iso = `${year}-${month}-${day}`;
            if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
                return iso;
            }
        }
    } catch {
        // Fall through to UTC date
    }
    return new Date().toISOString().slice(0, 10);
}

export async function updateIntervalsConnectionSettings(
    userId: string,
    settings: { autoPushWorkouts?: boolean; autoPullActivities?: boolean }
) {
    const existing = await prisma.syncConnection.findUnique({
        where: { userId_provider: { userId, provider: 'INTERVALS_ICU' } },
        select: { id: true, encryptedApiKey: true, externalAthleteId: true },
    });
    if (!existing || !existing.encryptedApiKey || !existing.externalAthleteId) {
        throw new Error('Intervals.icu connection is not configured.');
    }

    return prisma.syncConnection.update({
        where: { id: existing.id },
        data: {
            ...(settings.autoPushWorkouts !== undefined ? { autoPushWorkouts: settings.autoPushWorkouts } : {}),
            ...(settings.autoPullActivities !== undefined ? { autoPullActivities: settings.autoPullActivities } : {}),
        },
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
}

interface PushableWorkout {
    id: string;
    description: string;
    customName?: string | null;
    workoutType: string;
    sport: string | null;
    scheduledDate: Date;
    scheduledDateLocal: Date | null;
    targetDuration: number | null;
    targetDistance?: number | null;
    structuredSteps: unknown;
}

/**
 * Resolves the athlete's real Analytics training paces (same VDOT pipeline as Dashboard/Analytics:
 * 90-day bestEffortVdot with vdotCorrectionFactor -> autoRevolvingVo2max -> active goal currentVdot).
 * Returns null gracefully if no running data / VDOT is available.
 */
async function resolveAthleteTrainingPaces(userId: string): Promise<TrainingPaces | null> {
    try {
        const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
        const [user, runs, activeGoal] = await Promise.all([
            prisma.user?.findUnique
                ? prisma.user.findUnique({
                      where: { id: userId },
                      select: { vdotCorrectionFactor: true, autoRevolvingVo2max: true },
                  })
                : Promise.resolve(null),
            prisma.activity?.findMany
                ? prisma.activity.findMany({
                      where: { userId, type: 'RUN', startDate: { gte: ninetyDaysAgo } },
                      select: { distance: true, movingTime: true, startDate: true, type: true },
                      orderBy: { startDate: 'desc' },
                      take: 250,
                  })
                : Promise.resolve([]),
            prisma.goal?.findFirst
                ? prisma.goal.findFirst({
                      where: { userId, isActive: true, deletedAt: null },
                      select: { currentVdot: true },
                  })
                : Promise.resolve(null),
        ]);

        const correction = user?.vdotCorrectionFactor || 1.0;
        const computed = Array.isArray(runs) && runs.length > 0 ? bestEffortVdot(runs as any, correction) : 0;
        const vdot =
            computed > 0
                ? computed
                : user?.autoRevolvingVo2max && user.autoRevolvingVo2max > 0
                  ? user.autoRevolvingVo2max
                  : activeGoal?.currentVdot && activeGoal.currentVdot > 0
                    ? activeGoal.currentVdot
                    : 0;
        return Number.isFinite(vdot) && vdot > 0 ? calculateTrainingPaces(vdot) : null;
    } catch {
        return null;
    }
}

const DEFAULT_RUN_PACE_ZONES = [77.5, 87.7, 94.3, 100.0, 103.4, 111.5, 999.0];
const DEFAULT_RUN_PACE_ZONE_NAMES = ['Zone 1', 'Zone 2', 'Zone 3', 'Zone 4', 'Zone 5a', 'Zone 5b', 'Zone 5c'];

/**
 * Best-effort auto-provisioning of Intervals.icu Run pace settings (`threshold_pace`,
 * `pace_units`, `pace_zones`, and `workout_order`) when missing or defaulted to POWER
 * without a running FTP. Intervals.icu's Huawei Health exporter rejects pace-targeted
 * Run workouts with "Workout has no suitable steps" unless Run pace zones are configured.
 * Never overwrites user-configured zones or thresholds.
 */
export async function ensureIntervalsRunPaceSettings(
    athleteId: string,
    authHeader: string,
    trainingPaces?: TrainingPaces | null
): Promise<boolean> {
    try {
        const getUrl = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/sport-settings/Run`;
        const getRes = await safeFetch(getUrl, {
            method: 'GET',
            headers: { Authorization: authHeader, Accept: 'application/json' },
            allowedUrls: INTERVALS_ALLOWED_URLS,
        });
        if (!getRes.ok) {
            await getRes.body?.cancel().catch(() => {});
            return false;
        }
        const current = (await getRes.json().catch(() => null)) as {
            threshold_pace?: number | null;
            pace_units?: string | null;
            pace_zones?: number[] | null;
            pace_zone_names?: string[] | null;
            ftp?: number | null;
            workout_order?: string | null;
        } | null;
        if (!current || typeof current !== 'object') return false;

        const patch: Record<string, unknown> = {};
        if (!current.threshold_pace || current.threshold_pace <= 0) {
            const thresholdSecPerKm =
                trainingPaces?.threshold && trainingPaces.threshold > 0 ? trainingPaces.threshold : 300;
            patch.threshold_pace = Number((1000 / thresholdSecPerKm).toFixed(4));
        }
        if (!current.pace_units || current.pace_units === 'NONE') {
            patch.pace_units = 'MINS_KM';
        }
        if (!Array.isArray(current.pace_zones) || current.pace_zones.length < 5) {
            patch.pace_zones = DEFAULT_RUN_PACE_ZONES;
            if (!Array.isArray(current.pace_zone_names) || current.pace_zone_names.length < 5) {
                patch.pace_zone_names = DEFAULT_RUN_PACE_ZONE_NAMES;
            }
        }
        const hasRunFtp = typeof current.ftp === 'number' && current.ftp > 0;
        const order = current.workout_order ?? '';
        if (!hasRunFtp && (!order || order.startsWith('POWER_'))) {
            patch.workout_order = 'PACE_HR_POWER';
        }

        if (Object.keys(patch).length === 0) return false;

        const putUrl = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/sport-settings/Run?recalcHrZones=false`;
        const putRes = await safeFetch(putUrl, {
            method: 'PUT',
            headers: {
                Authorization: authHeader,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify(patch),
            allowedUrls: INTERVALS_ALLOWED_URLS,
        });
        await putRes.body?.cancel().catch(() => {});
        return putRes.ok;
    } catch {
        return false;
    }
}

export function buildIntervalsEventPayload(
    workout: PushableWorkout,
    trainingPaces?: TrainingPaces | null
) {
    const dateIso = workout.scheduledDateLocal
        ? workout.scheduledDateLocal.toISOString().slice(0, 10)
        : workout.scheduledDate.toISOString().slice(0, 10);
    const resolvedSport = resolveWorkoutSport(workout.workoutType, workout.sport);
    const type = resolvedSport === 'BIKE'
        ? 'Ride'
        : resolvedSport === 'SWIM'
            ? 'Swim'
            : resolvedSport === 'STRENGTH'
                ? 'WeightTraining'
                : 'Run';

    const title = (workout.customName?.trim() || workout.description || workout.workoutType || 'Workout')
        .trim()
        .slice(0, 120);

    const target = resolveIntervalsEventTarget(workout);

    return {
        category: 'WORKOUT' as const,
        start_date_local: `${dateIso}T07:00:00`,
        type,
        name: title,
        description: formatWorkoutForIntervals(workout, { trainingPaces }),
        ...(target ? { target } : {}),
        external_id: `runflow-${workout.id}`,
    };
}

export async function pushWorkoutToIntervals(userId: string, workoutId: string): Promise<{
    externalEventId: string | null;
    pushed: number;
    updated: number;
    alreadyPushed: boolean;
    failed: number;
    total: number;
    daysAhead: number;
}> {
    const conn = await prisma.syncConnection.findUnique({
        where: { userId_provider: { userId, provider: 'INTERVALS_ICU' } },
    });
    if (!conn || !conn.encryptedApiKey || !conn.externalAthleteId) {
        throw new Error('Intervals.icu connection is not configured.');
    }

    const workout = await prisma.workout.findFirst({
        where: { id: workoutId, goal: { userId, deletedAt: null } },
        select: {
            id: true,
            description: true,
            customName: true,
            workoutType: true,
            sport: true,
            scheduledDate: true,
            scheduledDateLocal: true,
            targetDuration: true,
            targetDistance: true,
            structuredSteps: true,
        },
    });
    if (!workout) {
        throw new Error('Workout not found.');
    }

    const athleteId = validateIntervalsAthleteId(conn.externalAthleteId);
    const apiKey = decryptToken(conn.encryptedApiKey);
    const authHeader = buildAuthHeader(apiKey);
    const trainingPaces = await resolveAthleteTrainingPaces(userId);
    const payload = buildIntervalsEventPayload(workout, trainingPaces);
    if (payload.type === 'Run' && payload.target === 'PACE') {
        await ensureIntervalsRunPaceSettings(athleteId, authHeader, trainingPaces);
    }
    const dateIso = payload.start_date_local.slice(0, 10);

    // Best-effort check whether this workout already exists on Intervals.icu so the UI
    // can distinguish a fresh push from an update of an already-pushed workout.
    let alreadyPushed = false;
    try {
        const existingRes = await safeFetch(
            `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/events?oldest=${dateIso}&newest=${dateIso}`,
            {
                method: 'GET',
                headers: {
                    Authorization: authHeader,
                    Accept: 'application/json',
                },
                allowedUrls: INTERVALS_ALLOWED_URLS,
            }
        );
        if (existingRes.ok) {
            const existingEvents = await existingRes.json().catch(() => []);
            if (Array.isArray(existingEvents)) {
                alreadyPushed = existingEvents.some(
                    (ev) => ev && typeof ev === 'object' && (ev as { external_id?: unknown }).external_id === payload.external_id
                );
            }
        } else {
            await existingRes.body?.cancel().catch(() => {});
        }
    } catch {
        // Non-fatal: proceed with upsert even if existence check fails
    }

    const res = await safeFetch(`${INTERVALS_BASE}/api/v1/athlete/${athleteId}/events?upsert=true`, {
        method: 'POST',
        headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
            Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        allowedUrls: INTERVALS_ALLOWED_URLS,
    });
    if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`Intervals.icu workout push failed (HTTP ${res.status}).`);
    }
    const created = await res.json().catch(() => ({}));
    return {
        externalEventId: created?.id ? String(created.id) : null,
        pushed: 1,
        updated: alreadyPushed ? 1 : 0,
        alreadyPushed,
        failed: 0,
        total: 1,
        daysAhead: 1,
    };
}

export async function pushUpcomingWorkoutsToIntervals(
    userId: string,
    daysAhead = 14,
    options?: { requireAutoPush?: boolean }
): Promise<{ pushed: number; failed: number; total: number; daysAhead: number; pushedWorkoutIds: string[] }> {
    const conn = await prisma.syncConnection.findUnique({
        where: { userId_provider: { userId, provider: 'INTERVALS_ICU' } },
    });
    if (
        !conn ||
        !conn.encryptedApiKey ||
        !conn.externalAthleteId ||
        (options?.requireAutoPush && !conn.autoPushWorkouts)
    ) {
        throw new Error('Intervals.icu connection is not configured.');
    }

    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { trainingTimezone: true },
    });

    const boundedDays = Math.min(60, Math.max(1, Math.round(daysAhead)));
    const todayIso = getTodayIsoInTimeZone(user?.trainingTimezone);
    const startUtc = new Date(`${todayIso}T00:00:00.000Z`);
    const endUtc = new Date(startUtc.getTime() + boundedDays * 86_400_000 - 1);

    const workouts = await prisma.workout.findMany({
        where: {
            goal: { userId, isActive: true, deletedAt: null },
            isCompleted: false,
            workoutType: { not: 'REST' },
            OR: [
                { scheduledDateLocal: { gte: startUtc, lte: endUtc } },
                { scheduledDateLocal: null, scheduledDate: { gte: startUtc, lte: endUtc } },
            ],
        },
        select: {
            id: true,
            description: true,
            customName: true,
            workoutType: true,
            sport: true,
            scheduledDate: true,
            scheduledDateLocal: true,
            targetDuration: true,
            targetDistance: true,
            structuredSteps: true,
        },
        orderBy: { scheduledDate: 'asc' },
        take: 60,
    });

    if (workouts.length === 0) {
        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: { lastSyncAt: new Date(), lastSyncStatus: 'OK' },
        });
        return { pushed: 0, failed: 0, total: 0, daysAhead: boundedDays, pushedWorkoutIds: [] };
    }

    const athleteId = validateIntervalsAthleteId(conn.externalAthleteId);
    const apiKey = decryptToken(conn.encryptedApiKey);
    const endpoint = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/events/bulk?upsert=true`;
    const trainingPaces = await resolveAthleteTrainingPaces(userId);
    const payloads = workouts.map((w) => buildIntervalsEventPayload(w, trainingPaces));
    if (payloads.some((p) => p.type === 'Run' && p.target === 'PACE')) {
        await ensureIntervalsRunPaceSettings(athleteId, buildAuthHeader(apiKey), trainingPaces);
    }

    try {
        const res = await safeFetch(endpoint, {
            method: 'POST',
            headers: {
                Authorization: buildAuthHeader(apiKey),
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify(payloads),
            allowedUrls: INTERVALS_ALLOWED_URLS,
        });
        if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            const safeMsg = `Intervals.icu workout push failed (HTTP ${res.status}).`;
            await prisma.syncConnection.update({
                where: { id: conn.id },
                data: { lastSyncAt: new Date(), lastSyncStatus: `ERROR: ${safeMsg}` },
            }).catch(() => {});
            throw new Error(safeMsg);
        }
        const created = await res.json().catch(() => []);
        const pushed = Array.isArray(created) ? created.length : workouts.length;
        const failed = Math.max(0, workouts.length - pushed);

        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: {
                lastSyncAt: new Date(),
                lastSyncStatus: failed > 0 ? `ERROR: Pushed ${pushed}/${workouts.length} workouts (${failed} failed)` : 'OK',
            },
        });

        const pushedWorkoutIds = Array.isArray(created)
            ? created
                .map((ev) => (ev && typeof ev === 'object' ? (ev as { external_id?: unknown }).external_id : null))
                .filter((ext): ext is string => typeof ext === 'string' && ext.startsWith('runflow-'))
                .map((ext) => ext.slice('runflow-'.length))
            : [];
        return {
            pushed,
            failed,
            total: workouts.length,
            daysAhead: boundedDays,
            pushedWorkoutIds: pushedWorkoutIds.length > 0 ? pushedWorkoutIds : (pushed > 0 ? workouts.map((w) => w.id) : []),
        };
    } catch (err) {
        if (err instanceof Error && err.message.startsWith('Intervals.icu')) {
            throw err;
        }
        const safeMsg = 'Intervals.icu workout push failed.';
        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: { lastSyncAt: new Date(), lastSyncStatus: `ERROR: ${safeMsg}` },
        }).catch(() => {});
        throw new Error(safeMsg);
    }
}

const DEFAULT_AUTO_PUSH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

export async function runScheduledIntervalsAutoPush(options?: {
    daysAhead?: number;
    minIntervalMs?: number;
    force?: boolean;
}): Promise<{ processed: number; pushedWorkouts: number; failedUsers: number }> {
    const daysAhead = options?.daysAhead ?? 14;
    const minIntervalMs = options?.minIntervalMs ?? DEFAULT_AUTO_PUSH_INTERVAL_MS;
    const cutoff = new Date(Date.now() - minIntervalMs);

    const connections = await prisma.syncConnection.findMany({
        where: {
            provider: 'INTERVALS_ICU',
            autoPushWorkouts: true,
            encryptedApiKey: { not: null },
            externalAthleteId: { not: null },
            ...(options?.force
                ? {}
                : {
                    OR: [
                        { lastSyncAt: null },
                        { lastSyncAt: { lt: cutoff } },
                    ],
                }),
        },
        select: { userId: true },
        orderBy: [{ lastSyncAt: { sort: 'asc', nulls: 'first' } }],
        take: 10,
    });

    let processed = 0;
    let pushedWorkouts = 0;
    let failedUsers = 0;

    for (const conn of connections) {
        try {
            const res = await pushUpcomingWorkoutsToIntervals(conn.userId, daysAhead, { requireAutoPush: true });
            processed++;
            pushedWorkouts += res.pushed;
        } catch (err) {
            failedUsers++;
            console.error(`Scheduled Intervals.icu auto-push failed for user ${conn.userId}:`, err);
        }
    }

    return { processed, pushedWorkouts, failedUsers };
}
export async function runScheduledIntervalsSync(options?: {
    daysBack?: number;
    daysAhead?: number;
    minIntervalMs?: number;
    force?: boolean;
}): Promise<{
    processed: number;
    activitiesImported: number;
    wellnessSynced: number;
    pairedWorkouts: number;
    pushedWorkouts: number;
    failedPulls: number;
    failedPushes: number;
    failedUsers: number;
}> {
    const daysBack = options?.daysBack ?? 14;
    const daysAhead = options?.daysAhead ?? 14;
    const minIntervalMs = options?.minIntervalMs ?? DEFAULT_AUTO_PUSH_INTERVAL_MS;
    const cutoff = new Date(Date.now() - minIntervalMs);

    // Single query covering both pull and push so shared lastSyncAt does not throttle the second pass
    const connections = await prisma.syncConnection.findMany({
        where: {
            provider: 'INTERVALS_ICU',
            encryptedApiKey: { not: null },
            externalAthleteId: { not: null },
            AND: [
                {
                    OR: [
                        { autoPullActivities: true },
                        { autoPushWorkouts: true },
                    ],
                },
                ...(options?.force
                    ? []
                    : [
                        {
                            OR: [
                                { lastSyncAt: null },
                                { lastSyncAt: { lt: cutoff } },
                            ],
                        },
                    ]),
            ],
        },
        select: {
            userId: true,
            autoPullActivities: true,
            autoPushWorkouts: true,
        },
        orderBy: [{ lastSyncAt: { sort: 'asc', nulls: 'first' } }],
        take: 10,
    });

    let processed = 0;
    let activitiesImported = 0;
    let wellnessSynced = 0;
    let pairedWorkouts = 0;
    let pushedWorkouts = 0;
    let failedPulls = 0;
    let failedPushes = 0;
    let failedUsers = 0;

    for (const conn of connections) {
        let userSucceeded = false;
        let userFailed = false;

        if (conn.autoPullActivities) {
            try {
                const pullRes = await syncIntervalsForUser(conn.userId, daysBack);
                activitiesImported += pullRes.activitiesImported;
                wellnessSynced += pullRes.wellnessSynced;
                pairedWorkouts += pullRes.pairedWorkouts;
                userSucceeded = true;
            } catch (err) {
                failedPulls++;
                userFailed = true;
                console.error(`Scheduled Intervals.icu pull failed for user ${conn.userId}:`, err);
            }
        }

        if (conn.autoPushWorkouts) {
            try {
                const pushRes = await pushUpcomingWorkoutsToIntervals(conn.userId, daysAhead, { requireAutoPush: true });
                pushedWorkouts += pushRes.pushed;
                userSucceeded = true;
            } catch (err) {
                failedPushes++;
                userFailed = true;
                console.error(`Scheduled Intervals.icu push failed for user ${conn.userId}:`, err);
            }
        }

        if (userSucceeded) processed++;
        if (userFailed) failedUsers++;
    }

    return {
        processed,
        activitiesImported,
        wellnessSynced,
        pairedWorkouts,
        pushedWorkouts,
        failedPulls,
        failedPushes,
        failedUsers,
    };
}
