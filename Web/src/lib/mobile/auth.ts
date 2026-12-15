/**
 * Mobile Authentication Utilities
 * 
 * Provides JWT-based authentication for the mobile app.
 * Web app continues to use NextAuth session-based auth.
 */

import { SignJWT, jwtVerify, JWTPayload } from 'jose';
import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import crypto from 'crypto';
import { logger } from '@/lib/logging/logger';
import { isSignupAllowed } from '@/lib/auth/signupSettings';

// JWT configuration - uses lazy initialization to avoid build-time errors
let _jwtSecret: Uint8Array | null = null;

function getJwtSecret(): Uint8Array {
    if (_jwtSecret) return _jwtSecret;

    const secret = process.env.JWT_SECRET;
    if (!secret && process.env.NODE_ENV === 'production') {
        throw new Error(
            '[SECURITY] JWT_SECRET environment variable is required in production. ' +
            'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"'
        );
    }

    _jwtSecret = new TextEncoder().encode(
        secret || crypto.randomBytes(32).toString('base64')
    );
    if (!secret) {
        console.warn('[SECURITY] JWT_SECRET not set. Using random ephemeral secret (tokens will not survive restarts).');
    }
    return _jwtSecret;
}

const JWT_ISSUER = 'runflow';
const JWT_AUDIENCE = 'runflow-mobile';



// Token expiry durations
const ACCESS_TOKEN_EXPIRY = process.env.JWT_ACCESS_EXPIRY || '24h';
const REFRESH_TOKEN_EXPIRY = process.env.JWT_REFRESH_EXPIRY || '30d';

/**
 * JWT payload structure for RunFlow tokens
 */
export interface RunFlowJWTPayload extends JWTPayload {
    userId: string;
    type: 'access' | 'refresh';
    tokenVersion?: number;
}

/**
 * Authenticated user result from either session or JWT
 */
export interface AuthenticatedUser {
    id: string;
    email?: string | null;
    name?: string | null;
    image?: string | null;
    authMethod: 'session' | 'jwt';
}

/**
 * Sign a new access token for the given user
 */
export async function signAccessToken(userId: string, tokenVersion: number): Promise<string> {
    return new SignJWT({ userId, type: 'access' as const, tokenVersion })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(ACCESS_TOKEN_EXPIRY)
        .sign(getJwtSecret());
}

export function hashMobileRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Sign a new refresh token for the given user
 */
export async function signRefreshToken(
    userId: string,
    tokenVersion: number,
    familyId?: string
): Promise<string> {
    return new SignJWT({
        userId,
        type: 'refresh' as const,
        tokenVersion,
        jti: crypto.randomUUID(),
        ...(familyId ? { familyId } : {}),
    })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(REFRESH_TOKEN_EXPIRY)
        .sign(getJwtSecret());
}

/**
 * Verify and decode a JWT token
 * @returns The decoded payload or null if invalid
 */
export async function verifyJWT(token: string): Promise<RunFlowJWTPayload | null> {
    try {
        const { payload } = await jwtVerify(token, getJwtSecret(), {
            algorithms: ['HS256'],
            issuer: JWT_ISSUER,
            audience: JWT_AUDIENCE,
        });
        return payload as RunFlowJWTPayload;
    } catch (error) {
        logger.warn('[Mobile Auth] JWT verification failed', {
            error: error instanceof Error ? error.message : String(error),
        });
        return null;
    }
}

/**
 * Extract Bearer token from Authorization header (case-insensitive per RFC 7235)
 */
function extractBearerHeader(request: NextRequest | Request): { present: boolean; token: string | null } {
    const authHeader = request.headers.get('authorization');
    if (!authHeader || !/^bearer(?:\s|$)/i.test(authHeader)) {
        return { present: false, token: null };
    }
    const match = authHeader.match(/^bearer\s+(.+)$/i);
    const token = match ? match[1].trim() : '';
    return { present: true, token: token.length > 0 ? token : null };
}

