import { healthWrite, markFitnessDirty, ConsentWithdrawnError, LeaseExpiredError, type SyncLease } from './write';
import { StravaRateLimitError } from './rateLimit';
import { createHash, randomUUID } from 'node:crypto';
import { enqueueFeedbackJobsForActivities } from '@/lib/ai/feedback';
import { prisma } from '@/lib/db';
import type { StravaWebhookJob } from '@/generated/prisma/client';
import { logger } from '@/lib/logging/logger';
import { StravaActivityUnavailableError } from './fetch';
import { recomputeStravaFitness, syncActivityById } from './sync';
import { acquireStravaSync, runWithStravaSyncLease } from './syncLease';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';

const COALESCE_MS = 750;
const JOBS_PER_USER = 20;
const USER_BATCH = 8;
const RETAIN_COMPLETED_MS = 8 * 24 * 60 * 60_000;

export function classifyActivityEvent(aspect: 'create' | 'update' | 'delete', updates?: Record<string, unknown>) {
    if (aspect === 'delete') return { kind: 'delete', title: null };
    if (aspect === 'update' && updates && Object.keys(updates).length === 1 &&
        typeof updates.title === 'string' && updates.title.length > 0 && updates.title.length <= 255) {
        return { kind: 'title', title: updates.title };
    }
    return { kind: 'upsert', title: null };
}

