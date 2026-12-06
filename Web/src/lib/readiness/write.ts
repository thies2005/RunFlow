import { prisma } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';

/**
 * Health-data intake and HEALTH_DATA consent withdrawal share this per-user
 * lock. Withdrawal (api/user/consent) deletes every health row of the user,
 * so an intake must either finish before those deletes or re-read the consent
 * after them and refuse the write; the lock is what makes "after" definite.
 */
export function lockHealthDataUser(db: Prisma.TransactionClient, userId: string) {
    return db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['health-data', userId])}, 0))`;
}

// Locks the owned day even before it exists, so missing-row preconditions and
// MCP's read/merge/write use the same ordering as legacy mobile upserts.
export function lockReadinessDay(db: Prisma.TransactionClient, userId: string, date: Date) {
    return db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['readiness', userId, date.toISOString()])}, 0))`;
}

export function withReadinessWrite<T>(
    userId: string,
    date: Date,
    write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
    return prisma.$transaction(async (tx) => {
        // Always the user lock first, then the day lock.
        await lockHealthDataUser(tx, userId);
        await lockReadinessDay(tx, userId, date);
        return write(tx);
    }, { isolationLevel: 'ReadCommitted' });
}

export function nextReadinessTimestamp(current: { updatedAt: Date } | null): Date {
    return new Date(Math.max(Date.now(), (current?.updatedAt.getTime() ?? 0) + 1));
}

export function readinessInputObject(value: Prisma.JsonValue | undefined): Prisma.InputJsonObject {
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            return {};
        }
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
