import { prisma } from '@/lib/db';
import { generateAndSaveActivityFeedback } from '@/lib/ai/feedback';
import { logger } from '@/lib/logging/logger';

const CONCURRENCY = 5;
const TIMEOUT_MS = 90_000;
const BACKOFF_MINUTES = [5, 30, 180];

interface ClaimedFeedbackJob {
    id: string;
    userId: string;
    activityId: string;
    retryCount: number;
    maxRetries: number;
}

export async function processPendingFeedbackJobs() {
    const staleThreshold = new Date(Date.now() - 120_000);
    await prisma.feedbackJob.updateMany({
        where: {
            status: 'PROCESSING',
            startedAt: { lt: staleThreshold }
        },
        data: {
            status: 'PENDING',
            startedAt: null,
            errorLog: 'Reset from stuck PROCESSING state'
        }
    });

    const now = new Date();
    const jobs = await prisma.$transaction(async (tx) => {
        return tx.$queryRaw<ClaimedFeedbackJob[]>`
            UPDATE "FeedbackJob"
            SET "status" = 'PROCESSING'::"FeedbackJobStatus",
                "startedAt" = ${now},
                "updatedAt" = ${now}
            WHERE "id" IN (
                SELECT "id"
                FROM "FeedbackJob"
                WHERE "status" = 'PENDING'::"FeedbackJobStatus"
                  AND "nextRunAt" <= ${now}
                ORDER BY "priority" ASC, "createdAt" ASC
                LIMIT ${CONCURRENCY}
                FOR UPDATE SKIP LOCKED
            )
            RETURNING "id", "userId", "activityId", "retryCount", "maxRetries"
        `;
    });

    if (jobs.length === 0) {
        return { processed: 0, success: 0, failed: 0, message: 'No jobs to process' };
    }

    logger.info(`[QueueWorker] Processing ${jobs.length} feedback jobs`);

    const results = { success: 0, failed: 0 };

    for (const job of jobs) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

        try {
            await generateAndSaveActivityFeedback(job.activityId, job.userId, false, controller.signal);

            await prisma.feedbackJob.update({
                where: { id: job.id },
                data: {
                    status: 'DONE',
                    completedAt: new Date(),
                    errorLog: null
                }
            });

            results.success++;
            logger.info(`[QueueWorker] Finished job ${job.id} for activity ${job.activityId}`);
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            const isTimeout = controller.signal.aborted;
            const newRetryCount = job.retryCount + 1;
            const isFinal = newRetryCount >= job.maxRetries;
            const backoffMinutes = BACKOFF_MINUTES[job.retryCount] || 180;
            const nextRunAt = isFinal ? undefined : new Date(Date.now() + backoffMinutes * 60 * 1000);

            await prisma.feedbackJob.update({
                where: { id: job.id },
                data: {
                    status: isFinal ? 'FAILED' : 'PENDING',
                    retryCount: newRetryCount,
                    nextRunAt,
                    errorLog: isTimeout ? 'Timeout after 90s' : errorMessage
                }
            });

            results.failed++;
            logger.error(`[QueueWorker] Job ${job.id} failed (${newRetryCount}/${job.maxRetries}): ${errorMessage}`);
        } finally {
            clearTimeout(timer);
        }
    }

    return {
        processed: jobs.length,
        ...results
    };
}