/**
 * Unified authentication helper
 * 
 * Supports both:
 * - NextAuth session (web app with cookies)
 * - JWT Bearer token (mobile app)
 * 
 * @returns AuthenticatedUser or null if not authenticated
 */
export async function getAuthenticatedUser(
    request: NextRequest | Request
): Promise<AuthenticatedUser | null> {
    // Try JWT authentication first (mobile). Any Authorization: Bearer header
    // (including empty/malformed ones) fails closed and never falls through to cookies.
    const bearer = extractBearerHeader(request);
    if (bearer.present) {
        if (!bearer.token) {
            return null;
        }
        const bearerToken = bearer.token;
        const payload = await verifyJWT(bearerToken);
        if (payload && payload.type === 'access' && payload.userId) {
            // Verify user exists in database
            const user = await prisma.user.findUnique({
                where: { id: payload.userId },
                select: { id: true, email: true, name: true, image: true, emailVerified: true, tokenVersion: true }
            });

            if (user) {
                // Enforce token-version-based revocation: tokens omitting tokenVersion
                // default to version 0 (matching web NextAuth session handling).
                const boundVersion = typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0;
                if (user.tokenVersion !== boundVersion) {
                    return null;
                }

                return {
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    image: user.image,
                    authMethod: 'jwt'
                };
            }
        }
        // Invalid JWT - don't fall through to session auth
        return null;
    }

    // Fall back to NextAuth session (web)
    try {
        const session = await auth();
        if (session?.user?.id) {
            return {
                id: session.user.id,
                email: session.user.email,
                name: session.user.name,
                image: session.user.image,
                authMethod: 'session'
            };
        }
    } catch (error) {
        logger.error('[Mobile Auth] Session check failed', {
            error: error instanceof Error ? error.message : String(error),
        });
    }

    return null;
}

/**
 * Generate both access and refresh tokens for a user and persist the refresh
 * token hash in its token family for single-use rotation and replay revocation.
 */
export async function generateTokenPair(
    userId: string,
    tokenVersion: number,
    options?: { familyId?: string }
): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
}> {
    const familyId = options?.familyId || crypto.randomUUID();
    const [accessToken, refreshToken] = await Promise.all([
        signAccessToken(userId, tokenVersion),
        signRefreshToken(userId, tokenVersion, familyId),
    ]);

    const refreshExpiresAt = new Date(Date.now() + parseExpiryToSeconds(REFRESH_TOKEN_EXPIRY) * 1000);
    await prisma.mobileRefreshToken.create({
        data: {
            tokenHash: hashMobileRefreshToken(refreshToken),
            familyId,
            userId,
            expiresAt: refreshExpiresAt,
        },
    });

    // Parse expiry to seconds
    const expiresIn = parseExpiryToSeconds(ACCESS_TOKEN_EXPIRY);

    return {
        accessToken,
        refreshToken,
        expiresIn
    };
}

/**
 * Parse expiry string (e.g., '24h', '30d') to seconds
 */
function parseExpiryToSeconds(expiry: string): number {
    const match = expiry.match(/^(\d+)([smhd])$/);
    if (!match) return 86400; // Default 24 hours

    const value = parseInt(match[1], 10);
    const unit = match[2];

    switch (unit) {
        case 's': return value;
        case 'm': return value * 60;
        case 'h': return value * 60 * 60;
        case 'd': return value * 60 * 60 * 24;
        default: return 86400;
    }
}

/**
 * Exchange Strava OAuth code for RunFlow JWT tokens
 * 
 * This is used by the mobile app after the user completes Strava OAuth.
 * The app sends the authorization code and we:
 * 1. Exchange it with Strava for access/refresh tokens
 * 2. Create or update the user in our database
 * 3. Return our own JWT tokens for API access
 */
