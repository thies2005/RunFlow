import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { getStravaAthleteWeight } from '@/lib/strava/fetch';
import { logger } from '@/lib/logging/logger';
import { upsertDailyHealthLog } from '@/lib/health/dailyHealth';
import { parseUtcDayKey, toUtcDayKey } from '@/lib/health/dates';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

/**
 * Request body for batch health data sync
 */
interface BatchHealthData {
    date: string; // YYYY-MM-DD format
    steps?: number;
    weight?: number;
}

interface BatchSyncRequest {
    data: BatchHealthData[];
}

/**
 * Response for batch sync
 */
interface BatchSyncResponse {
    success: boolean;
    synced: number;
    stravaFallbackUsed: boolean;
    message?: string;
}

/**
 * Cap on client-controlled entries per sync batch. The web twin of
 * /api/mobile/v1/health/sync-batch runs the same findUnique+upsert loop in
 * one interactive transaction (5s default timeout) and has no rate limiter,
 * so the batch length must be bounded here too (p3:
 * UNBOUNDED_HEALTH_SYNC_BATCH). 500 matches the JSON plan-import cap.
 */
const MAX_HEALTH_SYNC_BATCH_ENTRIES = 500;

function isValidSyncEntry(entry: unknown, numericKeys: readonly string[]): boolean {
    if (typeof entry !== 'object' || entry === null) return false;
    const e = entry as Record<string, unknown>;
    if (typeof e.date !== 'string' || !e.date.trim()) return false;
    if (Number.isNaN(new Date(e.date).getTime())) return false;
    for (const key of numericKeys) {
        const value = e[key];
        if (value === undefined || value === null) continue;
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    }
    return true;
}

/**
 * POST /api/health/sync-batch
 *
 * Batch upsert daily health data (steps and weight) from Health Connect.
 * If no weight data is provided, falls back to fetching weight from Strava profile.
 */
export async function POST(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = (await request.json()) as BatchSyncRequest;
        const { data } = body;

        if (!Array.isArray(data)) {
            return NextResponse.json({ error: 'Invalid data format, expected array' }, { status: 400 });
        }

        if (data.length > MAX_HEALTH_SYNC_BATCH_ENTRIES) {
            return NextResponse.json(
                { error: `Sync batch too large: ${data.length} entries (max ${MAX_HEALTH_SYNC_BATCH_ENTRIES} per request). Please split the data into smaller batches.` },
                { status: 400 }
            );
        }

        const invalidEntryIndex = data.findIndex(
            (entry) => !isValidSyncEntry(entry, ['steps', 'weight'])
        );
        if (invalidEntryIndex !== -1) {
            return NextResponse.json(
                { error: `Invalid entry at index ${invalidEntryIndex}: expected { date: string, steps?: number, weight?: number }` },
                { status: 400 }
            );
        }

        // Re-ingestion gate for withdrawn HEALTH_DATA consent: withdrawal
        // deletes the user's health rows, so silently re-upserting them must
        // be refused (p3: HEALTH_DATA_WITHDRAWN_INCOMPLETE_CASCADE).
        if (await healthDataConsentWithdrawn(session.user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 400 });
        }

        // Check if we have any weight data in the incoming payload
        const hasWeightData = data.some((entry) => entry.weight !== undefined && entry.weight !== null);

        let recordsToSync = [...data];
        let stravaFallbackUsed = false;

        // Strava Fallback: No weight data found, try to fetch from Strava
        if (!hasWeightData) {
            logger.info('No weight data in Health Connect payload, attempting Strava fallback', {
                userId: session.user.id
            });

            const stravaWeight = await getStravaAthleteWeight(session.user.id);

            if (stravaWeight !== null && stravaWeight > 0) {
                // Add current day's weight from Strava
                const today = new Date();
                const todayStr = today.toISOString().split('T')[0]; // YYYY-MM-DD

                // Check if we already have an entry for today
                const todayEntry = recordsToSync.find((entry) => entry.date === todayStr);

                if (todayEntry) {
                    todayEntry.weight = stravaWeight;
                } else {
                    recordsToSync.push({
                        date: todayStr,
                        weight: stravaWeight
                    });
                }

                stravaFallbackUsed = true;
                logger.info('Strava weight fallback successful', {
                    userId: session.user.id,
                    weight: stravaWeight
                });
            } else {
                logger.info('Strava weight fallback failed - no weight available', {
                    userId: session.user.id
                });
            }
        }

        // Batch upsert all records under the per-user health-data lock and re-check consent
        const txResult = await prisma.$transaction(async (tx) => {
            if (typeof tx.$executeRaw === 'function') {
                await lockHealthDataUser(tx, session.user.id);
            }
            if (await healthDataConsentWithdrawn(session.user.id, tx)) {
                return { withdrawn: true as const, syncedCount: 0 };
            }

            let syncedCount = 0;
            for (const entry of recordsToSync) {
                const { date, steps, weight } = entry;

                if (!date) continue;

                const dayKey = toUtcDayKey(date);
                const dateObj = parseUtcDayKey(dayKey);

                if (steps == null && weight == null) continue;

                await upsertDailyHealthLog({
                    db: tx,
                    userId: session.user.id,
                    date: dateObj,
                    source: weight != null && stravaFallbackUsed && dayKey === toUtcDayKey(new Date()) ? 'strava' : 'health_connect',
                    steps: steps ?? undefined,
                    weight,
                });

                syncedCount++;
            }
            return { withdrawn: false as const, syncedCount };
        });

        if (txResult.withdrawn) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 400 });
        }

        const response: BatchSyncResponse = {
            success: true,
            synced: txResult.syncedCount,
            stravaFallbackUsed
        };

        return NextResponse.json(response);
    } catch (error) {
        logger.error('Batch health sync error', { error: error instanceof Error ? error.message : String(error) });
        return handleError(error);
    }
}
