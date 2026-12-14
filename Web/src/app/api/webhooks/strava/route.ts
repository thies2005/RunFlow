import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { enqueueStravaWebhook, scheduleStravaWebhookDrain } from '@/lib/strava/webhookQueue';
import { createHmac, timingSafeEqual } from 'crypto';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { runBackgroundTask } from '@/lib/utils/backgroundTask';
import { logger } from '@/lib/logging/logger';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { decryptToken, encryptToken } from '@/lib/crypto';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function timingSafeEqualsString(received: string, expected: string): boolean {
    const receivedBuf = Buffer.from(received, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (receivedBuf.length === 0 || receivedBuf.length !== expectedBuf.length) {
        return false;
    }
    return timingSafeEqual(receivedBuf, expectedBuf);
}

/**
 * Verify optional HMAC-SHA256 signature if a proxy/test supplies `x-hub-signature`.
 * Note: Strava's Webhook Events API does NOT cryptographically sign push POSTs.
 */
function verifyHmacSignature(rawBody: string, signature: string): boolean {
    const clientSecret = process.env.STRAVA_CLIENT_SECRET;
    if (!clientSecret) {
        if (process.env.NODE_ENV === 'production') {
            logger.error('CRITICAL: STRAVA_CLIENT_SECRET not set in production!');
            return false;
        }
        return true;
    }

    const expectedSignature = createHmac('sha256', clientSecret)
        .update(rawBody)
        .digest('hex');

    return timingSafeEqualsString(signature, expectedSignature);
}

/**
 * Authenticate incoming Strava webhook POSTs.
 *
 * Strava does not send an HMAC signature header on webhook POSTs; authenticity
 * is enforced via:
 * 1. Optional `x-hub-signature` (if present, it MUST be valid),
 * 2. Optional `STRAVA_WEBHOOK_SECRET` matched against `?token=` or `x-webhook-token`
 *    (recommended when registering the Strava callback URL),
 * 3. `STRAVA_WEBHOOK_SUBSCRIPTION_ID` matched against `body.subscription_id`.
 *
 * Fails closed whenever none of these authenticate the request.
 */
function authenticateWebhookPost(
    req: NextRequest,
    rawBody: string,
    payload: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
    const signature = req.headers.get('x-hub-signature');
    const webhookSecret = process.env.STRAVA_WEBHOOK_SECRET?.trim();
    const expectedSubId = process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID?.trim();

    let authenticated = false;

    if (signature !== null) {
        if (!verifyHmacSignature(rawBody, signature)) {
            return { ok: false, reason: 'Webhook signature verification failed' };
        }
        authenticated = true;
    }

    if (webhookSecret) {
        const providedToken =
            req.nextUrl.searchParams.get('token')?.trim() ??
            req.headers.get('x-webhook-token')?.trim() ??
            '';
        if (!timingSafeEqualsString(providedToken, webhookSecret)) {
            return { ok: false, reason: 'Webhook secret token mismatch' };
        }
        authenticated = true;
    }

    if (expectedSubId) {
        const payloadSubId = payload.subscription_id;
        if (payloadSubId === undefined || !timingSafeEqualsString(String(payloadSubId), expectedSubId)) {
            return { ok: false, reason: 'Webhook subscription_id mismatch' };
        }
        authenticated = true;
    }

    if (!authenticated) {
        if (process.env.NODE_ENV !== 'production' && !process.env.STRAVA_CLIENT_SECRET) {
            logger.warn('No webhook auth configured; allowing in non-production without STRAVA_CLIENT_SECRET');
            return { ok: true };
        }
        return { ok: false, reason: 'No webhook authentication provided (configure STRAVA_WEBHOOK_SECRET and/or STRAVA_WEBHOOK_SUBSCRIPTION_ID)' };
    }

    return { ok: true };
}

/**
 * Confirm with Strava that an athlete's token is actually revoked before
 * performing destructive deauthorization cleanup on an unsigned webhook.
 *
 * Returns:
 * - 'revoked': Strava returned 401 (or no token stored) — safe to clean up.
 * - 'active': Strava returned 200 — token is still valid, ignore forged/stale event.
 * - 'error': Upstream error/timeout — return 500 so Strava retries.
 */
async function confirmStravaDeauthorization(
    encryptedAccessToken: string | null | undefined,
    encryptedRefreshToken?: string | null,
    onRefreshed?: (tokens: { access_token: string; refresh_token: string; expires_at: number }) => Promise<void>,
): Promise<'revoked' | 'active' | 'error'> {
    const tryDecrypt = (raw: string | null | undefined): string | null => {
        if (!raw) return null;
        try {
            return decryptToken(raw) || null;
        } catch {
            return null;
        }
    };

    const accessToken = tryDecrypt(encryptedAccessToken);
    const refreshToken = tryDecrypt(encryptedRefreshToken);

    const checkRefreshGrant = async (): Promise<'revoked' | 'active' | 'error'> => {
        if (!refreshToken || !process.env.STRAVA_CLIENT_ID || !process.env.STRAVA_CLIENT_SECRET) {
            return 'revoked';
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
            const res = await fetch('https://www.strava.com/oauth/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    client_id: process.env.STRAVA_CLIENT_ID,
                    client_secret: process.env.STRAVA_CLIENT_SECRET,
                    grant_type: 'refresh_token',
                    refresh_token: refreshToken,
                }),
                signal: controller.signal,
            });
            if (res.ok) {
                // Strava rotates refresh tokens: persist the new pair or the user's link would break.
                try {
                    const data = await res.json?.();
                    if (onRefreshed && data?.access_token && data?.refresh_token) {
                        await onRefreshed(data);
                    }
                } catch (err) {
                    logger.warn('[Strava Webhook] Failed to persist rotated tokens after deauth verification', {
                        error: err instanceof Error ? err.message : String(err),
                    });
                }
                return 'active';
            }
            if (res.status === 400 || res.status === 401) {
                return 'revoked';
            }
            logger.warn('[Strava Webhook] Unexpected status while verifying refresh token on deauth', { status: res.status });
            return 'error';
        } catch (err) {
            logger.warn('[Strava Webhook] Failed to verify refresh token with Strava on deauth', {
                error: err instanceof Error ? err.message : String(err),
            });
            return 'error';
        } finally {
            clearTimeout(timer);
        }
    };

    if (!accessToken) {
        return checkRefreshGrant();
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        const res = await fetch('https://www.strava.com/api/v3/athlete', {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: controller.signal,
        });
        if (res.status === 401) {
            // A 6-hour access token may simply be expired; confirm via refresh_token before deleting data.
            return await checkRefreshGrant();
        }
        if (res.ok) {
            return 'active';
        }
        logger.warn('[Strava Webhook] Unexpected status while confirming deauthorization', { status: res.status });
        return 'error';
    } catch (err) {
        logger.warn('[Strava Webhook] Failed to confirm deauthorization with Strava', {
            error: err instanceof Error ? err.message : String(err),
        });
        return 'error';
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Validate webhook payload structure
 */
function isValidWebhookPayload(body: unknown): body is {
    object_type: string;
    aspect_type?: string;
    object_id?: number;
    event_time?: number;
    owner_id: number;
    subscription_id?: number | string;
    updates?: Record<string, unknown>;
} {
    if (!body || typeof body !== 'object') return false;
    const payload = body as Record<string, unknown>;

    if (typeof payload.object_type !== 'string') return false;
    if (typeof payload.owner_id !== 'number' || !Number.isSafeInteger(payload.owner_id) || payload.owner_id <= 0) return false;
    if (payload.updates !== undefined && (!payload.updates || typeof payload.updates !== 'object' || Array.isArray(payload.updates))) return false;

    return true;
}

export async function GET(req: Request) {
    const url = new URL(req.url);
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');

    const verifyToken = process.env.STRAVA_VERIFY_TOKEN;

    // SECURITY: Fail closed if VERIFY_TOKEN is not configured
    if (!verifyToken) {
        logger.error('CRITICAL: STRAVA_VERIFY_TOKEN not set!');
        return new NextResponse('Server Configuration Error', { status: 500 });
    }

    const receivedToken = token?.trim() ?? '';
    const expectedToken = verifyToken.trim();
    const tokensMatch = timingSafeEqualsString(receivedToken, expectedToken);

    logger.info('[Strava Webhook] Token verification:', {
        match: tokensMatch
    });

    if (mode === 'subscribe' && tokensMatch) {
        logger.info('[Strava Webhook] Verification successful');
        return new NextResponse(JSON.stringify({ 'hub.challenge': challenge }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    logger.warn('[Strava Webhook] Verification failed.', {
        mode,
        hasToken: !!token?.trim(),
    });
    return new NextResponse('Forbidden', { status: 403 });
}

export async function POST(req: NextRequest) {
    try {
        // Rate limiting check (async for Redis support)
        const clientId = getClientIdentifier(req);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.webhooks);

        if (!rateLimitResult.allowed) {
            return new NextResponse('Too Many Requests', {
                status: 429,
                headers: rateLimitHeaders(rateLimitResult)
            });
        }

        // Get raw body for bounded intake before JSON parsing/auth
        const rawBody = await readBodyWithLimit(req);
        if (rawBody === null) {
            return new NextResponse('Payload Too Large', { status: 413 });
        }

        // Parse JSON body (needed to inspect subscription_id on unsigned Strava webhooks)
        let body: unknown;
        try {
            body = JSON.parse(rawBody);
        } catch {
            return new NextResponse('Invalid JSON', { status: 400 });
        }

        const payloadRecord = (body && typeof body === 'object' && !Array.isArray(body))
            ? (body as Record<string, unknown>)
            : {};

        const authResult = authenticateWebhookPost(req, rawBody, payloadRecord);
        if (!authResult.ok) {
            logger.warn(authResult.reason);
            return new NextResponse('Forbidden', { status: 403 });
        }

        if (!isValidWebhookPayload(body)) {
            logger.error('Invalid webhook payload structure');
            return new NextResponse('Bad Request', { status: 400 });
        }

        const { object_type, aspect_type, object_id, owner_id, event_time, updates } = body;

        logger.info('Webhook received:', { object_type, aspect_type, owner_id });

        // Handle Deauthorization
        // Event: object_type='athlete', updates={ authorized: 'false' }
        if (object_type === 'athlete' && updates?.authorized === 'false') {
            logger.info(`Deauthorization received for Strava Athlete ${owner_id}`);

            const stravaId = owner_id.toString();

            // Find user connected to this Strava ID
            const account = await prisma.account.findFirst({
                where: {
                    provider: 'strava',
                    providerAccountId: stravaId
                },
                include: { user: true }
            });

            if (account) {
                // Verify with Strava before executing destructive deauth cleanup
                const status = await confirmStravaDeauthorization(account.access_token ?? account.user.stravaAccessToken, account.refresh_token ?? account.user.stravaRefreshToken, async (t) => {
                    const encAccess = encryptToken(t.access_token);
                    const encRefresh = encryptToken(t.refresh_token);
                    await prisma.account.updateMany({
                        where: { userId: account.userId, provider: 'strava' },
                        data: { access_token: encAccess, refresh_token: encRefresh, expires_at: t.expires_at },
                    });
                    await prisma.user.update({
                        where: { id: account.userId },
                        data: { stravaAccessToken: encAccess, stravaRefreshToken: encRefresh, stravaTokenExpiry: new Date(t.expires_at * 1000) },
                    });
                });
                if (status === 'active') {
                    logger.warn(`Ignoring unverified deauthorization webhook for user ${account.userId}: Strava token is still active`);
                    return new NextResponse('EVENT_RECEIVED', { status: 200 });
                }
                if (status === 'error') {
                    return new NextResponse('Upstream Verification Unavailable', { status: 503 });
                }

                if (account.user.passwordHash !== null) {
                    await prisma.$transaction(async (tx) => {
                        await tx.account.deleteMany({
                            where: { userId: account.userId, provider: 'strava' }
                        });
                        await tx.stravaWebhookJob.deleteMany({
                            where: { userId: account.userId }
                        });
                        await tx.user.update({
                            where: { id: account.userId },
                            data: {
                                stravaId: null,
                                stravaAccessToken: null,
                                stravaRefreshToken: null,
                                stravaTokenExpiry: null,
                                syncInProgress: false,
                                stravaSyncToken: null,
                                stravaSyncExpiresAt: null,
                                stravaSyncRange: null,
                            }
                        });
                        await tx.activity.updateMany({
                            where: {
                                userId: account.userId,
                                source: { not: 'STRAVA' },
                                OR: [{ stravaId: { gt: 0n } }, { stravaUpload: { not: null } }],
                            },
                            data: { stravaId: null, stravaUpload: null },
                        });
                        await tx.activity.deleteMany({
                            where: {
                                userId: account.userId,
                                source: 'STRAVA',
                                stravaId: { gt: BigInt(0) },
                            }
                        });
                    });

                    try {
                        const remainingFirst = await prisma.activity.findFirst({
                            where: { userId: account.userId },
                            orderBy: { startDate: 'asc' },
                            select: { startDate: true },
                        });
                        await prisma.dailyFitness.deleteMany({ where: { userId: account.userId } });
                        if (remainingFirst) {
                            await updateFitnessCache(account.userId, [remainingFirst]);
                        }
                    } catch {
                        // Best-effort fitness cache rebuild
                    }
                    await invalidateUserDashboardCache(account.userId).catch(() => {});
                    logger.info(`Disconnected Strava and purged Strava-sourced activities for user ${account.userId} due to Strava deauthorization.`);
                } else {
                    await prisma.$transaction([
                        prisma.apiRouteMetric.deleteMany({ where: { userId: account.userId } }),
                        prisma.errorLog.deleteMany({ where: { userId: account.userId } }),
                        prisma.sessionReplay.deleteMany({ where: { userId: account.userId } }),
                        prisma.user.delete({ where: { id: account.userId } })
                    ]);
                    await invalidateUserDashboardCache(account.userId).catch(() => {});
                    logger.info(`Deleted user ${account.userId} and telemetry due to Strava deauthorization.`);
                }
            }
        }

        // Acknowledge only after the inbox write commits. Strava retries if
        // delivery failed; the queue handles failures after acknowledgement.
        if (object_type === 'activity' && (aspect_type === 'create' || aspect_type === 'update' || aspect_type === 'delete')) {
            if (!object_id || !Number.isSafeInteger(object_id) || object_id <= 0 ||
                !event_time || !Number.isSafeInteger(event_time) || event_time <= 0) {
                return new NextResponse('Bad Request', { status: 400 });
            }
            const ownerId = owner_id.toString();
            const account = await prisma.account.findFirst({
                where: { provider: 'strava', providerAccountId: ownerId },
                select: { userId: true },
            });
            if (account && await enqueueStravaWebhook(account.userId, ownerId, object_id, event_time, aspect_type, updates)) {
                runBackgroundTask(() => scheduleStravaWebhookDrain(account.userId, aspect_type === 'delete'));
            }
        }

        return new NextResponse('EVENT_RECEIVED', { status: 200 });
    } catch (error) {
        logger.error('Webhook error:', { error: error instanceof Error ? error.message : String(error) });
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
