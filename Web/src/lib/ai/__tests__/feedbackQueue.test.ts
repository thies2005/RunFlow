/**
 * @jest-environment node
 */

import { processPendingFeedbackJobs } from '../feedbackQueue';
import { prisma } from '@/lib/db';
import { generateAndSaveActivityFeedback } from '@/lib/ai/feedback';

jest.mock('@/lib/db', () => ({
    prisma: {
        feedbackJob: {
            updateMany: jest.fn(),
            update: jest.fn(),
        },
        $transaction: jest.fn(),
    },
}));

jest.mock('@/lib/ai/feedback', () => ({
    generateAndSaveActivityFeedback: jest.fn(),
}));

jest.mock('@/lib/logging/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

describe('processPendingFeedbackJobs atomic claiming (RF-31)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (prisma.feedbackJob.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
        (prisma.feedbackJob.update as jest.Mock).mockResolvedValue({});
        (generateAndSaveActivityFeedback as jest.Mock).mockResolvedValue(undefined);
    });

    it('uses FOR UPDATE SKIP LOCKED inside transaction to atomically claim PENDING jobs', async () => {
        const queryRawMock = jest.fn().mockResolvedValue([
            { id: 'job-1', userId: 'u1', activityId: 'act-1', retryCount: 0, maxRetries: 3 },
        ]);
        (prisma.$transaction as jest.Mock).mockImplementation(async (cb: (tx: { $queryRaw: typeof queryRawMock }) => Promise<unknown>) => {
            return cb({ $queryRaw: queryRawMock });
        });

        const result = await processPendingFeedbackJobs();

        expect(queryRawMock).toHaveBeenCalledTimes(1);
        const templateStrings = queryRawMock.mock.calls[0][0] as TemplateStringsArray;
        const sqlText = templateStrings.join(' ');
        expect(sqlText).toContain('FOR UPDATE SKIP LOCKED');
        expect(sqlText).toContain('UPDATE "FeedbackJob"');
        expect(sqlText).toContain('RETURNING');
        expect(result).toEqual({ processed: 1, success: 1, failed: 0 });
        expect(generateAndSaveActivityFeedback).toHaveBeenCalledWith('act-1', 'u1', false, expect.any(AbortSignal));
    });

    it('processes batch concurrently via Promise.allSettled and isolates failures', async () => {
        const queryRawMock = jest.fn().mockResolvedValue([
            { id: 'job-1', userId: 'u1', activityId: 'act-1', retryCount: 0, maxRetries: 3 },
            { id: 'job-2', userId: 'u1', activityId: 'act-2', retryCount: 0, maxRetries: 3 },
        ]);
        (prisma.$transaction as jest.Mock).mockImplementation(async (cb: (tx: { $queryRaw: typeof queryRawMock }) => Promise<unknown>) => {
            return cb({ $queryRaw: queryRawMock });
        });
        (generateAndSaveActivityFeedback as jest.Mock)
            .mockRejectedValueOnce(new Error('LLM timeout'))
            .mockResolvedValueOnce(undefined);

        const result = await processPendingFeedbackJobs();
        expect(result).toEqual({ processed: 2, success: 1, failed: 1 });
        expect(prisma.feedbackJob.update).toHaveBeenCalledTimes(2);
    });
});
