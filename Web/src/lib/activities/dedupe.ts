/**
 * Cross-Source Activity Deduplication
 *
 * Matches activities across Strava, direct FIT/GPX/TCX uploads, Intervals.icu,
 * and Android Health Connect using timestamp + sport + distance/duration tolerance,
 * with explicit source priority so richer direct device files enrich lower-priority rows.
 */

import type { Prisma, ActivityType } from '@/generated/prisma/client';

export type ActivitySource =
    | 'FIT_UPLOAD'
    | 'INTERVALS_ICU'
    | 'STRAVA'
    | 'GPX_UPLOAD'
    | 'TCX_UPLOAD'
    | 'HEALTH_CONNECT'
    | 'RUNFLOW'
    | 'MANUAL';

const SOURCE_PRIORITY: Record<string, number> = {
    RUNFLOW: 5,
    FIT_UPLOAD: 5,
    INTERVALS_ICU: 4,
    STRAVA: 3,
    TCX_UPLOAD: 2,
    GPX_UPLOAD: 2,
    HEALTH_CONNECT: 1,
    MANUAL: 1,
};

export function getSourcePriority(source: string | null | undefined): number {
    return SOURCE_PRIORITY[(source ?? 'STRAVA').toUpperCase()] ?? 1;
}

export function shouldEnrichExisting(existingSource: string | null | undefined, incomingSource: string): boolean {
    return getSourcePriority(incomingSource) >= getSourcePriority(existingSource);
}

/**
 * Unified 64-bit per-user transaction advisory lock shared across all activity
 * import paths (FIT/GPX/TCX upload, Intervals.icu sync, Strava sync & webhooks)
 * to prevent concurrent cross-source duplicate inserts.
 */
export function lockActivityImportUser(db: Prisma.TransactionClient, userId: string) {
    return db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['activity-import', userId])}, 0))`;
}

export interface DedupeFingerprint {
    userId: string;
    stravaId?: bigint | null;
    type: ActivityType;
    startDate: Date;
    movingTime: number;
    distance: number;
}

export interface DuplicateMatch {
    id: string;
    source: string;
    stravaId: bigint | null;
    startDate: Date;
    movingTime: number;
    distance: number;
}

const FIVE_MINUTES_MS = 5 * 60 * 1000;

export function isSameActivityFingerprint(
    a: Pick<DedupeFingerprint, 'startDate' | 'movingTime' | 'distance'>,
    b: Pick<DedupeFingerprint, 'startDate' | 'movingTime' | 'distance'>
): boolean {
    const timeDiff = Math.abs(a.startDate.getTime() - b.startDate.getTime());
    if (!Number.isFinite(timeDiff) || timeDiff > FIVE_MINUTES_MS) return false;

    const maxDur = Math.max(a.movingTime, b.movingTime);
    const durMatch = maxDur > 0 && Math.abs(a.movingTime - b.movingTime) / maxDur <= 0.2;

    const bothHaveDistance = a.distance >= 100 && b.distance >= 100;
    const maxDist = Math.max(a.distance, b.distance);
    const distDiffPct = maxDist > 0 ? Math.abs(a.distance - b.distance) / maxDist : 1;

    if (bothHaveDistance) {
        // When both records have meaningful distance, require distance agreement (<=15%, or <=25% if duration also matches)
        return distDiffPct <= 0.15 || (durMatch && distDiffPct <= 0.25);
    }

    // Indoor / trainer / zero-GPS activities: rely on positive duration agreement
    return durMatch;
}

export async function findDuplicateActivity(
    tx: Prisma.TransactionClient,
    fp: DedupeFingerprint,
    options: { excludeMobileCreates?: boolean; excludeClaimedRecordings?: boolean; requireUnique?: boolean } = {},
): Promise<DuplicateMatch | null> {
    const startMs = fp.startDate.getTime();
    if (!Number.isFinite(startMs)) {
        return null;
    }

    const typeFilter: ActivityType | { in: ActivityType[] } =
        fp.type === 'RIDE' || fp.type === 'VIRTUAL_RIDE'
            ? { in: ['RIDE', 'VIRTUAL_RIDE'] }
            : fp.type;

    const candidates = await tx.activity.findMany({
        where: {
            userId: fp.userId,
            type: typeFilter,
            ...(options.excludeMobileCreates && {
                NOT: { mobileReceipts: { some: { createdHere: true } } },
            }),
            // A phone recording merged into a pre-existing Strava row has a
            // non-creating receipt, but still belongs to a distinct recording key.
            ...(options.excludeClaimedRecordings && {
                OR: [{ source: { not: 'RUNFLOW' } }, { mobileReceipts: { none: {} } }],
            }),
            startDate: {
                gte: new Date(startMs - FIVE_MINUTES_MS),
                lte: new Date(startMs + FIVE_MINUTES_MS),
            },
        },
        select: {
            id: true,
            source: true,
            stravaId: true,
            startDate: true,
            movingTime: true,
            distance: true,
        },
    });

    const matchesFingerprint = (candidate: DuplicateMatch) => {
        // Distinct remote activities can have identical timestamps and metrics.
        if (fp.stravaId != null && fp.stravaId > 0n && candidate.stravaId !== null &&
            candidate.stravaId > 0n && candidate.stravaId !== fp.stravaId) return false;
        return isSameActivityFingerprint(fp, candidate);
    };
    if (options.requireUnique) {
        const matches = candidates.filter(matchesFingerprint);
        return matches.length === 1 ? matches[0] : null;
    }
    return candidates.find(matchesFingerprint) ?? null;
}
