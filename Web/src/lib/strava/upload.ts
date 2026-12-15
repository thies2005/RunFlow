import crypto from 'node:crypto';
import { canUploadSource, isStravaLinked } from './uploadEligibility';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { prisma } from '@/lib/db';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { logger } from '@/lib/logging/logger';
import { refreshStravaToken } from './oauth';
import { checkRateLimit, StravaRateLimitError } from './rateLimit';
import { buildActivityGpx, mapActivityTypeToStravaSport } from './gpx';

const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
const UPLOAD_POLL_ATTEMPTS = 6;
const UPLOAD_POLL_DELAY_MS = 1000;
const MIN_GPX_DISTANCE_METERS = 10;
const EMPTY_GPX_ERROR_RE = /empty|no\s+(moving|track|gps|data)|too\s+short/i;

export type StravaUploadErrorCode =
    | 'HEALTH_DATA_WITHDRAWN'
    | 'UPLOAD_IN_PROGRESS'
    | 'ACTIVITY_NOT_FOUND'
    | 'ALREADY_ON_STRAVA'
    | 'EXTERNAL_SOURCE_BLOCKED'
    | 'INVALID_ACTIVITY'
    | 'STRAVA_NOT_CONNECTED'
    | 'STRAVA_WRITE_SCOPE_REQUIRED'
    | 'STRAVA_RATE_LIMITED'
    | 'STRAVA_UPLOAD_FAILED';

export class StravaUploadError extends Error {
    readonly code: StravaUploadErrorCode;
    readonly httpStatus: number;
    readonly retryAfterSec?: number;

    constructor(code: StravaUploadErrorCode, message: string, httpStatus: number, retryAfterSec?: number) {
        super(message);
        this.name = 'StravaUploadError';
        this.code = code;
        this.httpStatus = httpStatus;
        this.retryAfterSec = retryAfterSec;
    }
}

export interface StravaUploadResult {
    status: 'uploaded' | 'processing';
    stravaId: string | null;
    uploadId?: number;
    usedGpx: boolean;
}

export function hasStravaWriteScope(scope: string | null | undefined): boolean {
    if (!scope) return false;
    return scope
        .split(/[,\s]+/)
        .map(s => s.trim())
        .includes('activity:write');
}

export function assertUploadableActivity(activity: {
    stravaId: bigint | null;
    source: string | null;
    movingTime: number;
    elapsedTime: number;
}): void {
    if (isStravaLinked(activity.stravaId) || activity.source?.toUpperCase() === 'STRAVA') {
        throw new StravaUploadError('ALREADY_ON_STRAVA', 'This activity is already synced with Strava.', 409);
    }
    if (!canUploadSource(activity.source)) {
        throw new StravaUploadError(
            'EXTERNAL_SOURCE_BLOCKED',
            'Activities imported from external platforms cannot be re-uploaded to Strava.',
            400,
        );
    }
    if (activity.movingTime <= 0 && activity.elapsedTime <= 0) {
        throw new StravaUploadError('INVALID_ACTIVITY', 'Activity must have a positive duration to upload.', 400);
    }
}

function extractDuplicateStravaId(errorText: string | null | undefined): string | null {
    if (!errorText) return null;
    const match = errorText.match(/duplicate of activity\s+(\d+)/i);
    return match ? match[1] : null;
}

async function persistStravaId(activityId: string, userId: string, stravaId: string, expectedUpload: string): Promise<void> {
    const stravaBigInt = BigInt(stravaId);
    try {
        await prisma.activity.update({
            where: { id: activityId, userId, stravaUpload: expectedUpload },
            data: { stravaId: stravaBigInt, stravaUpload: null },
        });
    } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? (err as { code?: string }).code : undefined;
        // A concurrent Strava webhook or sync may have already linked this exact stravaId
        // onto this RunFlow row via external_id (`runflow-<id>`) and cleared stravaUpload.
        if (code === 'P2025' || code === 'P2002') {
            const alreadyLinked = await prisma.activity.findFirst({
                where: { id: activityId, userId, stravaId: stravaBigInt },
                select: { id: true },
            });
            if (alreadyLinked) {
                await invalidateUserDashboardCache(userId).catch(() => undefined);
                return;
            }
            if (code === 'P2002') {
                throw new StravaUploadError('ALREADY_ON_STRAVA', 'This Strava activity is linked to another recording. Refresh your activities.', 409);
            }
        }
        throw err;
    }
    await invalidateUserDashboardCache(userId).catch(() => undefined);
}

