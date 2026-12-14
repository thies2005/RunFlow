/** @jest-environment node */
import { prisma } from '@/lib/db';
import { drainStravaWebhooks } from './webhookQueue';
import { syncActivityById } from './sync';
import { StravaRateLimitError } from './rateLimit';
import { StravaActivityUnavailableError } from './fetch';

jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(work => work(prisma)),
        $executeRaw: jest.fn(),
        $queryRaw: jest.fn(async () => [{ id: 'runner' }]),
        user: { updateMany: jest.fn(async () => ({ count: 1 })), update: jest.fn() },
        stravaWebhookJob: {
            findFirst: jest.fn(async () => ({ version: 'v' })),
            findMany: jest.fn(), updateMany: jest.fn(async () => ({ count: 1 })),
        },
        account: { findMany: jest.fn(async () => [{ providerAccountId: 'owner' }]) },
        activity: { updateMany: jest.fn(), deleteMany: jest.fn(), findFirst: jest.fn() },
    },
}));
jest.mock('./sync', () => ({ syncActivityById: jest.fn(), recomputeStravaFitness: jest.fn() }));
jest.mock('@/lib/ai/feedback', () => ({}));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));

const job = { userId: 'runner', ownerId: 'owner', activityId: 1n, version: 'v',
    kind: 'upsert', attempts: 4, unavailableAttempts: 0 };

beforeEach(() => {
    jest.clearAllMocks();
    (prisma.stravaWebhookJob.findMany as jest.Mock).mockResolvedValue([job]);
});

it('does not apply a superseded title', async () => {
    (prisma.stravaWebhookJob.findMany as jest.Mock).mockResolvedValue([{ ...job, kind: 'title', title: 'stale' }]);
    (prisma.stravaWebhookJob.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    await drainStravaWebhooks('runner');
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
    expect(syncActivityById).not.toHaveBeenCalled();
});

it('restricts remote deletes and title changes to Strava imports', async () => {
    const where = { userId: 'runner', source: 'STRAVA', stravaId: 1n };
    (prisma.stravaWebhookJob.findMany as jest.Mock).mockResolvedValueOnce([{ ...job, kind: 'delete' }]);
    await drainStravaWebhooks('runner');
    expect(prisma.activity.deleteMany).toHaveBeenCalledWith({ where });
    expect(prisma.activity.updateMany).toHaveBeenCalledWith({
        where: { userId: 'runner', stravaId: 1n, source: { not: 'STRAVA' } },
        data: { stravaId: null, stravaUpload: null },
    });

    (prisma.stravaWebhookJob.findMany as jest.Mock).mockResolvedValueOnce([{ ...job, kind: 'title', title: 'Run' }]);
    (prisma.activity.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
    await drainStravaWebhooks('runner');
    expect(prisma.activity.updateMany).toHaveBeenCalledWith({ where, data: { name: 'Run' } });
});

it('defers remaining jobs without spending their retry budget', async () => {
    (prisma.stravaWebhookJob.findMany as jest.Mock).mockResolvedValue([job, { ...job, activityId: 2n }]);
    const error = new StravaRateLimitError('120');
    (syncActivityById as jest.Mock).mockRejectedValueOnce(error);
    await drainStravaWebhooks('runner');
    expect(syncActivityById).toHaveBeenCalledTimes(1);
    expect(prisma.stravaWebhookJob.updateMany).toHaveBeenCalledWith({
        where: { userId: 'runner', completedAt: null, dueAt: { lt: error.retryAt } },
        data: { dueAt: error.retryAt },
    });
});

it('does not count unrelated errors toward deletion', async () => {
    (syncActivityById as jest.Mock).mockRejectedValueOnce(new StravaActivityUnavailableError());
    await drainStravaWebhooks('runner');
    expect(prisma.activity.deleteMany).not.toHaveBeenCalled();
    expect(prisma.stravaWebhookJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ unavailableAttempts: { increment: 1 } }),
    }));
});

it('ends retries and resets the unavailable streak on the eighth non-404 failure', async () => {
    (prisma.stravaWebhookJob.findMany as jest.Mock).mockResolvedValue([{ ...job, attempts: 7, unavailableAttempts: 2 }]);
    (syncActivityById as jest.Mock).mockRejectedValueOnce(new Error('upstream failure'));
    await drainStravaWebhooks('runner');
    expect(prisma.stravaWebhookJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ unavailableAttempts: 0, completedAt: expect.any(Date) }),
    }));
});

it('does not burn attempt budget or exhaust a job on Strava 429', async () => {
    (prisma.stravaWebhookJob.findMany as jest.Mock).mockResolvedValue([{ ...job, attempts: 7, unavailableAttempts: 0 }]);
    const error = new StravaRateLimitError('60');
    (syncActivityById as jest.Mock).mockRejectedValueOnce(error);
    await drainStravaWebhooks('runner');
    expect(prisma.stravaWebhookJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ dueAt: error.retryAt, completedAt: null }),
    }));
    const firstCallData = (prisma.stravaWebhookJob.updateMany as jest.Mock).mock.calls[0][0].data;
    expect(firstCallData.attempts).toBeUndefined();
});
