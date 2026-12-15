/** @jest-environment node */
import { prisma } from '@/lib/db';
import { POST } from './route';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(async () => ({ id: 'runner', authMethod: 'jwt' })),
}));
jest.mock('@/lib/crypto', () => ({ decryptToken: jest.fn() }));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));
jest.mock('@/lib/metrics/fitnessCache', () => ({ updateFitnessCache: jest.fn() }));
jest.mock('@/lib/db', () => ({
    prisma: {
        $executeRaw: jest.fn(),
        $transaction: jest.fn(work => work(prisma)),
        account: { findFirst: jest.fn(), deleteMany: jest.fn() },
        stravaWebhookJob: { deleteMany: jest.fn() },
        user: { update: jest.fn() },
        activity: { updateMany: jest.fn(), deleteMany: jest.fn(async () => ({ count: 1 })), findFirst: jest.fn() },
        dailyFitness: { deleteMany: jest.fn() },
    },
}));

it('deletes only Strava imports, preserving exported originals and negative placeholders', async () => {
    const response = await POST(new Request('http://localhost/api/user/strava/disconnect', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-jwt' },
        body: JSON.stringify({ deleteActivities: true }),
    }));
    expect(response.status).toBe(200);
    expect(prisma.activity.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: { stravaId: null, stravaUpload: null },
    }));
    expect(prisma.activity.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'runner', source: 'STRAVA', stravaId: { gt: 0n } },
    });
});