export async function enqueueStravaWebhook(
    userId: string, ownerId: string, activityId: number, eventTime: number,
    aspect: 'create' | 'update' | 'delete', updates?: Record<string, unknown>,
): Promise<boolean> {
    const { kind, title } = classifyActivityEvent(aspect, updates);
    const key = createHash('sha256').update(JSON.stringify([
        eventTime, aspect, Object.entries(updates ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    ])).digest('hex');
    const version = randomUUID();
    const dueAt = new Date(Date.now() + (kind === 'delete' ? 0 : COALESCE_MS));

    // Merge pending changes atomically across replicas. A title update can't
    // replace pending full import work; an ambiguous same-second update also
    // uses current upstream data instead of trusting arrival order.
    const written = await healthWrite(userId, undefined, tx => tx.$executeRaw`
        INSERT INTO "StravaWebhookJob" (
            "userId", "activityId", "ownerId", "eventTime", "eventKey", "kind", "title", "version", "dueAt"
        ) VALUES (${userId}, ${BigInt(activityId)}, ${ownerId}, ${BigInt(eventTime)}, ${key}, ${kind}, ${title}, ${version}, ${dueAt})
        ON CONFLICT ("userId", "activityId") DO UPDATE SET
            "ownerId" = EXCLUDED."ownerId",
            "eventTime" = EXCLUDED."eventTime",
            "eventKey" = EXCLUDED."eventKey",
            "kind" = CASE
                WHEN EXCLUDED."kind" = 'delete' THEN 'delete'
                WHEN EXCLUDED."eventTime" = "StravaWebhookJob"."eventTime" THEN 'upsert'
                WHEN EXCLUDED."kind" = 'title' AND (
                    "StravaWebhookJob"."kind" = 'delete' OR
                    ("StravaWebhookJob"."kind" = 'upsert' AND "StravaWebhookJob"."completedAt" IS NULL)
                ) THEN 'upsert'
                ELSE EXCLUDED."kind"
            END,
            "title" = EXCLUDED."title",
            "version" = EXCLUDED."version",
            "dueAt" = EXCLUDED."dueAt",
            "attempts" = 0,
            "unavailableAttempts" = 0,
            "completedAt" = NULL
        WHERE "StravaWebhookJob"."eventKey" <> EXCLUDED."eventKey" AND (
            "StravaWebhookJob"."eventTime" < EXCLUDED."eventTime" OR
            ("StravaWebhookJob"."eventTime" = EXCLUDED."eventTime" AND "StravaWebhookJob"."kind" <> 'delete')
        )
    `).catch(error => {
        if (error instanceof ConsentWithdrawnError) return 0;
        throw error;
    });
    return written > 0;
}

function jobVersion(job: StravaWebhookJob) {
    return { userId: job.userId, activityId: job.activityId, version: job.version };
}

async function removeActivity(job: StravaWebhookJob, lease: SyncLease): Promise<Date | null> {
    return healthWrite(job.userId, lease, async tx => {
        const where = { userId: job.userId, source: 'STRAVA', stravaId: job.activityId };
        const activity = await tx.activity.findFirst({ where, select: { startDate: true } });
        const date = job.fitnessFrom && activity
            ? new Date(Math.min(+job.fitnessFrom, +activity.startDate))
            : job.fitnessFrom ?? activity?.startDate ?? null;
        // Save the affected date before deletion so a crash or failed
        // recalculation still repairs fitness on the next attempt.
        const marked = await tx.stravaWebhookJob.updateMany({
            where: jobVersion(job), data: { fitnessFrom: date },
        });
        if (marked.count === 0) return null;
        if (date) await markFitnessDirty(tx, job.userId, date);
        await tx.activity.deleteMany({ where });
        await tx.activity.updateMany({
            where: { userId: job.userId, stravaId: job.activityId, source: { not: 'STRAVA' } },
            data: { stravaId: null, stravaUpload: null },
        });
        return date;
    }, true);
}

async function processJob(job: StravaWebhookJob, assertLease: SyncLease) {
    assertLease();
    if (job.kind === 'delete') return { startDate: await removeActivity(job, assertLease) };

    if (job.kind === 'title' && job.title) {
        const title = job.title;
        const updated = await healthWrite(job.userId, assertLease, async tx => {
            const current = await tx.stravaWebhookJob.updateMany({
                where: { ...jobVersion(job), completedAt: null }, data: { kind: 'title' },
            });
            if (!current.count) return null;
            return tx.activity.updateMany({
                where: { userId: job.userId, source: 'STRAVA', stravaId: job.activityId }, data: { name: title },
            });
        }, true);
        if (!updated) return null;
        if (updated.count > 0) return { startDate: job.fitnessFrom };
        // A title update can precede initial import. Fetch the missing activity.
    }

    try {
        return await syncActivityById(job, assertLease);
    } catch (error) {
        // Allow Strava's activity to become readable just after upload.
        // An activity that's still unavailable may have become private.
        if (!(error instanceof StravaActivityUnavailableError) || job.unavailableAttempts < 2) throw error;
        assertLease();
        return { startDate: await removeActivity(job, assertLease) };
    }
}

async function postpone(job: StravaWebhookJob, error: unknown, lease: SyncLease) {
    const delay = Math.min(60 * 60_000, 15_000 * (2 ** Math.min(job.attempts, 8)));
    logger.warn('Strava webhook job delayed', {
        userId: job.userId, activityId: job.activityId.toString(), attempt: job.attempts + 1,
        error: error instanceof Error ? error.message : String(error),
    });
    const retryAt = error instanceof StravaRateLimitError ? error.retryAt : null;
    const exhausted = retryAt === null && job.attempts + 1 >= 8;
    await healthWrite(job.userId, lease, async tx => {
        await tx.stravaWebhookJob.updateMany({
            where: { ...jobVersion(job), completedAt: null },
            data: {
                ...(retryAt === null ? { attempts: { increment: 1 } } : {}),
                unavailableAttempts: error instanceof StravaActivityUnavailableError ? { increment: 1 } : 0,
                dueAt: retryAt ?? new Date(Date.now() + delay),
                completedAt: exhausted ? new Date() : null,
            },
        });
        if (retryAt) {
            await tx.user.update({ where: { id: job.userId }, data: { stravaRetryAt: retryAt } });
            await tx.stravaWebhookJob.updateMany({
                where: { userId: job.userId, completedAt: null, dueAt: { lt: retryAt } },
                data: { dueAt: retryAt },
            });
        }
    });
}

export async function drainStravaWebhooks(userId: string) {
    // Check for work before acquiring the user lease, including after a burst
    // where another request may already have drained it.
    const pending = await prisma.stravaWebhookJob.findFirst({
        where: { userId, completedAt: null, dueAt: { lte: new Date() } }, select: { version: true },
    });
    if (!pending) return;
    const token = await acquireStravaSync(userId);
    if (!token) return;

    await runWithStravaSyncLease(userId, token, async assertLease => {
        const jobs = await prisma.stravaWebhookJob.findMany({
            where: { userId, completedAt: null, dueAt: { lte: new Date() } },
            orderBy: { dueAt: 'asc' }, take: JOBS_PER_USER,
        });
        if (await healthDataConsentWithdrawn(userId)) {
            if (jobs.length > 0) {
                await prisma.stravaWebhookJob.updateMany({
                    where: { OR: jobs.map(jobVersion) },
                    data: { completedAt: new Date(), fitnessFrom: null },
                });
            }
            return;
        }
        const accounts = await prisma.account.findMany({
            where: { userId, provider: 'strava' }, select: { providerAccountId: true },
        });
        const owners = new Set(accounts.map(a => a.providerAccountId));
        const done: StravaWebhookJob[] = [];
        const feedbackIds: string[] = [];
        const modified: { startDate: Date }[] = [];

        for (const job of jobs) {
            assertLease();
            try {
                if (owners.has(job.ownerId)) {
                    const result = await processJob(job, assertLease);
                    if (!result) continue; // Superseded while fetching upstream data.
                    if ('id' in result && result.id) feedbackIds.push(result.id);
                    if (result.startDate) modified.push({ startDate: result.startDate });
                }
                done.push(job);
            } catch (error) {
                if (error instanceof ConsentWithdrawnError || error instanceof LeaseExpiredError) throw error;
                await postpone(job, error, assertLease);
                if (error instanceof StravaRateLimitError) break;
            }
        }
        assertLease();
        try {
            await recomputeStravaFitness(userId, modified, true, assertLease);
        } catch (error) {
            if (error instanceof ConsentWithdrawnError || error instanceof LeaseExpiredError) throw error;
            for (const job of done) await postpone(job, error, assertLease);
            return;
        }
        assertLease();
        if (done.length > 0) {
            await healthWrite(userId, assertLease, tx => tx.stravaWebhookJob.updateMany({
                where: { OR: done.map(jobVersion) }, data: { completedAt: new Date(), fitnessFrom: null },
            }));
        }
        if (feedbackIds.length > 0) {
            try {
                await enqueueFeedbackJobsForActivities(userId, feedbackIds);
            } catch (error) {
                logger.error('Failed to enqueue webhook feedback', { userId, error: String(error) });
            }
        }
    });
}

// One immediate drain per user/process absorbs bursts; the database lease
// provides cross-process exclusion, and cron retries after crashes or contention.
const scheduled = new Map<string, { rerun: boolean }>();
export async function scheduleStravaWebhookDrain(userId: string, urgent = false) {
    if (urgent) return drainStravaWebhooks(userId);
    const current = scheduled.get(userId);
    if (current) {
        current.rerun = true;
        return;
    }
    const state = { rerun: false };
    scheduled.set(userId, state);
    try {
        await new Promise(resolve => setTimeout(resolve, COALESCE_MS));
        await drainStravaWebhooks(userId);
        // A job arriving during the first wait/drain may not be due yet.
        // Bound local follow-up work; cron picks up sustained traffic.
        if (state.rerun) {
            await new Promise(resolve => setTimeout(resolve, COALESCE_MS));
            await drainStravaWebhooks(userId);
        }
    } finally {
        scheduled.delete(userId);
    }
}

export async function retryStravaWebhooks() {
    const users = await prisma.$queryRaw<{ userId: string }[]>`
        SELECT j."userId" FROM "StravaWebhookJob" j
        JOIN "User" u ON u."id" = j."userId"
        WHERE j."completedAt" IS NULL AND j."dueAt" <= CURRENT_TIMESTAMP
          AND u."stravaSyncRange" IS NULL
          AND (u."stravaRetryAt" IS NULL OR u."stravaRetryAt" <= CURRENT_TIMESTAMP)
          AND (u."stravaSyncExpiresAt" IS NULL OR u."stravaSyncExpiresAt" <= CURRENT_TIMESTAMP)
        GROUP BY j."userId"
        ORDER BY MIN(j."dueAt")
        LIMIT ${USER_BATCH}
    `;
    const results = await Promise.allSettled(users.map(({ userId }) => drainStravaWebhooks(userId)));
    const failed = results.filter(result => result.status === 'rejected').length;
    if (failed) logger.warn('Some Strava webhook drains failed', { failed });
    await prisma.stravaWebhookJob.deleteMany({
        where: { completedAt: { lt: new Date(Date.now() - RETAIN_COMPLETED_MS) } },
    });
    return { scheduled: users.length, failed };
}