export async function exchangeStravaCodeForTokens(
    code: string,
    redirectUri: string,
    codeVerifier?: string
): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    user: { id: string; name: string | null; email: string | null; image: string | null; emailVerified: Date | null; tokenVersion: number };
} | { error: string }> {
    try {
        if (!process.env.STRAVA_CLIENT_ID || !process.env.STRAVA_CLIENT_SECRET) {
            console.error('[Mobile Auth] Missing Strava API credentials');
            return { error: 'Server configuration error' };
        }

        if (!code || !code.startsWith('pkce1.')) {
            return { error: 'Invalid authorization code: PKCE envelope required' };
        }
        if (!codeVerifier) {
            return { error: 'Missing PKCE codeVerifier' };
        }
        const { decryptToken } = await import('@/lib/crypto');
        let parsed: { c?: string; cc?: string; scope?: string | null; exp?: number };
        try {
            parsed = JSON.parse(decryptToken(code.slice('pkce1.'.length)));
        } catch {
            return { error: 'Invalid authorization code' };
        }
        if (!parsed.c || !parsed.cc || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
            return { error: 'Expired or invalid authorization code' };
        }
        const computedChallenge = crypto
            .createHash('sha256')
            .update(codeVerifier, 'ascii')
            .digest('base64url');
        const a = Buffer.from(computedChallenge);
        const b = Buffer.from(parsed.cc);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            return { error: 'PKCE verification failed' };
        }
        const stravaCode = parsed.c;

        // Exchange code with Strava
        const stravaResponse = await fetch('https://www.strava.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: process.env.STRAVA_CLIENT_ID,
                client_secret: process.env.STRAVA_CLIENT_SECRET,
                code: stravaCode,
                grant_type: 'authorization_code',
                redirect_uri: redirectUri
            })
        });

        if (!stravaResponse.ok) {
            const error = await stravaResponse.text();
            console.error('[Mobile Auth] Strava token exchange failed:', error);
            return { error: 'Failed to exchange code with Strava' };
        }

        const stravaData = await stravaResponse.json();
        const { access_token, refresh_token, expires_at, athlete } = stravaData;

        // Use the grant bound to the code, never the requested permissions.
        const scope = parsed.scope ?? (typeof stravaData.scope === 'string' ? stravaData.scope : '');

        if (!athlete?.id) {
            return { error: 'Invalid Strava response' };
        }

        // Import encryption utilities
        const { encryptToken } = await import('@/lib/crypto');

        // Find or create user
        // Check both User.stravaId (mobile login) and Account.providerAccountId (web login via NextAuth)
        const stravaId = String(athlete.id);

        // First try: Find by User.stravaId (mobile-created users)
        let user = await prisma.user.findUnique({
            where: { stravaId },
            select: { id: true, name: true, email: true, image: true, emailVerified: true, tokenVersion: true }
        });

        // Second try: Find by Account.providerAccountId (web-created users via NextAuth)
        if (!user) {
            const existingAccount = await prisma.account.findFirst({
                where: {
                    provider: 'strava',
                    providerAccountId: stravaId
                },
                select: {
                    userId: true,
                    user: {
                        select: { id: true, name: true, email: true, image: true, emailVerified: true, tokenVersion: true }
                    }
                }
            });

            if (existingAccount) {
                user = existingAccount.user;

                // Backfill User.stravaId for future lookups
                await prisma.user.update({
                    where: { id: user.id },
                    data: { stravaId }
                });
                logger.info(`[Mobile Auth] Linked existing user ${user.id} with stravaId ${stravaId}`);
            }
        }

        if (!user) {
            if (!(await isSignupAllowed())) {
                return { error: 'New account registration is currently disabled.' };
            }

            // Create new user. Email is unique — if another account (e.g. an
            // email-login user) already holds the Strava email, retry without
            // it instead of failing the whole sign-in.
            const baseData = {
                stravaId,
                name: `${athlete.firstname || ''} ${athlete.lastname || ''}`.trim() || null,
                image: athlete.profile || null,
                stravaAccessToken: encryptToken(access_token),
                stravaRefreshToken: encryptToken(refresh_token),
                stravaTokenExpiry: new Date(expires_at * 1000)
            };
            try {
                user = await prisma.user.create({
                    data: {
                        ...baseData,
                        // Present when the app's OAuth scope includes profile:read_all
                        ...(athlete.email ? { email: athlete.email } : {})
                    },
                    select: { id: true, name: true, email: true, image: true, emailVerified: true, tokenVersion: true }
                });
            } catch (e) {
                if (e && typeof e === 'object' && 'code' in e && (e as { code?: string }).code === 'P2002' && athlete.email) {
                    user = await prisma.user.create({
                        data: baseData,
                        select: { id: true, name: true, email: true, image: true, emailVerified: true, tokenVersion: true }
                    });
                } else {
                    throw e;
                }
            }

            // Create Account record for NextAuth compatibility
            await prisma.account.create({
                data: {
                    userId: user.id,
                    type: 'oauth',
                    provider: 'strava',
                    providerAccountId: stravaId,
                    access_token: encryptToken(access_token),
                    refresh_token: encryptToken(refresh_token),
                    expires_at,
                    token_type: 'Bearer',
                    scope
                }
            });
        } else {
            // Update existing user's tokens; guard against P2002 if athlete.email collides with another account
            const updateBaseData = {
                stravaAccessToken: encryptToken(access_token),
                stravaRefreshToken: encryptToken(refresh_token),
                stravaTokenExpiry: new Date(expires_at * 1000),
                image: athlete.profile || undefined,
                name: (`${athlete.firstname || ''} ${athlete.lastname || ''}`.trim()) || undefined,
            };
            try {
                await prisma.user.update({
                    where: { stravaId },
                    data: {
                        ...updateBaseData,
                        ...(!user.email && athlete.email ? { email: athlete.email } : {})
                    }
                });
            } catch (e) {
                if (e && typeof e === 'object' && 'code' in e && (e as { code?: string }).code === 'P2002') {
                    await prisma.user.update({
                        where: { stravaId },
                        data: updateBaseData
                    });
                } else {
                    throw e;
                }
            }

            // Update or recreate Account record so Strava refresh/upload never fails silently
            const encryptedAccess = encryptToken(access_token);
            const encryptedRefresh = encryptToken(refresh_token);
            const updatedAccount = await prisma.account.updateMany({
                where: {
                    userId: user.id,
                    provider: 'strava'
                },
                data: {
                    access_token: encryptedAccess,
                    refresh_token: encryptedRefresh,
                    expires_at,
                    scope
                }
            });
            if (updatedAccount?.count === 0) {
                await prisma.account.create({
                    data: {
                        userId: user.id,
                        type: 'oauth',
                        provider: 'strava',
                        providerAccountId: stravaId,
                        access_token: encryptedAccess,
                        refresh_token: encryptedRefresh,
                        expires_at,
                        token_type: 'Bearer',
                        scope,
                    }
                });
            }
        }

        // Generate our JWT tokens
        const tokens = await generateTokenPair(user.id, user.tokenVersion);

        return {
            ...tokens,
            user
        };
    } catch (error) {
        console.error('[Mobile Auth] Token exchange error:', error);
        return { error: 'Internal server error during authentication' };
    }
}

