/**
 * Mobile Auth Refresh Endpoint
 * 
 * POST /api/mobile/v1/auth/refresh
 * 
 * Exchanges a refresh token for new access and refresh tokens.
 */

import { NextRequest, NextResponse } from 'next/server';
import { verifyJWT, generateTokenPair, hashMobileRefreshToken } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, rateLimitHeaders } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';

export async function POST(request: NextRequest) {
    try {
        // Rate limiting
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, {
            limit: 20,
            windowSeconds: 60,
            prefix: 'mobile-auth-refresh'
        });

        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const rawBody = await readBodyWithLimit(request);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }
        const body = JSON.parse(rawBody);
        const { refreshToken } = body;

        // Validate required fields
        if (!refreshToken || typeof refreshToken !== 'string') {
            return NextResponse.json(
                { error: 'Missing or invalid refresh token' },
                { status: 400 }
            );
        }

        // Verify the refresh token
        const payload = await verifyJWT(refreshToken);

        if (!payload || payload.type !== 'refresh' || !payload.userId) {
            return NextResponse.json(
                { error: 'Invalid or expired refresh token' },
                { status: 401 }
            );
        }

        // Verify user still exists
        const user = await prisma.user.findUnique({
            where: { id: payload.userId },
            select: { id: true, tokenVersion: true }
        });

        if (!user) {
            return NextResponse.json(
                { error: 'User not found' },
                { status: 401 }
            );
        }

        // Enforce token-version-based revocation: tokens omitting tokenVersion
        // are treated as version 0 (matching auth.ts and getAuthenticatedUser).
        const boundVersion = typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0;
        if (user.tokenVersion !== boundVersion) {
            return NextResponse.json(
                { error: 'Token has been revoked' },
                { status: 401 }
            );
        }

        const now = new Date();
        const tokenHash = hashMobileRefreshToken(refreshToken);
        const storedToken = await prisma.mobileRefreshToken.findUnique({
            where: { tokenHash },
        });

        if (!storedToken || storedToken.userId !== user.id) {
            return NextResponse.json(
                { error: 'Token has been revoked' },
                { status: 401 }
            );
        }

        // Replay or reuse of an already-consumed/revoked/expired refresh token
        // revokes the entire token family immediately.
        if (storedToken.revokedAt || storedToken.consumedAt || storedToken.expiresAt <= now) {
            await prisma.mobileRefreshToken.updateMany({
                where: { familyId: storedToken.familyId, revokedAt: null },
                data: { revokedAt: now },
            });
            return NextResponse.json(
                { error: 'Token has been revoked' },
                { status: 401 }
            );
        }

        // Atomically consume this refresh token so concurrent requests cannot reuse it
        const consumed = await prisma.mobileRefreshToken.updateMany({
            where: {
                id: storedToken.id,
                consumedAt: null,
                revokedAt: null,
                expiresAt: { gt: now },
            },
            data: { consumedAt: now },
        });

        if (consumed.count !== 1) {
            await prisma.mobileRefreshToken.updateMany({
                where: { familyId: storedToken.familyId, revokedAt: null },
                data: { revokedAt: now },
            });
            return NextResponse.json(
                { error: 'Token has been revoked' },
                { status: 401 }
            );
        }

        // Generate rotated token pair within the same family
        const tokens = await generateTokenPair(user.id, user.tokenVersion, {
            familyId: storedToken.familyId,
        });

        return NextResponse.json({
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            expiresIn: tokens.expiresIn,
            tokenType: 'Bearer'
        }, { headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        console.error('[Mobile Auth] Refresh error:', error);
        return NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        );
    }
}
