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
    | 'MANUAL';

const SOURCE_PRIORITY: Record<string, number> = {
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

export interface DedupeFingerprint {
    userId: string;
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
    if (timeDiff > FIVE_MINUTES_MS) return false;

    const maxDur = Math.max(a.movingTime, b.movingTime);
    const durDiffPct = maxDur > 0 ? Math.abs(a.movingTime - b.movingTime) / maxDur : 0;

    const maxDist = Math.max(a.distance, b.distance);
    const distDiffPct = maxDist > 0 ? Math.abs(a.distance - b.distance) / maxDist : 0;

    // Match if duration within 20% OR distance within 15% (handles indoor vs GPS or auto-pause variance)
    return durDiffPct <= 0.2 || (maxDist >= 100 && distDiffPct <= 0.15);
}

export async function findDuplicateActivity(
    tx: Prisma.TransactionClient,
    fp: DedupeFingerprint
): Promise<DuplicateMatch | null> {
    const candidates = await tx.activity.findMany({
        where: {
            userId: fp.userId,
            type: fp.type,
            startDate: {
                gte: new Date(fp.startDate.getTime() - FIVE_MINUTES_MS),
                lte: new Date(fp.startDate.getTime() + FIVE_MINUTES_MS),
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

    for (const candidate of candidates) {
        if (isSameActivityFingerprint(fp, candidate)) {
            return candidate;
        }
    }
    return null;
}
