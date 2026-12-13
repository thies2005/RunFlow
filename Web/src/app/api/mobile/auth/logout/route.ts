/**
 * Mobile Auth Logout Endpoint
 * 
 * POST /api/mobile/auth/logout
 * 
 * Logs out the user. Currently a no-op since we use stateless JWTs,
 * but this endpoint exists for:
 * 1. API completeness
 * 2. Future token blacklisting if needed
 * 3. Any server-side cleanup operations
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';

export async function POST(request: NextRequest) {
    try {
        // Verify the user is authenticated
        const user = await getAuthenticatedUser(request);

        if (!user) {
            return NextResponse.json(
                { error: 'Unauthorized' },
                { status: 401 }
            );
        }

        // Parse optional JSON body { revokeAllIntegrations?: boolean } safely
        let revokeAllIntegrations = false;
        try {
            const rawBody = await request.text();
            if (rawBody.trim().length > 0) {
                const parsed = JSON.parse(rawBody);
                if (parsed && typeof parsed === 'object' && parsed.revokeAllIntegrations === true) {
                    revokeAllIntegrations = true;
                }
            }
        } catch {
            // Ignore empty or invalid JSON body
        }

        // Bump tokenVersion and revoke active mobile refresh tokens and MCP OAuth tokens/codes.
        const now = new Date();
        const ops = [
            prisma.user.update({
                where: { id: user.id },
                data: { tokenVersion: { increment: 1 } }
            }),
            prisma.mobileRefreshToken.updateMany({
                where: { userId: user.id, revokedAt: null },
                data: { revokedAt: now },
            }),
            ...(prisma.mcpOAuthToken?.updateMany ? [
                prisma.mcpOAuthToken.updateMany({
                    where: { userId: user.id, revokedAt: null },
                    data: { revokedAt: now },
                }),
            ] : []),
            ...(prisma.mcpOAuthCode?.deleteMany ? [
                prisma.mcpOAuthCode.deleteMany({
                    where: { userId: user.id },
                }),
            ] : []),
            ...(revokeAllIntegrations && prisma.apiKey?.deleteMany ? [
                prisma.apiKey.deleteMany({
                    where: { userId: user.id },
                }),
            ] : []),
        ];
        await prisma.$transaction(ops);

        return NextResponse.json({
            success: true,
            message: 'Logged out successfully'
        });

    } catch (error) {
        console.error('[Mobile Auth] Logout error:', error);
        return NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        );
    }
}
