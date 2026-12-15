import { checkRateLimit } from './rateLimit';
import { prisma } from '@/lib/db';
import { encryptToken, decryptToken } from '@/lib/crypto';
import { logger } from '@/lib/logging/logger';

// SECURITY: Fail closed on decryption failure so corrupt or wrong-key ciphertext
// is never forwarded to Strava as a bearer or refresh token.
export function tryDecryptOrPlaintext(token: string | null | undefined, tokenType: 'access' | 'refresh', userId: string): string | null {
    if (!token) {
        return null;
    }

    try {
        return decryptToken(token);
    } catch (error) {
        logger.error('Failed to decrypt Strava token; failing closed', {
            userId,
            tokenType,
            error: error instanceof Error ? error.message : String(error),
        });
        return null;
    }
}

export async function refreshStravaToken(userId: string): Promise<string | null> {
    return prisma.$transaction(async tx => {
        // Weight and sync workers on different replicas share this rotation lock.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['strava-refresh', userId])}, 0))`;
        const account = await tx.account.findFirst({ where: { userId, provider: 'strava' } });
        if (!account) return null;
        if (account.expires_at && account.expires_at * 1000 > Date.now() + 300_000) {
            return tryDecryptOrPlaintext(account.access_token, 'access', userId);
        }
        const refreshToken = tryDecryptOrPlaintext(account.refresh_token, 'refresh', userId);
        if (!refreshToken) return null;
        const response = await fetch('https://www.strava.com/oauth/token', {
            method: 'POST',
            signal: AbortSignal.timeout(10_000),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: process.env.STRAVA_CLIENT_ID,
                client_secret: process.env.STRAVA_CLIENT_SECRET,
                grant_type: 'refresh_token',
                refresh_token: refreshToken,
            }),
        });
        checkRateLimit(response);
        if (!response.ok) throw new Error(`Failed to refresh Strava token: ${response.status}`);
        const data = await response.json();
        const encryptedAccess = encryptToken(data.access_token);
        const encryptedRefresh = encryptToken(data.refresh_token);
        const saved = await tx.account.updateMany({
            where: { id: account.id, userId, provider: 'strava', refresh_token: account.refresh_token,
                access_token: account.access_token, expires_at: account.expires_at },
            data: {
                access_token: encryptedAccess,
                refresh_token: encryptedRefresh,
                expires_at: data.expires_at,
            },
        });
        if (!saved.count) throw new Error('Strava account changed during token refresh');
        if (tx.user?.updateMany) {
            await tx.user.updateMany({
                where: { id: userId },
                data: {
                    stravaAccessToken: encryptedAccess,
                    stravaRefreshToken: encryptedRefresh,
                    ...(typeof data.expires_at === 'number'
                        ? { stravaTokenExpiry: new Date(data.expires_at * 1000) }
                        : {}),
                },
            });
        }
        return data.access_token as string;
    }, { timeout: 25_000 });
}
