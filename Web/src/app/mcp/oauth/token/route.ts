import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { checkRateLimitAsync, getClientIdentifier, rateLimitHeaders } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import {
    hashToken,
    verifyPkce,
    verifyClientSecret,
    issueOAuthTokenPair,
    refreshOAuthTokenPair,
    isUserPaidPremium,
    OAuthTokenError,
} from '@/lib/mcp/oauth';

const MAX_TOKEN_BODY_BYTES = 64 * 1024;

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const TOKEN_RESPONSE_HEADERS = {
    ...CORS_HEADERS,
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
};

export async function OPTIONS() {
    return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
    });
}

export async function POST(request: NextRequest) {
    try {
        const clientIdentifier = getClientIdentifier(request);
        const rateLimit = await checkRateLimitAsync(clientIdentifier, {
            limit: 30,
            windowSeconds: 60,
            prefix: 'mcp-oauth-token',
        });
        if (!rateLimit.allowed) {
            return NextResponse.json(
                { error: 'slow_down', error_description: 'Too many token requests. Please retry shortly.' },
                {
                    status: 429,
                    headers: {
                        ...TOKEN_RESPONSE_HEADERS,
                        ...rateLimitHeaders(rateLimit),
                    },
                }
            );
        }

        const rawBody = await readBodyWithLimit(request, MAX_TOKEN_BODY_BYTES);
        if (rawBody === null) {
            return NextResponse.json(
                { error: 'invalid_request', error_description: 'Request body too large' },
                { status: 413, headers: CORS_HEADERS }
            );
        }

        let params: Record<string, string> = {};
        const contentType = request.headers.get('content-type') || '';

        if (contentType.includes('application/json')) {
            try {
                const json = JSON.parse(rawBody);
                if (!json || typeof json !== 'object' || Array.isArray(json)) {
                    return NextResponse.json(
                        { error: 'invalid_request', error_description: 'Malformed JSON payload' },
                        { status: 400, headers: CORS_HEADERS }
                    );
                }
                for (const [k, v] of Object.entries(json)) {
                    if (v !== undefined && v !== null) params[k] = String(v);
                }
            } catch {
                return NextResponse.json(
                    { error: 'invalid_request', error_description: 'Malformed JSON payload' },
                    { status: 400, headers: CORS_HEADERS }
                );
            }
        } else {
            // Safe form parsing: URLSearchParams over bounded raw text never throws on
            // odd client payloads, unlike request.formData()
            for (const [key, value] of new URLSearchParams(rawBody).entries()) {
                params[key] = value;
            }
        }

        // RFC 6749 §2.3.1 (client_secret_basic): decode client_id/client_secret
        // from the HTTP Basic authorization header when not present in the body
        const authHeader = request.headers.get('authorization');
        if (authHeader && /^Basic\s+\S+/i.test(authHeader)) {
            try {
                const decoded = Buffer.from(authHeader.replace(/^Basic\s+/i, ''), 'base64').toString('utf-8');
                const separatorIndex = decoded.indexOf(':');
                if (separatorIndex >= 0) {
                    const basicClientId = decoded.slice(0, separatorIndex);
                    const basicClientSecret = decoded.slice(separatorIndex + 1);
                    if (!params.client_id && basicClientId) {
                        params.client_id = decodeURIComponent(basicClientId);
                    }
                    if (!params.client_secret && basicClientSecret) {
                        params.client_secret = decodeURIComponent(basicClientSecret);
                    }
                }
            } catch {
                // Malformed Basic header: fall through to body-provided credentials
            }
        }

        const grantType = params.grant_type;
        const clientId = params.client_id;

        if (!clientId) {
            return NextResponse.json(
                { error: 'invalid_client', error_description: 'client_id is required' },
                { status: 400, headers: CORS_HEADERS }
            );
        }

        // RFC 6749 §2.3: confidential clients must authenticate with the secret
        // issued at registration (Basic header or body, both parsed above)
        const oauthClient = await prisma.mcpOAuthClient.findUnique({ where: { clientId } });
        if (oauthClient?.clientSecretHash) {
            const providedSecret = params.client_secret;
            if (!providedSecret || !verifyClientSecret(providedSecret, oauthClient.clientSecretHash)) {
                return NextResponse.json(
                    { error: 'invalid_client', error_description: 'Client authentication failed' },
                    {
                        status: 401,
                        headers: {
                            ...CORS_HEADERS,
                            'Cache-Control': 'no-store',
                            ...(authHeader ? { 'WWW-Authenticate': 'Basic realm="mcp"' } : {}),
                        },
                    }
                );
            }
        }

        if (
            (grantType === 'authorization_code' || grantType === 'refresh_token') &&
            oauthClient &&
            Array.isArray(oauthClient.grantTypes) &&
            !oauthClient.grantTypes.includes(grantType)
        ) {
            return NextResponse.json(
                { error: 'unauthorized_client', error_description: `Client is not authorized for grant_type "${grantType}"` },
                { status: 400, headers: TOKEN_RESPONSE_HEADERS }
            );
        }

        if (grantType === 'authorization_code') {
            const code = params.code;
            const redirectUri = params.redirect_uri;
            const codeVerifier = params.code_verifier;

            if (!code || !redirectUri || !codeVerifier) {
                return NextResponse.json(
                    {
                        error: 'invalid_request',
                        error_description: 'code, redirect_uri, and code_verifier are required for authorization_code grant',
                    },
                    { status: 400, headers: CORS_HEADERS }
                );
            }

            if (typeof codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
                return NextResponse.json(
                    { error: 'invalid_grant', error_description: 'Invalid code_verifier format' },
                    { status: 400, headers: CORS_HEADERS }
                );
            }

            const codeHash = hashToken(code);
            const now = new Date();

            const lookupCode = await prisma.mcpOAuthCode.findUnique({
                where: { codeHash },
                select: { userId: true, clientId: true, redirectUri: true, usedAt: true, expiresAt: true },
            });

            if (
                !lookupCode ||
                lookupCode.clientId !== clientId ||
                lookupCode.redirectUri !== redirectUri ||
                lookupCode.usedAt !== null ||
                lookupCode.expiresAt <= now
            ) {
                return NextResponse.json(
                    {
                        error: 'invalid_grant',
                        error_description: 'Authorization code is invalid, expired, or already used',
                    },
                    { status: 400, headers: CORS_HEADERS }
                );
            }

            // Serialize code claim + token issuance against concurrent revoke-all under the user lock
            const exchangeOutcome = await prisma.$transaction(async (tx) => {
                await lockHealthDataUser(tx, lookupCode.userId);

                const claimed = await tx.mcpOAuthCode.updateMany({
                    where: {
                        codeHash,
                        clientId,
                        redirectUri,
                        usedAt: null,
                        expiresAt: { gt: now },
                    },
                    data: { usedAt: now },
                });

                if (claimed.count !== 1) {
                    return {
                        status: 400 as const,
                        error: 'invalid_grant',
                        errorDescription: 'Authorization code is invalid, expired, or already used',
                    };
                }

                const codeRecord = await tx.mcpOAuthCode.findUnique({
                    where: { codeHash },
                    include: {
                        user: {
                            select: {
                                id: true,
                                isAdmin: true,
                                aiSettings: {
                                    select: {
                                        usageTier: true,
                                    },
                                },
                            },
                        },
                    },
                });

                if (!codeRecord) {
                    return {
                        status: 400 as const,
                        error: 'invalid_grant',
                        errorDescription: 'Authorization code record not found',
                    };
                }

                if (codeRecord.codeChallengeMethod && codeRecord.codeChallengeMethod !== 'S256') {
                    return {
                        status: 400 as const,
                        error: 'invalid_grant',
                        errorDescription: 'Only S256 code_challenge_method is supported',
                    };
                }

                // Verify PKCE S256 using timing-safe comparison
                const isPkceValid = verifyPkce(codeVerifier, codeRecord.codeChallenge);
                if (!isPkceValid) {
                    return {
                        status: 400 as const,
                        error: 'invalid_grant',
                        errorDescription: 'PKCE code_verifier verification failed',
                    };
                }

                // Verify user still has Paid Premium access
                if (!isUserPaidPremium(codeRecord.user)) {
                    return {
                        status: 403 as const,
                        error: 'unauthorized_client',
                        errorDescription: 'RunFlow Personal MCP requires an active Paid Premium account (Tier 2/3).',
                    };
                }

                const tokens = await issueOAuthTokenPair(
                    {
                        clientId: codeRecord.clientId,
                        userId: codeRecord.userId,
                        scope: codeRecord.scope,
                    },
                    tx,
                );

                return { status: 200 as const, tokens };
            });

            if (exchangeOutcome.status !== 200) {
                return NextResponse.json(
                    { error: exchangeOutcome.error, error_description: exchangeOutcome.errorDescription },
                    { status: exchangeOutcome.status, headers: CORS_HEADERS }
                );
            }

            const { tokens } = exchangeOutcome;

            return NextResponse.json(
                {
                    access_token: tokens.accessToken,
                    token_type: 'Bearer',
                    expires_in: tokens.expiresIn,
                    refresh_token: tokens.refreshToken,
                    scope: tokens.scope,
                },
                { status: 200, headers: TOKEN_RESPONSE_HEADERS }
            );
        }

        if (grantType === 'refresh_token') {
            const refreshToken = params.refresh_token;
            if (!refreshToken) {
                return NextResponse.json(
                    { error: 'invalid_request', error_description: 'refresh_token is required' },
                    { status: 400, headers: TOKEN_RESPONSE_HEADERS }
                );
            }

            const tokens = await refreshOAuthTokenPair(refreshToken, clientId);

            return NextResponse.json(
                {
                    access_token: tokens.accessToken,
                    token_type: 'Bearer',
                    expires_in: tokens.expiresIn,
                    refresh_token: tokens.refreshToken,
                    scope: tokens.scope,
                },
                { status: 200, headers: TOKEN_RESPONSE_HEADERS }
            );
        }

        return NextResponse.json(
            { error: 'unsupported_grant_type', error_description: 'Unsupported grant type' },
            { status: 400, headers: TOKEN_RESPONSE_HEADERS }
        );
    } catch (error: any) {
        console.error('OAuth token endpoint error:', error);
        const safeDescription = error instanceof OAuthTokenError ? error.message : 'Token exchange failed';
        return NextResponse.json(
            { error: 'invalid_grant', error_description: safeDescription },
            { status: 400, headers: TOKEN_RESPONSE_HEADERS }
        );
    }
}
