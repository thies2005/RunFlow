/** @jest-environment node */
import { createHash } from 'crypto';
import { encryptToken } from '@/lib/crypto';
import { exchangeStravaCodeForTokens } from '@/lib/mobile/auth';

const mockFindUser = jest.fn();
const mockCreateAccount = jest.fn();
const mockUpdateAccount = jest.fn().mockResolvedValue({ count: 1 });

jest.mock('jose', () => ({
    SignJWT: class {
        setProtectedHeader() { return this; }
        setIssuer() { return this; }
        setAudience() { return this; }
        setIssuedAt() { return this; }
        setExpirationTime() { return this; }
        async sign() { return 'jwt'; }
    },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(work => work(jest.requireMock('@/lib/db').prisma)),
        $executeRaw: jest.fn(),
        user: {
            findUnique: () => mockFindUser(),
            update: jest.fn(),
            create: async () => ({ id: 'user', tokenVersion: 0 }),
        },
        account: {
            findFirst: jest.fn(),
            create: (args: unknown) => mockCreateAccount(args),
            updateMany: (args: unknown) => mockUpdateAccount(args),
        },
        mobileRefreshToken: { create: jest.fn() },
    },
}));

describe('mobile Strava scope persistence', () => {
    const originalEnv = process.env;
    afterEach(() => {
        jest.restoreAllMocks();
        process.env = originalEnv;
    });

    it.each([
        ['new', 'read', 'read,activity:write', 'read'],
        ['existing', 'read,activity:write', undefined, 'read,activity:write'],
        ['existing', 'read', 'read,activity:write', 'read'],
        ['existing', undefined, undefined, ''],
    ])('%s account with callback %s and token %s', async (kind, scope, tokenScope, expected) => {
        process.env = {
            ...originalEnv, STRAVA_CLIENT_ID: 'client', STRAVA_CLIENT_SECRET: 'secret',
            ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), ALLOW_SIGNUPS: 'true', JWT_SECRET: 'test',
        };
        mockFindUser.mockResolvedValue(kind === 'new' ? null : { id: 'user', tokenVersion: 0 });
        jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({
            athlete: { id: 1 }, access_token: 'access', refresh_token: 'refresh',
            expires_at: 1893456000, scope: tokenScope,
        }));
        const verifier = 'x'.repeat(43);
        const code = 'pkce1.' + encryptToken(JSON.stringify({
            c: 'code', cc: createHash('sha256').update(verifier).digest('base64url'),
            exp: Date.now() + 60000, scope,
        }));
        const result = await exchangeStravaCodeForTokens(code, 'https://example.org/callback', verifier);
        expect(result).toHaveProperty('accessToken');
        const persist = kind === 'new' ? mockCreateAccount : mockUpdateAccount;
        expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ scope: expected }),
        }));
    });

    it('recreates missing Strava Account row when updateMany affects 0 rows for an existing user', async () => {
        process.env = {
            ...originalEnv, STRAVA_CLIENT_ID: 'client', STRAVA_CLIENT_SECRET: 'secret',
            ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), ALLOW_SIGNUPS: 'true', JWT_SECRET: 'test',
        };
        mockCreateAccount.mockClear();
        mockFindUser.mockResolvedValue({ id: 'user', tokenVersion: 0 });
        mockUpdateAccount.mockResolvedValueOnce({ count: 0 });
        jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({
            athlete: { id: 42 }, access_token: 'access', refresh_token: 'refresh',
            expires_at: 1893456000, scope: 'read,activity:write',
        }));
        const verifier = 'y'.repeat(43);
        const code = 'pkce1.' + encryptToken(JSON.stringify({
            c: 'code', cc: createHash('sha256').update(verifier).digest('base64url'),
            exp: Date.now() + 60000, scope: 'read,activity:write',
        }));
        const result = await exchangeStravaCodeForTokens(code, 'https://example.org/callback', verifier);
        expect(result).toHaveProperty('accessToken');
        expect(mockCreateAccount).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                userId: 'user',
                provider: 'strava',
                providerAccountId: '42',
                scope: 'read,activity:write',
            }),
        }));
    });
});
