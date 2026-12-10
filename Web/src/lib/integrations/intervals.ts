import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { safeFetch } from '@/lib/ai/safeFetch';
import { decryptToken, encryptToken } from '@/lib/crypto';
import { findDuplicateActivity } from '@/lib/activities/dedupe';
import { autoPairActivitiesToWorkouts, type PairableActivity } from '@/lib/plans/autoPair';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';
import { withReadinessWrite, nextReadinessTimestamp, readinessInputObject } from '@/lib/readiness/write';
import { parseDateOnly } from '@/lib/readiness/serialization';
import { parseStructuredWorkout, type StepNode } from '@/lib/plans/structured';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { invalidateUserDashboardCache } from '@/lib/redis';
import type { ActivityType } from '@/generated/prisma/browser';

const INTERVALS_BASE = 'https://intervals.icu';
const INTERVALS_ALLOWED_URLS = [INTERVALS_BASE];
const ATHLETE_ID_RE = /^(0|i\d{1,12}|\d{1,12})$/;

export function validateIntervalsAthleteId(athleteId: string): string {
    const trimmed = athleteId.trim();
    if (!ATHLETE_ID_RE.test(trimmed)) {
        throw new Error('Invalid Intervals.icu athlete ID. Expected format like "i12345" or "0".');
    }
    return trimmed;
}

function buildAuthHeader(apiKey: string): string {
    const token = Buffer.from(`API_KEY:${apiKey}`, 'utf8').toString('base64');
    return `Basic ${token}`;
}

