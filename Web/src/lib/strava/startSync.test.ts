/** @jest-environment node */
import { prisma } from '@/lib/db';
import { runBackgroundTask } from '@/lib/utils/backgroundTask';
import { fetchStravaActivities, StravaTransientFetchError } from './fetch';
import { recoverStravaSyncRequests } from './startSync';

jest.mock('@/lib/db', () => ({
    prisma: { user: { findMany: jest.fn(), updateMany: jest.fn(async () => ({ count: 1 })) } },
}));
jest.mock('@/lib/redis', () => ({
    invalidateUserDashboardCache: jest.fn(), getRedisClient: jest.fn(async () => null),
}));
jest.mock('@/lib/ai/feedback', () => ({}));
jest.mock('@/lib/utils/backgroundTask', () => ({ runBackgroundTask: jest.fn() }));
jest.mock('./sync', () => ({
    StravaFitnessRebuildError: class extends Error {},
    syncUserActivities: () => fetchStravaActivities('token'),
}));

it.each([
    [503, 0, true],
    [0, 1, true],
    [403, 0, false],
    [503, 6, false],
] as const)('handles HTTP %i after %i retries under the recovery lease', async (status, attempts, retained) => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    const original = global.fetch;
    try {
        global.fetch = status ? jest.fn().mockResolvedValue({ status, ok: false, text: async () => '' })
            : jest.fn().mockRejectedValue(new TypeError('network failure'));
        (prisma.user.findMany as jest.Mock).mockResolvedValue([{
            id: 'runner', stravaSyncRange: 'SINCE_LAST_ACTIVITY', stravaSyncAttempts: attempts,
        }]);
        await recoverStravaSyncRequests();
        const [work] = (runBackgroundTask as jest.Mock).mock.calls[0];
        await expect(work()).rejects.toBeInstanceOf(status === 403 ? Error : StravaTransientFetchError);
        expect(prisma.user.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'runner', stravaSyncToken: expect.any(String) }),
            data: expect.objectContaining({
                stravaSyncRange: retained ? undefined : null,
                stravaRetryAt: retained ? new Date(Date.now() + 60_000 * 2 ** (attempts + 1)) : undefined,
            }),
        }));
    } finally {
        global.fetch = original;
        jest.useRealTimers();
    }
});
