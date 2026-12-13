/**
 * @jest-environment node
 */

import { updateSyncStatus, saveActivitiesToDatabase } from './persistence';
import { tryDecryptOrPlaintext } from './oauth';
import { prisma } from '@/lib/db';
import { getRedisClient } from '@/lib/redis';

jest.mock('@/lib/db', () => ({
    prisma: {
        user: { update: jest.fn() },
        activity: {
            findMany: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
        },
        $executeRaw: jest.fn(),
        $transaction: jest.fn((fn) => fn(prisma)),
    },
}));

jest.mock('@/lib/redis', () => ({
    getRedisClient: jest.fn(),
}));

jest.mock('@/lib/logging/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockedGetRedisClient = getRedisClient as jest.MockedFunction<typeof getRedisClient>;
const mockedUserUpdate = prisma.user.update as jest.Mock;

describe('updateSyncStatus', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedUserUpdate.mockResolvedValue({});
    });

    it('bumps the dashboard cache version after updating sync status', async () => {
        const incr = jest.fn().mockResolvedValue(1);
        mockedGetRedisClient.mockResolvedValue({ incr } as never);

        await updateSyncStatus('user-1', { syncInProgress: true });

        expect(mockedUserUpdate).toHaveBeenCalledWith({
            where: { id: 'user-1' },
            data: { syncInProgress: true },
        });
        expect(incr).toHaveBeenCalledWith('dashboard:cachever:user-1');
    });

    it('does not throw when redis is unavailable (null client)', async () => {
        mockedGetRedisClient.mockResolvedValue(null);

        await expect(updateSyncStatus('user-1', { syncInProgress: false })).resolves.toBeUndefined();
        expect(mockedUserUpdate).toHaveBeenCalledTimes(1);
    });

    it('does not throw when redis errors', async () => {
        mockedGetRedisClient.mockRejectedValue(new Error('redis down'));

        await expect(updateSyncStatus('user-1', { lastSyncAt: new Date() })).resolves.toBeUndefined();
    });

    it('scopes existingActivities query by userId in saveActivitiesToDatabase (RF-32)', async () => {
        (prisma.activity.findMany as jest.Mock).mockResolvedValue([]);
        (prisma.activity.create as jest.Mock).mockResolvedValue({ id: 'a1' });

        await saveActivitiesToDatabase('user-tenant-1', [
            {
                activityId: 987654,
                isNew: false,
                data: {
                    name: 'Run',
                    type: 'RUN',
                    sportType: 'Run',
                    startDate: new Date('2026-01-01T10:00:00Z'),
                    distance: 5000,
                    movingTime: 1500,
                    elapsedTime: 1500,
                    averageSpeed: 3.33,
                    maxSpeed: 4.0,
                    hasHeartrate: false,
                    totalElevation: 10,
                } as any,
            },
        ]);

        expect(prisma.activity.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { userId: 'user-tenant-1', stravaId: { in: [BigInt(987654)] } },
            })
        );
    });

    it('fails closed on decryption error in tryDecryptOrPlaintext (RF-32)', () => {
        expect(tryDecryptOrPlaintext('corrupted-ciphertext-or-plaintext', 'access', 'user-1')).toBeNull();
    });
});
