import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier } from '@/lib/rateLimit';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { decryptToken } from '@/lib/crypto';

export async function DELETE(request: NextRequest) {
    try {
        // Rate limiting
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, { limit: 3, windowSeconds: 3600, prefix: 'delete-account' });
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many attempts' }, { status: 429 });
        }

        const authUser = await getAuthenticatedUser(request);
        if (!authUser?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        // Require confirmation body
        const body = await request.json().catch(() => ({}));
        if (body?.expectedUserId !== undefined && body.expectedUserId !== authUser.id) {
            return NextResponse.json({ error: 'Account changed. Reload before confirming.' }, { status: 409 });
        }
        if (body?.confirm !== 'DELETE_MY_ACCOUNT') {
            return NextResponse.json({ error: 'Confirmation required' }, { status: 400 });
        }

        const userId = authUser.id;

        // Best-effort upstream Strava deauthorization before deleting the user
        try {
            const stravaAccount = await prisma.account.findFirst({
                where: { userId, provider: 'strava' },
                select: { access_token: true },
            });
            const rawToken = stravaAccount?.access_token;
            if (rawToken) {
                let accessToken: string | null = null;
                try {
                    accessToken = decryptToken(rawToken);
                } catch {
                    accessToken = null;
                }
                if (accessToken) {
                    const controller = new AbortController();
                    const timer = setTimeout(() => controller.abort(), 5000);
                    try {
                        await fetch('https://www.strava.com/oauth/deauthorize', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                            body: new URLSearchParams({ access_token: accessToken }).toString(),
                            signal: controller.signal,
                        });
                    } finally {
                        clearTimeout(timer);
                    }
                }
            }
        } catch {
            // Best-effort deauthorize; continue account deletion
        }

        // Delete user - cascade will handle related data with FK + onDelete (activities, goals, etc.).
        // ApiRouteMetric, ErrorLog, and SessionReplay have a `userId` column WITHOUT a foreign key,
        // so they are NOT cascaded and must be cleaned up explicitly to avoid orphaned rows.
        await prisma.$transaction([
            prisma.apiRouteMetric.deleteMany({ where: { userId } }),
            prisma.errorLog.deleteMany({ where: { userId } }),
            prisma.sessionReplay.deleteMany({ where: { userId } }),
            prisma.user.delete({ where: { id: userId } }),
        ]);

        await invalidateUserDashboardCache(userId).catch(() => {});

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Delete account error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
