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

type RotatedTokens = { access_token: string; refresh_token: string; expires_at: number };

// An access-token 401 can just mean expiry. Only Strava's specific refresh-token
// rejection establishes revocation, never a client error or a local failure.
async function confirmStravaDeauthorization(
    encryptedAccessToken: string | null,
    encryptedRefreshToken: string | null,
): Promise<'revoked' | 'active' | 'error' | RotatedTokens> {
    try {
        if (encryptedAccessToken !== null) {
            const accessToken = decryptToken(encryptedAccessToken);
            if (!accessToken.trim()) return 'error';
            const athlete = await fetch('https://www.strava.com/api/v3/athlete', {
                headers: { Authorization: `Bearer ${accessToken}` },
                signal: AbortSignal.timeout(5000),
            });
            if (athlete.ok) return 'active';
            if (athlete.status !== 401) return 'error';
        }

        const { STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET } = process.env;
        if (!encryptedRefreshToken || !STRAVA_CLIENT_ID?.trim() || !STRAVA_CLIENT_SECRET?.trim()) return 'error';
        const refreshToken = decryptToken(encryptedRefreshToken);
        if (!refreshToken.trim()) return 'error';
        const res = await fetch('https://www.strava.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: STRAVA_CLIENT_ID,
                client_secret: STRAVA_CLIENT_SECRET,
                grant_type: 'refresh_token',
                refresh_token: refreshToken,
            }),
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok && res.status !== 400 && res.status !== 401) return 'error';
        const data = await res.json();
        if (!res.ok) {
            const errors = data?.errors;
            return !data?.error && Array.isArray(errors) && errors.length === 1 &&
                errors[0]?.resource === 'RefreshToken' && errors[0].field === 'refresh_token' &&
                errors[0].code === 'invalid' ? 'revoked' : 'error';
        }
        if (typeof data?.access_token !== 'string' || !data.access_token.trim() ||
            typeof data.refresh_token !== 'string' || !data.refresh_token.trim() ||
            !Number.isSafeInteger(data.expires_at) || data.expires_at <= 0) return 'error';
        return data;
    } catch {
        logger.warn('[Strava Webhook] Could not verify Strava deauthorization');
        return 'error';
    }
}

async function handleDeauthorization(stravaId: string) {
    const identity = { provider: 'strava', providerAccountId: stravaId };
    const link = await prisma.account.findFirst({
        where: identity,
        select: { id: true, userId: true },
    });
    if (!link) return;
    const { userId } = link;
    const result = await prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['strava-refresh', userId])}, 0))`;
        const key = { ...identity, id: link.id, userId };
        const onlyLink = { accounts: { none: { provider: 'strava', id: { not: link.id } } } };
        const account = await tx.account.findFirst({
            where: { ...key, user: onlyLink },
            select: {
                access_token: true, refresh_token: true, expires_at: true,
                user: { select: { stravaId: true, stravaAccessToken: true, stravaRefreshToken: true, stravaTokenExpiry: true } },
            },
        });
        if (!account || (account.user.stravaId !== null && account.user.stravaId !== stravaId)) return;
        const status = await confirmStravaDeauthorization(
            account.access_token ?? account.user.stravaAccessToken,
            account.refresh_token ?? account.user.stravaRefreshToken,
        );
        if (status === 'active' || status === 'error') return status;

        // Some sign-in paths can replace credentials without taking the refresh
        // lock. Pin both rows and recheck the exact grant before either write.
        await tx.$executeRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        await tx.$executeRaw`SELECT "id" FROM "Account" WHERE "id" = ${link.id} FOR UPDATE`;
        const current = await tx.account.findFirst({
            where: {
                ...key, access_token: account.access_token, refresh_token: account.refresh_token, expires_at: account.expires_at,
                user: { ...account.user, ...onlyLink },
            },
            select: { user: { select: { passwordHash: true } } },
        });
        if (!current) return;

        if (status !== 'revoked') {
            const access = encryptToken(status.access_token);
            const refresh = encryptToken(status.refresh_token);
            await tx.account.update({
                where: { id: link.id },
                data: { access_token: access, refresh_token: refresh, expires_at: status.expires_at },
            });
            await tx.user.update({
                where: { id: userId },
                data: { stravaAccessToken: access, stravaRefreshToken: refresh, stravaTokenExpiry: new Date(status.expires_at * 1000) },
            });
            return 'active';
        }

        if (current.user.passwordHash === null) {
            await tx.apiRouteMetric.deleteMany({ where: { userId } });
            await tx.errorLog.deleteMany({ where: { userId } });
            await tx.sessionReplay.deleteMany({ where: { userId } });
            await tx.user.delete({ where: { id: userId } });
            return 'deleted';
        }

        await tx.account.delete({ where: { id: link.id } });
        await tx.stravaWebhookJob.deleteMany({ where: { userId } });
        await tx.user.update({
            where: { id: userId },
            data: {
                stravaId: null,
                stravaAccessToken: null,
                stravaRefreshToken: null,
                stravaTokenExpiry: null,
                syncInProgress: false,
                stravaSyncToken: null,
                stravaSyncExpiresAt: null,
                stravaSyncRange: null,
            },
        });
        await tx.activity.updateMany({
            where: {
                userId,
                source: { not: 'STRAVA' },
                OR: [{ stravaId: { gt: 0n } }, { stravaUpload: { not: null } }],
            },
            data: { stravaId: null, stravaUpload: null },
        });
        await tx.activity.deleteMany({
            where: { userId, source: 'STRAVA', stravaId: { gt: 0n } },
        });
        return 'disconnected';
    }, { timeout: 25_000 });

    if (result === 'disconnected') {
        try {
            const remainingFirst = await prisma.activity.findFirst({
                where: { userId },
                orderBy: { startDate: 'asc' },
                select: { startDate: true },
            });
            await prisma.dailyFitness.deleteMany({ where: { userId } });
            if (remainingFirst) await updateFitnessCache(userId, [remainingFirst]);
        } catch {
            // Best-effort fitness cache rebuild
        }
    }
    if (result === 'disconnected' || result === 'deleted') {
        await invalidateUserDashboardCache(userId).catch(() => {});
        logger.info(`Strava deauthorization completed for user ${userId}`, { result });
    }
    return result;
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

            if (await handleDeauthorization(owner_id.toString()) === 'error') {
                return new NextResponse('Upstream Verification Unavailable', { status: 503 });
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
