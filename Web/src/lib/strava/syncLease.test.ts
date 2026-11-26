import { prisma } from '@/lib/db';
import { runWithStravaSyncLease } from './syncLease';

jest.mock('@/lib/db', () => ({
    prisma: { user: { updateMany: jest.fn(async () => ({ count: 1 })) } },
}));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));

it('releases the worker lease while retaining a request eligible for recovery', async () => {
    const failure = new Error('fitness rebuild failed');
    await expect(runWithStravaSyncLease('runner', 'lease', async () => {
        throw failure;
    }, error => error === failure)).rejects.toBe(failure);

    expect(prisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: {
            stravaSyncToken: null, stravaSyncExpiresAt: null, stravaSyncRange: undefined, syncInProgress: false,
        },
    }));
});