function formatStartDateLocal(startDate: Date, timezone: string | null | undefined): string {
    const rawTz = timezone?.trim();
    if (!rawTz) return startDate.toISOString();
    // Strava stores timezones like "(GMT+02:00) Europe/Bucharest"; extract the IANA token if present.
    const iana = rawTz.includes(' ') ? rawTz.split(/\s+/).pop()! : rawTz;
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: iana,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        }).formatToParts(startDate);
        const get = (type: string) => parts.find(p => p.type === type)?.value ?? '00';
        const hour = get('hour') === '24' ? '00' : get('hour');
        return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}:${get('second')}`;
    } catch {
        return startDate.toISOString();
    }
}

async function delay(ms: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, ms));
}

export async function uploadActivityToStrava(
    userId: string,
    activityId: string,
    options: { pollDelayMs?: number; automatic?: boolean } = {},
): Promise<StravaUploadResult> {
    const activity = await prisma.activity.findFirst({
        where: { id: activityId, userId },
        select: {
            id: true,
            name: true,
            type: true,
            source: true,
            stravaId: true,
            stravaUpload: true,
            startDate: true,
            timezone: true,
            distance: true,
            movingTime: true,
            elapsedTime: true,
            streams: true,
        },
    });

    if (!activity) {
        throw new StravaUploadError('ACTIVITY_NOT_FOUND', 'Activity not found.', 404);
    }

    assertUploadableActivity(activity);
    if (await healthDataConsentWithdrawn(userId)) {
        throw new StravaUploadError('HEALTH_DATA_WITHDRAWN', HEALTH_DATA_WITHDRAWN_MESSAGE, 403);
    }

    const stravaAccount = await prisma.account.findFirst({
        where: { userId, provider: 'strava' },
        select: { id: true, scope: true },
    });

    if (!stravaAccount) {
        throw new StravaUploadError(
            'STRAVA_NOT_CONNECTED',
            'Connect your Strava account before uploading activities.',
            400,
        );
    }

    if (!hasStravaWriteScope(stravaAccount.scope)) {
        throw new StravaUploadError(
            'STRAVA_WRITE_SCOPE_REQUIRED',
            'Reconnect your Strava account to grant activity upload permission (activity:write).',
            403,
        );
    }

    let accessToken: string | null;
    try {
        accessToken = await refreshStravaToken(userId);
    } catch (err) {
        if (err instanceof StravaRateLimitError) {
            const retryAfterSec = Math.max(1, Math.ceil((err.retryAt.getTime() - Date.now()) / 1000));
            throw new StravaUploadError('STRAVA_RATE_LIMITED', err.message, 429, retryAfterSec);
        }
        throw new StravaUploadError('STRAVA_UPLOAD_FAILED', 'Could not refresh Strava authorization.', 502);
    }

    if (!accessToken) {
        throw new StravaUploadError(
            'STRAVA_NOT_CONNECTED',
            'Strava access token is unavailable. Please reconnect Strava.',
            400,
        );
    }

    const hasSufficientGpxDistance = (activity.distance ?? 0) >= MIN_GPX_DISTANCE_METERS;
    const gpx =
        (activity.stravaUpload && /^\d+$/.test(activity.stravaUpload)) || !hasSufficientGpxDistance
            ? null
            : buildActivityGpx({
                name: activity.name,
                type: activity.type,
                startDate: activity.startDate,
                movingTime: activity.movingTime,
                streams: activity.streams,
            });

    const sportType = mapActivityTypeToStravaSport(activity.type);

    // Atomically reserve the original row before sending a non-idempotent POST.
    // Once Strava accepts a file, retries only check the existing upload.
    let activeReservation = (gpx ? 'submitting:' : 'manual:') + Date.now() + ':' + crypto.randomUUID();
    let release = false;

    async function createManualActivity(currentReservation: string): Promise<StravaUploadResult> {
        const elapsedSec = Math.max(1, activity!.elapsedTime || activity!.movingTime);
        const createRes = await fetch(`${STRAVA_API_BASE}/activities`, {
            method: 'POST',
            signal: AbortSignal.timeout(15_000),
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({
                name: activity!.name.slice(0, 200),
                sport_type: sportType,
                start_date_local: formatStartDateLocal(activity!.startDate, activity!.timezone),
                elapsed_time: String(elapsedSec),
                distance: String(Math.max(0, activity!.distance || 0)),
            }),
        });
        release = createRes.status >= 400 && createRes.status < 500 && createRes.status !== 408;
        checkRateLimit(createRes);

        if (createRes.status === 401 || createRes.status === 403) {
            throw new StravaUploadError(
                'STRAVA_WRITE_SCOPE_REQUIRED',
                'Strava rejected activity creation. Reconnect your Strava account to grant activity:write permission.',
                403,
            );
        }

        const created = (await createRes.json().catch(() => null)) as { id?: number; message?: string } | null;
        if (!createRes.ok || !created?.id) {
            throw new StravaUploadError(
                'STRAVA_UPLOAD_FAILED',
                created?.message || `Strava activity creation failed (HTTP ${createRes.status}).`,
                502,
            );
        }

        const stravaId = String(created.id);
        await persistStravaId(activity!.id, userId, stravaId, currentReservation);
        return { status: 'uploaded', stravaId, usedGpx: false };
    }

    async function poll(uploadId: number): Promise<StravaUploadResult> {
        const pollDelayMs = options.pollDelayMs ?? UPLOAD_POLL_DELAY_MS;
        for (let attempt = 0; attempt < UPLOAD_POLL_ATTEMPTS; attempt++) {
            if (pollDelayMs > 0) await delay(pollDelayMs);
            const statusRes = await fetch(`${STRAVA_API_BASE}/uploads/${uploadId}`, {
                method: 'GET',
                signal: AbortSignal.timeout(10_000),
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            checkRateLimit(statusRes);
            if (statusRes.status === 401 || statusRes.status === 403) {
                throw new StravaUploadError('STRAVA_WRITE_SCOPE_REQUIRED', 'Reconnect Strava to check this upload.', 403);
            }
            if (!statusRes.ok) {
                throw new StravaUploadError('STRAVA_UPLOAD_FAILED', 'Could not check the pending upload. Try again later.', 502);
            }
            const statusData = (await statusRes.json().catch(() => null)) as {
                activity_id?: number | null;
                error?: string | null;
            } | null;

            if (statusData?.activity_id) {
                const stravaId = String(statusData.activity_id);
                await persistStravaId(activityId, userId, stravaId, String(uploadId));
                return { status: 'uploaded', stravaId, uploadId, usedGpx: true };
            }
            if (statusData?.error) {
                const dupId = extractDuplicateStravaId(statusData.error);
                if (dupId) {
                    await persistStravaId(activityId, userId, dupId, String(uploadId));
                    return { status: 'uploaded', stravaId: dupId, uploadId, usedGpx: true };
                }
                if (EMPTY_GPX_ERROR_RE.test(statusData.error)) {
                    const fallbackReservation = 'manual:' + Date.now() + ':' + crypto.randomUUID();
                    const fallbackClaim = await prisma.activity.updateMany({
                        where: { id: activityId, userId, stravaUpload: String(uploadId) },
                        data: { stravaUpload: fallbackReservation },
                    });
                    if (fallbackClaim.count !== 1) {
                        throw new StravaUploadError('UPLOAD_IN_PROGRESS', 'Upload already started. Refresh this activity.', 409);
                    }
                    activeReservation = fallbackReservation;
                    logger.info('Strava GPX upload rejected as empty/short; falling back to manual activity creation', {
                        userId,
                        activityId,
                        uploadId,
                        error: statusData.error,
                    });
                    return await createManualActivity(fallbackReservation);
                }
                await prisma.activity.updateMany({
                    where: { id: activityId, userId, stravaUpload: String(uploadId) },
                    data: { stravaUpload: null },
                });
                throw new StravaUploadError('STRAVA_UPLOAD_FAILED', statusData.error, 502);
            }
        }

        return { status: 'processing', stravaId: null, uploadId, usedGpx: true };
    }

    try {
        if (activity.stravaUpload && /^\d+$/.test(activity.stravaUpload)) {
            return await poll(Number(activity.stravaUpload));
        }
        if (activity.stravaUpload && Date.now() - Number(activity.stravaUpload.split(':')[1]) < 300_000) {
            throw new StravaUploadError('UPLOAD_IN_PROGRESS', 'Upload in progress. Check again shortly.', 409);
        }
        // Manual POSTs have no external_id. A lost response requires explicit user retry.
        if (options.automatic && activity.stravaUpload?.startsWith('manual:')) {
            throw new StravaUploadError('UPLOAD_IN_PROGRESS', 'Check Strava before retrying this upload manually.', 409);
        }
        const claim = await prisma.activity.updateMany({
            where: { id: activityId, userId, stravaId: activity.stravaId, stravaUpload: activity.stravaUpload ?? null },
            data: { stravaUpload: activeReservation },
        });
        if (claim.count !== 1) {
            throw new StravaUploadError('UPLOAD_IN_PROGRESS', 'Upload already started. Refresh this activity.', 409);
        }
        if (gpx) {
            const form = new FormData();
            form.append('file', new Blob([gpx], { type: 'application/gpx+xml' }), `runflow-${activity.id}.gpx`);
            form.append('data_type', 'gpx');
            form.append('name', activity.name.slice(0, 200));
            form.append('sport_type', sportType);
            form.append('external_id', `runflow-${activity.id}`);

            const uploadRes = await fetch(`${STRAVA_API_BASE}/uploads`, {
                method: 'POST',
                signal: AbortSignal.timeout(20_000),
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                },
                body: form,
            });
            release = !uploadRes.ok;
            checkRateLimit(uploadRes);

            if (uploadRes.status === 401 || uploadRes.status === 403) {
                throw new StravaUploadError(
                    'STRAVA_WRITE_SCOPE_REQUIRED',
                    'Strava rejected the upload. Reconnect your Strava account to grant activity:write permission.',
                    403,
                );
            }

            const uploadData = (await uploadRes.json().catch(() => null)) as {
                id?: number;
                activity_id?: number | null;
                error?: string | null;
                status?: string | null;
            } | null;

            if (!uploadRes.ok || !uploadData?.id || uploadData.error) {
                release = true;
                const dupId = extractDuplicateStravaId(uploadData?.error);
                if (dupId) {
                    await persistStravaId(activity.id, userId, dupId, activeReservation);
                    return { status: 'uploaded', stravaId: dupId, uploadId: uploadData?.id, usedGpx: true };
                }
                throw new StravaUploadError(
                    'STRAVA_UPLOAD_FAILED',
                    uploadData?.error || `Strava upload failed (HTTP ${uploadRes.status}).`,
                    502,
                );
            }

            if (uploadData.activity_id) {
                const stravaId = String(uploadData.activity_id);
                await persistStravaId(activity.id, userId, stravaId, activeReservation);
                return { status: 'uploaded', stravaId, uploadId: uploadData.id, usedGpx: true };
            }

            await prisma.activity.update({
                where: { id: activityId, userId, stravaUpload: activeReservation },
                data: { stravaUpload: String(uploadData.id) },
            });
            return await poll(uploadData.id);
        }

        // Non-GPS or short/stationary GPS fallback: POST /api/v3/activities
        return await createManualActivity(activeReservation);
    } catch (err) {
        if (err instanceof StravaUploadError) throw err;
        if (err instanceof StravaRateLimitError) {
            const retryAfterSec = Math.max(1, Math.ceil((err.retryAt.getTime() - Date.now()) / 1000));
            throw new StravaUploadError('STRAVA_RATE_LIMITED', err.message, 429, retryAfterSec);
        }
        logger.error('Unexpected Strava upload error', {
            userId,
            activityId,
            error: err instanceof Error ? err.message : String(err),
        });
        throw new StravaUploadError('STRAVA_UPLOAD_FAILED', 'Failed to upload activity to Strava.', 502);
    } finally {
        if (release) {
            await prisma.activity.updateMany({
                where: { id: activityId, userId, stravaUpload: activeReservation },
                data: { stravaUpload: null },
            });
        }
    }
}
