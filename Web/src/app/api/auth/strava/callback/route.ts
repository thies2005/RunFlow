import { serverOrigin } from '@/lib/server-origin';
import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logging/logger';
import { encryptToken } from '@/lib/crypto';
import { consumeStravaMobilePkce, STRAVA_MOBILE_PKCE_TTL_MS } from '@/lib/mobile/stravaPkceStore';

const PKCE_ENVELOPE_PREFIX = 'pkce1.';

function wrapCodeWithPkceChallenge(code: string, codeChallenge: string, scope: string | null): string | null {
    try {
        const payload = JSON.stringify({
            c: code,
            cc: codeChallenge,
            scope,
            exp: Date.now() + STRAVA_MOBILE_PKCE_TTL_MS,
        });
        return `${PKCE_ENVELOPE_PREFIX}${encryptToken(payload)}`;
    } catch (error) {
        logger.error('Strava Callback: failed to encrypt PKCE authorization code', {
            error: error instanceof Error ? error.message : String(error),
        });
        return null;
    }
}

/**
 * Mobile flow: redirect to the app's App Link URL
 * (https://<host>/auth/app-callback). On devices where the link is verified
 * Android opens the app directly at this navigation — no custom scheme, no
 * user-activation restrictions, works from plain 302s in every browser.
 * When the app is not installed / verification is pending, the URL loads the
 * trampoline page (src/app/auth/app-callback/route.ts) with a tapped
 * "Open the app" button and a website fallback.
 */
function mobileAppCallback(baseUrl: string, params: Record<string, string>): NextResponse {
    const url = new URL('/auth/app-callback', baseUrl);
    for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
    }
    return NextResponse.redirect(url, { status: 302 });
}

export async function GET(request: NextRequest) {
    const searchParams = request.nextUrl.searchParams;
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const error = searchParams.get('error');
    const scope = searchParams.get('scope');
    const baseUrl = serverOrigin();

    if (error) {
        logger.error('Strava Callback Error', { error, state: state || 'unknown' });

        if (state?.startsWith('android_') || state?.startsWith('flutter_')) {
            return mobileAppCallback(baseUrl, { error, state });
        }

        return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(error)}`, baseUrl));
    }

    if (!code) {
        logger.error('Strava Callback Missing Code', { state: state || 'unknown', url: request.url });

        if (state?.startsWith('android_') || state?.startsWith('flutter_')) {
            return mobileAppCallback(baseUrl, { error: 'missing_code', state });
        }

        return NextResponse.redirect(new URL('/login?error=missing_code', baseUrl));
    }

    const isFlutter = state?.startsWith('flutter_');
    const isAndroid = state?.startsWith('android_');
    const isMobile = isFlutter || isAndroid;

    if (isMobile) {
        const pkceRecord = await consumeStravaMobilePkce(state);
        if (!pkceRecord) {
            logger.warn('Strava Callback: unknown, expired, or reused mobile state', { state });
            return mobileAppCallback(baseUrl, { error: 'invalid_state', ...(state ? { state } : {}) });
        }

        logger.info('Strava Callback Mobile Flow (app link)', { state });

        const outgoingCode = wrapCodeWithPkceChallenge(code, pkceRecord.codeChallenge, scope);
        if (!outgoingCode) {
            return mobileAppCallback(baseUrl, { error: 'pkce_wrap_failed', ...(state ? { state } : {}) });
        }
        const params: Record<string, string> = { code: outgoingCode };
        if (state) params.state = state;
        if (scope) params.scope = scope;
        return mobileAppCallback(baseUrl, params);
    }

    logger.info('Strava Callback Web Flow', { state: state || 'unknown' });

    const nextAuthCallbackUrl = new URL('/api/auth/callback/strava', baseUrl);
    nextAuthCallbackUrl.searchParams.set('code', code);
    if (state) {
        nextAuthCallbackUrl.searchParams.set('state', state);
    }
    if (scope !== null) {
        nextAuthCallbackUrl.searchParams.set('scope', scope);
    }

    return NextResponse.redirect(nextAuthCallbackUrl);
}