export function mapIntervalsSport(rawType: string | null | undefined): { type: ActivityType; sportType: string } {
    const t = (rawType || '').toLowerCase();
    if (t.includes('virtualride')) return { type: 'VIRTUAL_RIDE', sportType: 'VirtualRide' };
    if (t.includes('ride') || t.includes('cycl') || t.includes('bik')) return { type: 'RIDE', sportType: 'Ride' };
    if (t.includes('swim')) return { type: 'SWIM', sportType: 'Swim' };
    if (t.includes('walk')) return { type: 'WALK', sportType: 'Walk' };
    if (t.includes('hike')) return { type: 'HIKE', sportType: 'Hike' };
    if (t.includes('run')) return { type: 'RUN', sportType: 'Run' };
    if (t.includes('weight') || t.includes('strength') || t.includes('workout')) return { type: 'WORKOUT', sportType: 'Workout' };
    return { type: 'OTHER', sportType: rawType || 'Other' };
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
    const verified = await verifyIntervalsCredentials(athleteId, apiKey);
    const encryptedApiKey = encryptToken(apiKey.trim());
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
    const apiKey = decryptToken(conn.encryptedApiKey);
    const authHeader = buildAuthHeader(apiKey);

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
        // 1. Pull activities
        const actUrl = `${INTERVALS_BASE}/api/v1/athlete/${athleteId}/activities?oldest=${oldest}&newest=${newest}`;
        const actRes = await safeFetch(actUrl, {
            method: 'GET',
            headers: { Authorization: authHeader, Accept: 'application/json' },
            allowedUrls: INTERVALS_ALLOWED_URLS,
        });
        if (!actRes.ok) {
            throw new Error(`Intervals.icu activities fetch failed (HTTP ${actRes.status}).`);
        }
        const actList = await actRes.json();
        if (Array.isArray(actList)) {
            for (const raw of actList) {
                if (!raw || typeof raw !== 'object' || !raw.id || (!raw.start_date && !raw.start_date_utc && !raw.start_date_local)) continue;
                const externalId = String(raw.id);
                // Prefer UTC start_date (Intervals.icu standard field) before falling back to local wall-clock
                const startDate = new Date(raw.start_date || raw.start_date_utc || raw.start_date_local);
                if (Number.isNaN(startDate.getTime())) continue;

                const existingByExternal = await prisma.activity.findUnique({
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
                    activitiesDeduplicated++;
                    continue;
                }

                const { type, sportType } = mapIntervalsSport(raw.type);
                const distance = typeof raw.distance === 'number' ? raw.distance : 0;
                const movingTime = typeof raw.moving_time === 'number' ? Math.round(raw.moving_time) : 0;
                const elapsedTime = typeof raw.elapsed_time === 'number' ? Math.round(raw.elapsed_time) : movingTime;

                const dup = await findDuplicateActivity(prisma, {
                    userId,
                    type,
                    startDate,
                    movingTime,
                    distance,
                });
                if (dup) {
                    activitiesDeduplicated++;
                    continue;
                }

                try {
                    const created = await prisma.activity.create({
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
                            averageHr: typeof raw.average_heartrate === 'number' ? raw.average_heartrate : null,
                            maxHr: typeof raw.max_heartrate === 'number' ? raw.max_heartrate : null,
                            hasHeartrate: typeof raw.average_heartrate === 'number',
                            averageCadence: typeof raw.average_cadence === 'number' ? raw.average_cadence : null,
                            totalElevation: typeof raw.total_elevation_gain === 'number' ? raw.total_elevation_gain : 0,
                            calories: typeof raw.calories === 'number' ? Math.round(raw.calories) : null,
                            trimp: typeof raw.trimp === 'number' ? raw.trimp : null,
                            averageWatts: typeof raw.icu_average_watts === 'number' ? raw.icu_average_watts : null,
                            npWatts: typeof raw.icu_weighted_avg_watts === 'number' ? raw.icu_weighted_avg_watts : null,
                            bikeTss: (type === 'RIDE' || type === 'VIRTUAL_RIDE') && typeof raw.icu_training_load === 'number'
                                ? raw.icu_training_load
                                : null,
                            runningTss: type === 'RUN' && typeof raw.icu_training_load === 'number'
                                ? raw.icu_training_load
                                : null,
                            actualRpe: typeof raw.icu_rpe === 'number' && raw.icu_rpe >= 1 && raw.icu_rpe <= 10
                                ? Math.round(raw.icu_rpe)
                                : null,
                            trainingType: type === 'RIDE' || type === 'VIRTUAL_RIDE' ? 'RIDE' : 'EASY',
                        },
                    });
                    pairable.push({
                        id: created.id,
                        type: created.type,
                        startDate: created.startDate,
                        distance: created.distance,
                        movingTime: created.movingTime,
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
                        if (!row || typeof row.id !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.id)) continue;
                        const readiness = typeof row.readiness === 'number' && Number.isFinite(row.readiness) ? row.readiness : null;
                        const restingHr = typeof row.restingHR === 'number' && Number.isFinite(row.restingHR) ? Math.round(row.restingHR) : null;
                        const hrv = typeof row.hrv === 'number' && Number.isFinite(row.hrv) ? row.hrv : null;
                        const sleepSecs = typeof row.sleepSecs === 'number' && Number.isFinite(row.sleepSecs) ? row.sleepSecs : null;
                        if (readiness === null && restingHr === null && hrv === null && sleepSecs === null) continue;

                        const date = parseDateOnly(row.id);
                        const score = readiness !== null
                            ? Math.min(100, Math.max(0, Math.round(readiness)))
                            : null;
                        const state: 'EXCELLENT' | 'GOOD' | 'MODERATE' | 'REDUCED' | 'REST' | null = score !== null
                            ? (score >= 85 ? 'EXCELLENT' : score >= 70 ? 'GOOD' : score >= 55 ? 'MODERATE' : score >= 40 ? 'REDUCED' : 'REST')
                            : null;

                        const didWrite = await withReadinessWrite(userId, date, async (tx) => {
                            if (await healthDataConsentWithdrawn(userId, tx)) return false;
                            const existing = await tx.dailyReadinessRecord.findUnique({
                                where: { userId_date: { userId, date } },
                            });

                            // Never fabricate a composite readiness score when Intervals.icu didn't send one
                            if (score === null && !existing) {
                                return false;
                            }

                            const updatedAt = nextReadinessTimestamp(existing);
                            const mergedScores = {
                                ...readinessInputObject(existing?.componentScores),
                                ...(score !== null ? { intervalsReadiness: score } : {}),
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
                                        ...(score !== null && state !== null ? { compositeScore: score, state } : {}),
                                        componentScores: mergedScores,
                                        ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                                        ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                                        ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                                        ...(restingHr !== null ? { restingHr } : {}),
                                        syncedAt: updatedAt,
                                        updatedAt,
                                    },
                                });
                            } else if (score !== null && state !== null) {
                                await tx.dailyReadinessRecord.create({
                                    data: {
                                        userId,
                                        date,
                                        compositeScore: score,
                                        state,
                                        confidence: 'HIGH',
                                        componentScores: mergedScores,
                                        reasons: [`Synced from Intervals.icu wellness (${score}/100)`],
                                        ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                                        ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                                        ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                                        ...(restingHr !== null ? { restingHr } : {}),
                                        computedAt: updatedAt,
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

        if (pairable.length > 0) {
            await updateFitnessCache(userId, pairable.map((a) => ({ startDate: a.startDate }))).catch(() => {});
        }
        if (pairable.length > 0 || wellnessSynced > 0) {
            await invalidateUserDashboardCache(userId).catch(() => {});
        }

        const pairRes = pairable.length > 0
            ? await autoPairActivitiesToWorkouts(userId, pairable).catch(() => ({ pairedCount: 0, pairs: [] }))
            : { pairedCount: 0, pairs: [] };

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
            data: { lastSyncStatus: `ERROR: ${safeMsg}` },
        }).catch(() => {});
        throw err;
    }
}

function formatDurationForIntervals(seconds: number): string {
    const s = Math.max(1, Math.round(seconds));
    if (s < 60) return `${s}s`;
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return rem === 0 ? `${mins}m` : `${mins}m${rem}s`;
}

function formatPacePerKm(secPerKm: number): string {
    const rounded = Math.max(1, Math.round(secPerKm));
    const mins = Math.floor(rounded / 60);
    const secs = rounded % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
}

function renderStepsToIntervalsText(steps: StepNode[]): string[] {
    const lines: string[] = [];
    for (const node of steps) {
        if (node.kind === 'repeat') {
            lines.push(`\n${node.times}x`);
            lines.push(...renderStepsToIntervalsText(node.steps));
            lines.push('');
        } else {
            let dur = '10m';
            if (node.duration.type === 'time') {
                dur = formatDurationForIntervals(node.duration.seconds);
            } else if (node.duration.type === 'distance') {
                dur = `${(node.duration.meters / 1000).toFixed(2)}km`;
            }
            let target = '';
            if (node.target?.type === 'power') {
                if (node.target.ftpPercent) {
                    target = ` ${node.target.ftpPercent}%`;
                } else if (node.target.minWatts && node.target.maxWatts) {
                    target = ` ${node.target.minWatts}-${node.target.maxWatts}w`;
                }
            } else if (node.target?.type === 'hr') {
                if (node.target.zone) {
                    target = ` Z${node.target.zone} HR`;
                } else if (node.target.minBpm && node.target.maxBpm) {
                    target = ` ${node.target.minBpm}-${node.target.maxBpm}bpm HR`;
                }
            } else if (node.target?.type === 'pace') {
                if (node.target.min && node.target.max) {
                    const unitSuffix = node.target.unit === 'sec_per_100m' ? '/100m' : '/km';
                    target = ` ${formatPacePerKm(node.target.min)}-${formatPacePerKm(node.target.max)}${unitSuffix} Pace`;
                } else if (node.target.zoneLabel) {
                    target = ` ${node.target.zoneLabel} Pace`;
                }
            } else if (node.target?.type === 'rpe' && node.target.value) {
                target = ` RPE ${node.target.value}`;
            }
            lines.push(`- ${node.label || node.kind} ${dur}${target}`);
        }
    }
    return lines;
}

export function formatWorkoutForIntervals(workout: {
    description: string;
    workoutType: string;
    sport?: string | null;
    targetDuration?: number | null;
    structuredSteps?: unknown;
}): string {
    const parsed = workout.structuredSteps
        ? parseStructuredWorkout(workout.structuredSteps, workout.workoutType)
        : null;
    if (parsed && parsed.steps.length > 0) {
        return renderStepsToIntervalsText(parsed.steps).join('\n').trim();
    }
    const mins = workout.targetDuration ? Math.max(10, Math.round(workout.targetDuration / 60)) : 45;
    return `- ${workout.description || workout.workoutType} ${mins}m`;
}

export async function pushWorkoutToIntervals(userId: string, workoutId: string): Promise<{ externalEventId: string | null }> {
    const conn = await prisma.syncConnection.findUnique({
        where: { userId_provider: { userId, provider: 'INTERVALS_ICU' } },
    });
    if (!conn || !conn.autoPushWorkouts || !conn.encryptedApiKey || !conn.externalAthleteId) {
        throw new Error('Intervals.icu connection is not configured.');
    }

    const workout = await prisma.workout.findFirst({
        where: { id: workoutId, goal: { userId } },
        select: {
            id: true,
            description: true,
            workoutType: true,
            sport: true,
            scheduledDate: true,
            scheduledDateLocal: true,
            targetDuration: true,
            structuredSteps: true,
        },
    });
    if (!workout) {
        throw new Error('Workout not found.');
    }

    const athleteId = validateIntervalsAthleteId(conn.externalAthleteId);
    const apiKey = decryptToken(conn.encryptedApiKey);
    const dateIso = workout.scheduledDateLocal
        ? workout.scheduledDateLocal.toISOString().slice(0, 10)
        : workout.scheduledDate.toISOString().slice(0, 10);
    const type = workout.sport === 'BIKE' ? 'Ride' : workout.sport === 'SWIM' ? 'Swim' : 'Run';

    const payload = {
        category: 'WORKOUT',
        start_date_local: `${dateIso}T07:00:00`,
        type,
        name: workout.description.slice(0, 120),
        description: formatWorkoutForIntervals(workout),
        external_id: `runflow-${workout.id}`,
    };

    const res = await safeFetch(`${INTERVALS_BASE}/api/v1/athlete/${athleteId}/events?upsert=true`, {
        method: 'POST',
        headers: {
            Authorization: buildAuthHeader(apiKey),
            'Content-Type': 'application/json',
            Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        allowedUrls: INTERVALS_ALLOWED_URLS,
    });
    if (!res.ok) {
        throw new Error(`Intervals.icu workout push failed (HTTP ${res.status}).`);
    }
    const created = await res.json().catch(() => ({}));
    return { externalEventId: created?.id ? String(created.id) : null };
}
