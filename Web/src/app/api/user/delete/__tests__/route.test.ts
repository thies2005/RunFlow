/** @jest-environment node */
import { NextRequest } from 'next/server';
import { DELETE } from '../route';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
}));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn().mockResolvedValue({ allowed: true }),
    getClientIdentifier: jest.fn().mockReturnValue('test-client'),
}));
jest.mock('@/lib/redis', () => ({
    invalidateUserDashboardCache: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/lib/crypto', () => ({
    decryptToken: jest.fn((v: string) => `dec:${v}`),
}));
jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
        account: { findFirst: jest.fn() },
        apiRouteMetric: { deleteMany: jest.fn().mockResolvedValue({}) },
        errorLog: { deleteMany: jest.fn().mockResolvedValue({}) },
        sessionReplay: { deleteMany: jest.fn().mockResolvedValue({}) },
        user: { delete: jest.fn().mockResolvedValue({}) },
    },
}));

describe('DELETE /api/user/delete', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        jest.clearAllMocks();
        global.fetch = jest.fn().mockResolvedValue({ ok: true });
    });

    afterAll(() => {
        global.fetch = originalFetch;
    });

    it('rejects unauthenticated requests', async () => {
        jest.mocked(getAuthenticatedUser).mockResolvedValueOnce(null);
        const req = new NextRequest('http://localhost/api/user/delete', {
            method: 'DELETE',
            body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT' }),
        });
        const res = await DELETE(req);
        expect(res.status).toBe(401);
    });

    it('rejects a stale confirmation before any external or database side effect', async () => {
        jest.mocked(getAuthenticatedUser).mockResolvedValueOnce({ id: 'user-2', authMethod: 'jwt' });
        const res = await DELETE(new NextRequest('http://localhost/api/user/delete', {
            method: 'DELETE',
            body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT', expectedUserId: 'user-1' }),
        }));
        expect(res.status).toBe(409);
        expect(prisma.account.findFirst).not.toHaveBeenCalled();
        expect(prisma.user.delete).not.toHaveBeenCalled();
    });

    it('accepts mobile JWT auth, deauthorizes Strava, and deletes the user', async () => {
        jest.mocked(getAuthenticatedUser).mockResolvedValueOnce({ id: 'user-1', authMethod: 'jwt' });
        jest.mocked(prisma.account.findFirst).mockResolvedValueOnce({ access_token: 'enc-token' } as never);

        const req = new NextRequest('http://localhost/api/user/delete', {
            method: 'DELETE',
            headers: { Authorization: 'Bearer mobile-jwt' },
            body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT' }),
        });
        const res = await DELETE(req);
        expect(res.status).toBe(200);
        expect(global.fetch).toHaveBeenCalledWith(
            'https://www.strava.com/oauth/deauthorize',
            expect.objectContaining({ method: 'POST' }),
        );
        expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'user-1' } });
    });
});
