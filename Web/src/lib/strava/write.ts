import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';
import { lockActivityImportUser } from '@/lib/activities/dedupe';

export type SyncLease = (() => void) & { token: string };
export class ConsentWithdrawnError extends Error {}
export class LeaseExpiredError extends Error {}

async function requireLease(tx: Prisma.TransactionClient, userId: string, lease: SyncLease) {
    lease();
    // Pin ownership through commit. clock_timestamp() includes time spent waiting on locks.
    const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "User" WHERE "id" = ${userId} AND "stravaSyncToken" = ${lease.token}
          AND "stravaSyncExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' FOR NO KEY UPDATE`;
    if (!rows.length) throw new LeaseExpiredError('Strava sync lease expired');
}

export function healthWrite<T>(userId: string, lease: SyncLease | undefined,
    write: (_tx: Prisma.TransactionClient) => Promise<T>, activity = false) {
    return prisma.$transaction(async tx => {
        await lockHealthDataUser(tx, userId);
        if (await healthDataConsentWithdrawn(userId, tx)) throw new ConsentWithdrawnError('Health consent withdrawn');
        if (activity) await lockActivityImportUser(tx, userId);
        if (lease) await requireLease(tx, userId, lease);
        const result = await write(tx);
        if (lease) await requireLease(tx, userId, lease);
        return result;
    });
}

export async function markFitnessDirty(tx: Prisma.TransactionClient, userId: string, date: Date) {
    await tx.user.updateMany({
        where: { id: userId, OR: [{ fitnessDirtyFrom: null }, { fitnessDirtyFrom: { gt: date } }] },
        data: { fitnessDirtyFrom: date },
    });
}
