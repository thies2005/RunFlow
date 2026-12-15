import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { decryptToken } from '@/lib/crypto';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';

export async function POST(request: Request) {
    try {
        const authUser = await getAuthenticatedUser(request);
        if (!authUser?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json().catch(() => ({}));
        const deleteActivities = body?.deleteActivities === true;

        const userId = authUser.id;

        // Best-effort upstream Strava deauthorization before deleting local Account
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
            // Best-effort deauthorize; continue local cleanup
        }

        let deletedActivitiesCount = 0;

        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['strava-refresh', userId])}, 0))`;
            await tx.account.deleteMany({
                where: {
                    userId,
                    provider: 'strava'
                }
            });

            await tx.stravaWebhookJob.deleteMany({
                where: { userId }
            });

            await tx.user.update({
                where: { id: userId },
                data: {
                    stravaAccessToken: null,
                    stravaRefreshToken: null,
                    stravaTokenExpiry: null,
                    stravaId: null,
                    syncInProgress: false,
                    stravaSyncToken: null,
                    stravaSyncExpiresAt: null,
                    stravaSyncRange: null,
                }
            });

            await tx.activity.updateMany({
                where: { userId, source: { not: 'STRAVA' }, OR: [{ stravaId: { gt: 0n } }, { stravaUpload: { not: null } }] },
                data: { stravaId: null, stravaUpload: null },
            });
            if (deleteActivities) {
                const deleteResult = await tx.activity.deleteMany({
                    where: {
                        userId,
                        source: 'STRAVA',
                        stravaId: { gt: BigInt(0) }
                    }
                });
                deletedActivitiesCount = deleteResult.count;
            }
        });

        if (deleteActivities) {
            try {
                const remainingFirst = await prisma.activity.findFirst({
                    where: { userId },
                    orderBy: { startDate: 'asc' },
                    select: { startDate: true },
                });
                await prisma.dailyFitness.deleteMany({ where: { userId } });
                if (remainingFirst) {
                    await updateFitnessCache(userId, [remainingFirst]);
                }
            } catch {
                // Best-effort fitness cache rebuild
            }
        }
        await invalidateUserDashboardCache(userId);

        return NextResponse.json({
            message: 'Strava disconnected successfully',
            activitiesDeleted: deletedActivitiesCount
        });

    } catch (error) {
        console.error('Error disconnecting Strava:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
