/** @jest-environment node */
import { prisma } from '@/lib/db';
import { refreshStravaToken } from './oauth';

jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(work => work(prisma)),
        $executeRaw: jest.fn(),
        account: { findFirst: jest.fn(), updateMany: jest.fn() },
    },
}));
jest.mock('@/lib/crypto', () => ({ encryptToken: (value: string) => value, decryptToken: (value: string) => value }));

it('reads credentials after locking and rejects a lost rotation race', async () => {
    const account = { id: 'account', access_token: 'old', refresh_token: 'previous', expires_at: 1 };
    (prisma.account.findFirst as jest.Mock).mockResolvedValue(account);
    (prisma.account.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
        access_token: 'new', refresh_token: 'rotated', expires_at: 1234,
    }) });
    await expect(refreshStravaToken('runner')).rejects.toThrow('account changed');
    expect((prisma.$executeRaw as jest.Mock).mock.invocationCallOrder[0])
        .toBeLessThan((prisma.account.findFirst as jest.Mock).mock.invocationCallOrder[0]);
    expect(prisma.account.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { ...account, userId: 'runner', provider: 'strava' },
    }));
});
