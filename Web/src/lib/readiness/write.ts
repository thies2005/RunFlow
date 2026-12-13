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

const biometricAliases = {
    todayRhr: 'restingHrBpm',
    todayHrv: 'rmssdMs',
    totalDurationMinutes: 'durationMinutes',
} as const;

type Biometric = keyof typeof biometricAliases;

export function biometricValue(group: Prisma.InputJsonObject, key: Biometric) {
    // Canonical null is a clear, even when an older alias still has a value.
    return key in group ? group[key] : group[biometricAliases[key]];
}

/** Undefined means no database patch, including on a repeated import. */
export function biometricPatch(
    previous: Prisma.JsonValue | undefined, key: Biometric, value: number | null | undefined,
    source: 'INTERVALS_ICU' | 'WEB_CHECKIN',
): Prisma.InputJsonObject | undefined {
    if (value === undefined) return undefined;
    const group = readinessInputObject(previous);
    const before = biometricValue(group, key);
    if (source === 'INTERVALS_ICU' && group.source !== source &&
        (group.source != null || before !== undefined ||
            (key === 'totalDurationMinutes' && ['deepMinutes', 'lightMinutes', 'remMinutes'].some(k => k in group)))) {
        return undefined;
    }
    if (before === value) return undefined;
    const next = { ...group, [key]: value, [biometricAliases[key]]: value, source };
    const derived = key === 'totalDurationMinutes' ? ['deepPercent', 'remPercent']
        : [key === 'todayRhr' ? 'rhrDelta' : 'hrvDelta', 'trendDirection'];
    for (const field of derived) delete next[field];
    return next;
}