/**
 * Link a Strava OAuth authorization code (PKCE-wrapped) to an already-authenticated
 * RunFlow user without creating a duplicate account.
 */
export async function linkStravaAccountFromCode(
    userId: string,
    code: string,
    redirectUri: string,
    codeVerifier: string
): Promise<{
    stravaConnected: true;
    stravaHasWriteScope: boolean;
    stravaId: string;
} | { error: string; status?: number }> {
    try {
        if (!process.env.STRAVA_CLIENT_ID || !process.env.STRAVA_CLIENT_SECRET) {
            console.error('[Mobile Auth] Missing Strava API credentials');
            return { error: 'Server configuration error', status: 500 };
        }

        if (!code || !code.startsWith('pkce1.')) {
            return { error: 'Invalid authorization code: PKCE envelope required', status: 400 };
        }
        if (!codeVerifier) {
            return { error: 'Missing PKCE codeVerifier', status: 400 };
        }

        const { decryptToken, encryptToken } = await import('@/lib/crypto');
        let parsed: { c?: string; cc?: string; scope?: string | null; exp?: number };
        try {
            parsed = JSON.parse(decryptToken(code.slice('pkce1.'.length)));
        } catch {
            return { error: 'Invalid authorization code', status: 400 };
        }
        if (!parsed.c || !parsed.cc || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
            return { error: 'Expired or invalid authorization code', status: 400 };
        }

        const computedChallenge = crypto
            .createHash('sha256')
            .update(codeVerifier, 'ascii')
            .digest('base64url');
        const a = Buffer.from(computedChallenge);
        const b = Buffer.from(parsed.cc);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            return { error: 'PKCE verification failed', status: 401 };
        }

        const stravaResponse = await fetch('https://www.strava.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: process.env.STRAVA_CLIENT_ID,
                client_secret: process.env.STRAVA_CLIENT_SECRET,
                code: parsed.c,
                grant_type: 'authorization_code',
                redirect_uri: redirectUri,
            }),
        });

        if (!stravaResponse.ok) {
            const error = await stravaResponse.text();
            console.error('[Mobile Auth] Strava token exchange failed (link):', error);
            return { error: 'Failed to exchange code with Strava', status: 401 };
        }

        const stravaData = await stravaResponse.json();
        const { access_token, refresh_token, expires_at, athlete } = stravaData;
        const scope = parsed.scope ?? (typeof stravaData.scope === 'string' ? stravaData.scope : '');

        if (!athlete?.id) {
            return { error: 'Invalid Strava response', status: 400 };
        }

        const stravaId = String(athlete.id);

        // Prevent hijacking a Strava identity already linked to another RunFlow account
        const [existingUserByStrava, existingAccount] = await Promise.all([
            prisma.user.findUnique({
                where: { stravaId },
                select: { id: true },
            }),
            prisma.account.findFirst({
                where: { provider: 'strava', providerAccountId: stravaId },
                select: { id: true, userId: true },
            }),
        ]);

        if ((existingUserByStrava && existingUserByStrava.id !== userId) ||
            (existingAccount && existingAccount.userId !== userId)) {
            return {
                error: 'This Strava account is already linked to another RunFlow account.',
                status: 409,
            };
        }

        const encryptedAccess = encryptToken(access_token);
        const encryptedRefresh = encryptToken(refresh_token);

        await prisma.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: userId },
                data: {
                    stravaId,
                    stravaAccessToken: encryptedAccess,
                    stravaRefreshToken: encryptedRefresh,
                    stravaTokenExpiry: new Date(expires_at * 1000),
                },
            });

            if (existingAccount) {
                await tx.account.update({
                    where: { id: existingAccount.id },
                    data: {
                        access_token: encryptedAccess,
                        refresh_token: encryptedRefresh,
                        expires_at,
                        scope,
                    },
                });
            } else {
                await tx.account.deleteMany({
                    where: { userId, provider: 'strava' },
                });
                await tx.account.create({
                    data: {
                        userId,
                        type: 'oauth',
                        provider: 'strava',
                        providerAccountId: stravaId,
                        access_token: encryptedAccess,
                        refresh_token: encryptedRefresh,
                        expires_at,
                        token_type: 'Bearer',
                        scope,
                    },
                });
            }
        });

        const { hasStravaWriteScope } = await import('@/lib/strava/upload');
        logger.info(`[Mobile Auth] Linked Strava ${stravaId} to user ${userId}`);
        return {
            stravaConnected: true,
            stravaHasWriteScope: hasStravaWriteScope(scope),
            stravaId,
        };
    } catch (error) {
        console.error('[Mobile Auth] Strava link error:', error);
        return { error: 'Internal server error while linking Strava', status: 500 };
    }
}
