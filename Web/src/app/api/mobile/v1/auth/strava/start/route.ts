import { NextRequest, NextResponse } from 'next/server';
import { serverOrigin } from '@/lib/server-origin';
import { checkRateLimitAsync, getClientIdentifier, rateLimitHeaders } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import {
    isValidMobilePlatform,
    isValidPkceChallenge,
    storeStravaMobilePkce,
    type MobileStravaPlatform,
} from '@/lib/mobile/stravaPkceStore';

const STRAVA_MOBILE_SCOPE = 'read,activity:read_all,activity:write,profile:read_all';
const START_BODY_LIMIT_BYTES = 8 * 1024;

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimit = await checkRateLimitAsync(clientId, {
            limit: 20,
            windowSeconds: 60,
            prefix: 'mobile-strava-start',
        });

        if (!rateLimit.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimit) },
            );
        }

        const rawBody = await readBodyWithLimit(request, START_BODY_LIMIT_BYTES);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }

        let body: Record<string, unknown>;
        try {
            const parsed = JSON.parse(rawBody);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
            }
            body = parsed as Record<string, unknown>;
        } catch {
            return NextResponse.json({ error: 'Malformed JSON payload' }, { status: 400 });
        }

        const { codeChallenge, platform: rawPlatform } = body;

        if (!isValidPkceChallenge(codeChallenge)) {
            return NextResponse.json(
                { error: 'Valid PKCE codeChallenge is required' },
                { status: 400 },
            );
        }

        let platform: MobileStravaPlatform = 'android';
        if (rawPlatform !== undefined) {
            if (!isValidMobilePlatform(rawPlatform)) {
                return NextResponse.json(
                    { error: 'platform must be "android" or "flutter"' },
                    { status: 400 },
                );
            }
            platform = rawPlatform;
        }

        const { state } = await storeStravaMobilePkce(codeChallenge, platform);

        let authUrl: string | undefined;
        try {
            const stravaClientId = process.env.STRAVA_CLIENT_ID;
            if (stravaClientId) {
                const redirectUri = `${serverOrigin()}/api/auth/strava/callback`;
                const url = new URL('https://www.strava.com/oauth/authorize');
                url.searchParams.set('client_id', stravaClientId);
                url.searchParams.set('redirect_uri', redirectUri);
                url.searchParams.set('response_type', 'code');
                url.searchParams.set('approval_prompt', 'force');
                url.searchParams.set('scope', STRAVA_MOBILE_SCOPE);
                url.searchParams.set('state', state);
                authUrl = url.toString();
            }
        } catch {
            // If canonical origin is unavailable, still return state so the client can construct the URL.
        }

        return NextResponse.json(
            {
                state,
                ...(authUrl ? { authUrl } : {}),
            },
            { status: 200, headers: rateLimitHeaders(rateLimit) },
        );
    } catch {
        return NextResponse.json(
            { error: 'Failed to start Strava authorization' },
            { status: 500 },
        );
    }
}
