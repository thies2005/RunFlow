import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { safeFetch } from '@/lib/ai/safeFetch';
import { decryptToken, encryptToken } from '@/lib/crypto';
import { findDuplicateActivity, lockActivityImportUser } from '@/lib/activities/dedupe';
import { autoPairActivitiesToWorkouts, type PairableActivity } from '@/lib/plans/autoPair';
import { resolveWorkoutSport } from '@/lib/plans/structured';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';
import { lockHealthDataUser, withReadinessWrite, nextReadinessTimestamp, readinessInputObject, biometricPatch, biometricValue } from '@/lib/readiness/write';
import { parseDateOnly, isValidIsoDate, deriveReadinessState } from '@/lib/readiness/serialization';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { bestEffortVdot } from '@/lib/metrics/effectiveVdot';
import { calculateTrainingPaces, type TrainingPaces } from '@/lib/metrics/vdot';
import {
    type ExportWorkout,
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
            lastSyncAt: null,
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

    const user = prisma.user?.findUnique
        ? await prisma.user.findUnique({
              where: { id: userId },
              select: { trainingTimezone: true },
          })
        : null;

    const boundedDays = Math.min(90, Math.max(1, Math.round(daysBack)));
    const newest = getTodayIsoInTimeZone(user?.trainingTimezone);
    const oldest = new Date(Date.parse(`${newest}T00:00:00.000Z`) - boundedDays * 86_400_000).toISOString().slice(0, 10);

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
                const timing = intervalsActivityTiming(raw, user?.trainingTimezone);
                if (!timing) continue;
                const { startDate, movingTime, elapsedTime } = timing;
                const { type, sportType } = mapIntervalsSport(raw.type);
                const distance = typeof raw.distance === 'number' && Number.isFinite(raw.distance) && raw.distance >= 0
                    ? raw.distance
                    : 0;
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

        // A retry skips already imported IDs. Finalize them before the independent wellness request.
        const pairRes = pairable.length > 0
            ? await autoPairActivitiesToWorkouts(userId, pairable).catch(() => ({ pairedCount: 0, pairs: [] }))
            : { pairedCount: 0, pairs: [] };

        if (pairable.length > 0) {
            await updateFitnessCache(userId, pairable.map((a) => ({ startDate: a.startDate }))).catch(() => {});
            await invalidateUserDashboardCache(userId).catch(() => {});
        }

        // 2. Pull wellness (only if health data consent is not withdrawn)
        if (!(await healthDataConsentWithdrawn(userId))) {
            const wellUrl = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/wellness?oldest=${oldest}&newest=${newest}`;
            const wellRes = await safeFetch(wellUrl, {
                method: 'GET',
                headers: { Authorization: authHeader, Accept: 'application/json' },
                allowedUrls: INTERVALS_ALLOWED_URLS,
            });
            if (!wellRes.ok) {
                await wellRes.body?.cancel().catch(() => {});
                throw new Error(`Intervals.icu wellness fetch failed (HTTP ${wellRes.status}).`);
            } else {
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

                            const mergedSleep = biometricPatch(existing?.sleepJson, 'totalDurationMinutes',
                                sleepSecs === null ? undefined : Math.round(sleepSecs / 60), 'INTERVALS_ICU');
                            const mergedHrv = biometricPatch(existing?.hrvJson, 'todayHrv', hrv ?? undefined, 'INTERVALS_ICU');
                            const mergedRhr = biometricPatch(existing?.rhrJson, 'todayRhr', restingHr ?? undefined, 'INTERVALS_ICU');
                            const previousScores = readinessInputObject(existing?.componentScores);
                            const isForeignBiometric = (raw: Prisma.JsonValue | undefined, key: 'totalDurationMinutes' | 'todayHrv' | 'todayRhr') => {
                                const g = readinessInputObject(raw);
                                return g.source !== 'INTERVALS_ICU' && (g.source != null || biometricValue(g, key) !== undefined ||
                                    (key === 'totalDurationMinutes' && ['deepMinutes', 'lightMinutes', 'remMinutes'].some(k => k in g)));
                            };
                            const hasForeignBiometrics = existing != null && (
                                isForeignBiometric(existing.sleepJson, 'totalDurationMinutes') ||
                                isForeignBiometric(existing.hrvJson, 'todayHrv') ||
                                isForeignBiometric(existing.rhrJson, 'todayRhr')
                            );
                            const hasSubjective = Object.keys(readinessInputObject(existing?.subjectiveJson)).length > 0;
                            if (existing && !mergedSleep && !mergedHrv && !mergedRhr &&
                                (hasForeignBiometrics || score === null || previousScores.intervalsReadiness === score)) return false;

                            const updatedAt = nextReadinessTimestamp(existing);
                            const mergedScores = score === null ? {} : { intervalsReadiness: score, wearableBase: score };
                            if (existing) {
                                let scoreUpdate: {
                                    compositeScore: number;
                                    state: string;
                                    confidence: string;
                                    componentScores: Prisma.InputJsonObject;
                                    reasons: string[];
                                    computedAt: Date | null;
                                };
                                if (hasForeignBiometrics) {
                                    // Foreign biometrics exist; invalidate stale score instead of clobbering with raw Intervals score.
                                    scoreUpdate = {
                                        compositeScore: 0,
                                        state: 'unavailable',
                                        confidence: 'unavailable',
                                        componentScores: {},
                                        reasons: [],
                                        computedAt: null,
                                    };
                                } else if (hasSubjective && typeof previousScores.subjective === 'number') {
                                    if (score !== null) {
                                        const blended = Math.round(score * 0.6 + previousScores.subjective * 0.4);
                                        const blendedState = deriveReadinessState(blended);
                                        scoreUpdate = {
                                            compositeScore: blended,
                                            state: blendedState,
                                            confidence: 'full',
                                            componentScores: { ...previousScores, intervalsReadiness: score, wearableBase: score },
                                            reasons: [`Morning check-in readiness: ${blended}/100 (${blendedState})`],
                                            computedAt: updatedAt,
                                        };
                                    } else {
                                        const subjOnly = Math.round(previousScores.subjective);
                                        const subjState = deriveReadinessState(subjOnly);
                                        const nextScores = { ...previousScores };
                                        delete nextScores.intervalsReadiness;
                                        delete nextScores.wearableBase;
                                        scoreUpdate = {
                                            compositeScore: subjOnly,
                                            state: subjState,
                                            confidence: 'estimated',
                                            componentScores: nextScores,
                                            reasons: [`Morning check-in readiness: ${subjOnly}/100 (${subjState})`],
                                            computedAt: updatedAt,
                                        };
                                    }
                                } else {
                                    scoreUpdate = {
                                        compositeScore: score ?? 0,
                                        state: state ?? 'unavailable',
                                        confidence: score === null ? 'unavailable' : 'full',
                                        componentScores: mergedScores,
                                        reasons: score === null ? [] : [`Synced from Intervals.icu wellness (${score}/100)`],
                                        computedAt: score === null ? null : updatedAt,
                                    };
                                }
                                await tx.dailyReadinessRecord.update({
                                    where: { userId_date: { userId, date } },
                                    data: {
                                        ...scoreUpdate,
                                        ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                                        ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                                        ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                                        ...(mergedRhr ? { restingHr } : {}),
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
                                        confidence: hasScore ? 'full' : 'unavailable',
                                        componentScores: mergedScores,
                                        reasons: hasScore
                                            ? [`Synced from Intervals.icu wellness (${score}/100)`]
                                            : ['Synced biometrics from Intervals.icu wellness'],
                                        ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                                        ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                                        ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                                        ...(mergedRhr ? { restingHr } : {}),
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

        if (wellnessSynced > 0) await invalidateUserDashboardCache(userId).catch(() => {});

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

// Java LocalDateTime.atZone chooses the earlier offset in an overlap and advances through gaps.
function localInstant(wall: number, zone: string): number {
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
    function offset(at: number) {
        const name = formatter.formatToParts(at).find(p => p.type === 'timeZoneName')?.value;
        const match = name?.match(/^GMT([+-])(\d\d):(\d\d)$/);
        return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * 60000 : 0;
    }
    const earlier = offset(wall - 86400000);
    const candidate = wall - earlier;
    const actual = offset(candidate);
    if (actual === earlier) return candidate;
    const adjusted = wall - actual;
    return offset(adjusted) === actual ? adjusted : candidate;
}

export function intervalsActivityTiming(raw: Record<string, unknown>, trainingZone?: string | null) {
    for (const [index, value] of [raw.start_date, raw.start_date_utc, raw.start_date_local].entries()) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) continue;
        const absolute = /(?:Z|[+-]\d\d:\d\d)$/i.test(value);
        let epoch = Date.parse(absolute ? value : value + 'Z');
        if (!Number.isFinite(epoch)) continue;
        if (!absolute && index === 2) {
            for (const zone of [raw.timezone, trainingZone]) {
                if (typeof zone !== 'string' || !zone.trim()) continue;
                try {
                    epoch = localInstant(epoch, zone.trim());
                    break;
                } catch { /* Invalid provider or profile zone. Fall back to UTC. */ }
            }
        }
        const seconds = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
        const movingTime = seconds(raw.moving_time) ?? seconds(raw.elapsed_time) ?? 0;
        return { startDate: new Date(epoch), movingTime, elapsedTime: seconds(raw.elapsed_time) ?? movingTime };
    }
    return null;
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

const pushableWorkoutSelect = {
    id: true, description: true, customName: true, workoutType: true, sport: true,
    scheduledDate: true, scheduledDateLocal: true, structuredSteps: true,
    targetDuration: true, targetDistance: true, targetPace: true,
    targetPaceMinSecondsPerKm: true, targetPaceMaxSecondsPerKm: true, targetPaceZoneLabel: true,
    targetHrZone: true, targetHrZoneLabel: true, targetHrMinBpm: true, targetHrMaxBpm: true,
    targetPowerWatts: true, targetPowerMinWatts: true, targetPowerMaxWatts: true, targetPowerZone: true,
    targetFtpPercent: true, targetCadenceRpm: true, targetRpe: true,
} as const;

interface PushableWorkout extends ExportWorkout {
    id: string;
    description: string;
    customName?: string | null;
    scheduledDate: Date;
    scheduledDateLocal: Date | null;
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
 * Auto-provisioning of Intervals.icu Run pace settings (`threshold_pace`,
 * `pace_units`, `pace_zones`, and `workout_order`) when missing. Intervals.icu's Huawei Health exporter rejects pace-targeted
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
            throw new Error(`Intervals.icu Run pace settings fetch failed (HTTP ${getRes.status}).`);
        }
        const current = (await getRes.json().catch(() => null)) as {
            threshold_pace?: number | null;
            pace_units?: string | null;
            pace_zones?: number[] | null;
            pace_zone_names?: string[] | null;
            ftp?: number | null;
            workout_order?: string | null;
        } | null;
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
            throw new Error('Intervals.icu Run pace settings response was invalid.');
        }

        const patch: Record<string, unknown> = {};
        if (!current.threshold_pace || current.threshold_pace <= 0) {
            const thresholdSecPerKm =
                trainingPaces?.threshold && trainingPaces.threshold > 0 ? trainingPaces.threshold : 300;
            patch.threshold_pace = Number((1000 / thresholdSecPerKm).toFixed(4));
        }
        if (!current.pace_units || current.pace_units === 'NONE') {
            patch.pace_units = 'MINS_KM';
        }
        if (current.pace_zones == null || current.pace_zones.length === 0) {
            patch.pace_zones = DEFAULT_RUN_PACE_ZONES;
            if (current.pace_zone_names == null || current.pace_zone_names.length === 0) {
                patch.pace_zone_names = DEFAULT_RUN_PACE_ZONE_NAMES;
            }
        }
        const hasRunFtp = typeof current.ftp === 'number' && current.ftp > 0;
        const order = current.workout_order ?? '';
        if (!hasRunFtp && !order) {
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
        if (!putRes.ok) {
            throw new Error(`Intervals.icu Run pace settings update failed (HTTP ${putRes.status}).`);
        }
        return true;
    } catch (err) {
        if (err instanceof Error && err.message.startsWith('Intervals.icu Run pace settings')) throw err;
        throw new Error('Intervals.icu Run pace settings unavailable. Push deferred.');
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

export class IntervalsScheduleConflict extends Error {
    constructor() { super('The RunFlow schedule changed. Sync before pushing to Intervals.icu.'); }
}

export async function pushWorkoutToIntervals(userId: string, workoutId: string, expectedRevision?: number): Promise<{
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
        where: { id: workoutId, revision: expectedRevision, goal: { userId, deletedAt: null } },
        select: pushableWorkoutSelect,
    });
    if (!workout) {
        if (expectedRevision !== undefined) throw new IntervalsScheduleConflict();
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
    const created = await res.json().catch(() => null);
    const validId = typeof created?.id === 'string' ? created.id.trim().length > 0
        : Number.isSafeInteger(created?.id) && created.id > 0;
    if (!validId || (created.external_id !== undefined && created.external_id !== payload.external_id)) {
        throw new Error('Intervals.icu did not confirm the requested workout.');
    }
    return {
        externalEventId: String(created.id),
        pushed: 1,
        updated: alreadyPushed ? 1 : 0,
        alreadyPushed,
        failed: 0,
        total: 1,
        daysAhead: 1,
    };
}

const MAX_STALE_EVENT_DELETIONS = 50;
const PUSH_BATCH_SIZE = 60;

async function cleanupStaleIntervalsEvents(
    athleteId: string,
    authHeader: string,
    oldestIso: string,
    newestIso: string,
    activeExternalIds: Set<string>,
    userId: string,
    goalId?: string,
): Promise<number> {
    try {
        const listRes = await safeFetch(
            `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/events?oldest=${oldestIso}&newest=${newestIso}`,
            {
                headers: { Authorization: authHeader, Accept: 'application/json' },
                allowedUrls: INTERVALS_ALLOWED_URLS,
            },
        );
        if (!listRes?.ok) {
            await listRes?.body?.cancel().catch(() => {});
            return 0;
        }
        const events: unknown = await listRes.json().catch(() => null);
        if (!Array.isArray(events)) return 0;

        const candidates = events
            .filter((ev): ev is { id: string | number; external_id: string } => {
                if (!ev || typeof ev !== 'object') return false;
                const rec = ev as { id?: unknown; external_id?: unknown };
                const validId = typeof rec.id === 'number' || (typeof rec.id === 'string' && rec.id.trim().length > 0);
                return validId &&
                    typeof rec.external_id === 'string' &&
                    rec.external_id.startsWith('runflow-') &&
                    !activeExternalIds.has(rec.external_id);
            });
        if (!candidates.length) return 0;

        // DIRECT clients and other accounts use the same prefix. Require a
        // current, owned row that positively establishes the event is stale.
        const staleRows = await prisma.workout.findMany({
            where: {
                id: { in: candidates.map(ev => ev.external_id.slice('runflow-'.length)) },
                goal: { userId, id: goalId },
                OR: [
                    { isCompleted: true }, { workoutType: 'REST' },
                    { goal: { isActive: false } }, { goal: { deletedAt: { not: null } } },
                ],
            },
            select: { id: true },
        });
        const staleIds = new Set(staleRows.map(row => `runflow-${row.id}`));
        const stale = candidates.filter(ev => staleIds.has(ev.external_id)).slice(0, MAX_STALE_EVENT_DELETIONS);

        let cleanedUp = 0;
        for (const ev of stale) {
            try {
                const delRes = await safeFetch(
                    `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/events/${encodeURIComponent(String(ev.id))}`,
                    {
                        method: 'DELETE',
                        headers: { Authorization: authHeader, Accept: 'application/json' },
                        allowedUrls: INTERVALS_ALLOWED_URLS,
                    },
                );
                if (delRes?.ok) {
                    cleanedUp++;
                }
                await delRes?.body?.cancel().catch(() => {});
            } catch {
                // Best-effort per-event cleanup
            }
        }
        return cleanedUp;
    } catch {
        return 0;
    }
}

export async function pushUpcomingWorkoutsToIntervals(
    userId: string,
    daysAhead = 14,
    options?: { requireAutoPush?: boolean; pullFailure?: string; goalId?: string; expectedPlanRevision?: number }
): Promise<{ pushed: number; failed: number; total: number; daysAhead: number; pushedWorkoutIds: string[]; cleanedUp: number }> {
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
    const endIso = endUtc.toISOString().slice(0, 10);

    const goal = {
        userId, isActive: true, deletedAt: null,
        ...(options?.goalId && { id: options.goalId, planRevision: options.expectedPlanRevision }),
    };
    const workouts = await prisma.workout.findMany({
        where: {
            goal,
            isCompleted: false,
            workoutType: { not: 'REST' },
            OR: [
                { scheduledDateLocal: { gte: startUtc, lte: endUtc } },
                { scheduledDateLocal: null, scheduledDate: { gte: startUtc, lte: endUtc } },
            ],
        },
        select: pushableWorkoutSelect,
        orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }],
    });

    const athleteId = validateIntervalsAthleteId(conn.externalAthleteId);
    const apiKey = decryptToken(conn.encryptedApiKey);
    const authHeader = buildAuthHeader(apiKey);

    const pullError = options?.pullFailure ? `${options.pullFailure}; ` : '';
    const successStatus = pullError ? `ERROR: ${pullError}push succeeded` : 'OK';
    if (workouts.length === 0) {
        if (options?.goalId && !await prisma.goal.findFirst({ where: goal, select: { id: true } })) {
            throw new IntervalsScheduleConflict();
        }
        const cleanedUp = await cleanupStaleIntervalsEvents(athleteId, authHeader, todayIso, endIso, new Set(), userId, options?.goalId);
        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: { lastSyncAt: new Date(), lastSyncStatus: successStatus },
        });
        return { pushed: 0, failed: 0, total: 0, daysAhead: boundedDays, pushedWorkoutIds: [], cleanedUp };
    }

    const endpoint = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/events/bulk?upsert=true`;
    const trainingPaces = await resolveAthleteTrainingPaces(userId);
    const payloads = workouts.map((w) => buildIntervalsEventPayload(w, trainingPaces));
    try {
        if (payloads.some((p) => p.type === 'Run' && p.target === 'PACE')) {
            await ensureIntervalsRunPaceSettings(athleteId, authHeader, trainingPaces);
        }
        const pushedWorkoutIds: string[] = [];
        for (let offset = 0; offset < payloads.length; offset += PUSH_BATCH_SIZE) {
            const batch = payloads.slice(offset, offset + PUSH_BATCH_SIZE);
            const res = await safeFetch(endpoint, {
                method: 'POST',
                headers: {
                    Authorization: authHeader,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                body: JSON.stringify(batch),
                allowedUrls: INTERVALS_ALLOWED_URLS,
            });
            if (!res.ok) {
                await res.body?.cancel().catch(() => {});
                throw new Error(`Intervals.icu workout push failed (HTTP ${res.status}).`);
            }
            const created: unknown = await res.json().catch(() => null);
            const acknowledged = new Set(Array.isArray(created) ? created.map(event => event?.external_id) : []);
            batch.forEach((payload, index) => {
                if (acknowledged.has(payload.external_id)) pushedWorkoutIds.push(workouts[offset + index].id);
            });
        }
        const pushed = pushedWorkoutIds.length;
        const failed = workouts.length - pushed;
        const cleanedUp = failed === 0
            ? await cleanupStaleIntervalsEvents(
                athleteId,
                authHeader,
                todayIso,
                endIso,
                new Set(payloads.map((p) => p.external_id)),
                userId,
                options?.goalId,
            )
            : 0;
        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: {
                lastSyncAt: new Date(),
                lastSyncStatus: failed
                    ? `ERROR: ${pullError}Confirmed ${pushed}/${workouts.length} workouts`
                    : successStatus,
            },
        });
        return { pushed, failed, total: workouts.length, daysAhead: boundedDays, pushedWorkoutIds, cleanedUp };
    } catch (err) {
        const safeMsg = err instanceof Error && err.message.startsWith('Intervals.icu')
            ? err.message.slice(0, 160)
            : 'Intervals.icu workout push failed.';
        await prisma.syncConnection.update({
            where: { id: conn.id },
            data: { lastSyncAt: new Date(), lastSyncStatus: `ERROR: ${pullError}${safeMsg}` },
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
            if (res.failed > 0) failedUsers++;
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
        let pullFailure: string | undefined;

        if (conn.autoPullActivities) {
            try {
                const pullRes = await syncIntervalsForUser(conn.userId, daysBack);
                activitiesImported += pullRes.activitiesImported;
                wellnessSynced += pullRes.wellnessSynced;
                pairedWorkouts += pullRes.pairedWorkouts;
                userSucceeded = true;
            } catch (err) {
                failedPulls++;
                pullFailure = err instanceof Error && err.message.startsWith('Intervals.icu')
                    ? err.message.slice(0, 160) : 'Pull failed';
                userFailed = true;
                console.error(`Scheduled Intervals.icu pull failed for user ${conn.userId}:`, err);
            }
        }

        if (conn.autoPushWorkouts) {
            try {
                const pushRes = await pushUpcomingWorkoutsToIntervals(conn.userId, daysAhead, { requireAutoPush: true, pullFailure });
                if (pushRes.failed > 0) {
                    failedPushes++;
                    userFailed = true;
                }
                pushedWorkouts += pushRes.pushed;
                if (pushRes.pushed > 0 || pushRes.failed === 0) userSucceeded = true;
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
