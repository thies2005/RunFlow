/**
 * Mobile Strava Account Link Endpoint
 *
 * POST /api/mobile/v1/auth/strava/link
 *
 * Links a Strava account (via PKCE-wrapped OAuth code) to the currently
 * authenticated RunFlow user so email/password users can connect or reconnect
 * Strava without creating a duplicate account.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser, linkStravaAccountFromCode } from '@/lib/mobile/auth';
import { checkRateLimitAsync, getClientIdentifier, rateLimitHeaders } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { serverOrigin } from '@/lib/server-origin';

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, {
            limit: 10,
            windowSeconds: 60,
            prefix: 'mobile-strava-link',
        });

        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const authUser = await getAuthenticatedUser(request);
        if (!authUser) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const rawBody = await readBodyWithLimit(request);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }

        let body: Record<string, unknown>;
        try {
            body = JSON.parse(rawBody);
        } catch {
            return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
        }

        const { code, redirectUri: providedRedirectUri, codeVerifier } = body;

        if (!code || typeof code !== 'string') {
            return NextResponse.json({ error: 'Missing or invalid authorization code' }, { status: 400 });
        }

        if (typeof codeVerifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(codeVerifier)) {
            return NextResponse.json({ error: 'Invalid PKCE codeVerifier' }, { status: 400 });
        }

        const redirectUri = `${serverOrigin()}/api/auth/strava/callback`;
        if (providedRedirectUri !== undefined && providedRedirectUri !== redirectUri) {
            return NextResponse.json({ error: 'Invalid redirect URI' }, { status: 400 });
        }

        const result = await linkStravaAccountFromCode(authUser.id, code, redirectUri, codeVerifier);
        if ('error' in result) {
            return NextResponse.json(
                { error: result.error },
                { status: result.status ?? 400 }
            );
        }

        return NextResponse.json(result, { headers: rateLimitHeaders(rateLimitResult) });
    } catch (error) {
        console.error('[Mobile Auth] Strava link error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
