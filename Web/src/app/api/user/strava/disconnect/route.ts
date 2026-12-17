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

        const deletedActivitiesCount = await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['strava-refresh', userId])}, 0))`;
            // Keep the alternative login available through upstream and local disconnect.
            const [login] = await tx.$queryRaw<{ email: string | null; passwordHash: string | null }[]>`
                SELECT "email", "passwordHash" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
            if (!login?.email?.trim() || !login.passwordHash?.trim()) return null;

            const stravaAccount = await tx.account.findFirst({
                where: { userId, provider: 'strava' },
                select: { access_token: true },
            });
            if (stravaAccount?.access_token) {
                try {
                    const accessToken = decryptToken(stravaAccount.access_token);
                    if (accessToken) {
                        await fetch('https://www.strava.com/oauth/deauthorize', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                            body: new URLSearchParams({ access_token: accessToken }).toString(),
                            signal: AbortSignal.timeout(5000),
                        });
                    }
                } catch {
                    // Best-effort deauthorize; continue local cleanup
                }
            }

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
                return deleteResult.count;
            }
            return 0;
        }, { timeout: 25_000 });

        if (deletedActivitiesCount === null) {
            return NextResponse.json({ error: 'Set up an email and password before disconnecting Strava.' }, { status: 409 });
        }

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
