/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';

// Lightweight CJS-compatible HS256 mock of `jose` using real Node crypto HMAC
// so mobile JWT signing, rotation, and algorithms:['HS256'] enforcement run deterministically in Jest.
jest.mock('jose', () => {
    class MockSignJWT {
        private payload: Record<string, unknown>;
        private header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' };
        constructor(payload: Record<string, unknown>) {
            this.payload = { ...payload };
        }
        setProtectedHeader(header: Record<string, unknown>) {
            this.header = { ...this.header, ...header };
            return this;
        }
        setIssuer(iss: string) {
            this.payload.iss = iss;
            return this;
        }
        setAudience(aud: string) {
            this.payload.aud = aud;
            return this;
        }
        setIssuedAt() {
            this.payload.iat = Math.floor(Date.now() / 1000);
            return this;
        }
        setExpirationTime(exp: string) {
            const seconds = exp.endsWith('d') ? parseInt(exp, 10) * 86400 : parseInt(exp, 10) * 3600;
            this.payload.exp = Math.floor(Date.now() / 1000) + (Number.isFinite(seconds) ? seconds : 3600);
            return this;
        }
        async sign(secret: Uint8Array): Promise<string> {
            const h = Buffer.from(JSON.stringify(this.header)).toString('base64url');
            const p = Buffer.from(JSON.stringify(this.payload)).toString('base64url');
            const s = createHmac('sha256', Buffer.from(secret)).update(`${h}.${p}`).digest('base64url');
            return `${h}.${p}.${s}`;
        }
    }

    async function jwtVerify(
        token: string,
        secret: Uint8Array,
        opts?: { algorithms?: string[]; issuer?: string; audience?: string }
    ) {
        const parts = token.split('.');
        if (parts.length !== 3) throw new Error('Invalid JWT');
        const [h, p, s] = parts;
        const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
        if (opts?.algorithms && !opts.algorithms.includes(header.alg)) {
            throw new Error('Disallowed JWT algorithm');
        }
        const expected = createHmac('sha256', Buffer.from(secret)).update(`${h}.${p}`).digest();
        const actual = Buffer.from(s, 'base64url');
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
            throw new Error('Invalid signature');
        }
        const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
        if (opts?.issuer && payload.iss !== opts.issuer) throw new Error('Invalid issuer');
        if (opts?.audience && payload.aud !== opts.audience) throw new Error('Invalid audience');
        if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) throw new Error('Expired');
        return { payload };
    }

    return { SignJWT: MockSignJWT, jwtVerify };
});

const mockUserFindUnique = jest.fn();
const mockUserUpdate = jest.fn();
const mockMobileRefreshCreate = jest.fn();
const mockMobileRefreshFindUnique = jest.fn();
const mockMobileRefreshUpdateMany = jest.fn();
const mockRotation = {
    $executeRaw: jest.fn(),
    mobileRefreshToken: { updateMany: jest.fn(), create: jest.fn() },
};

jest.mock('@/lib/db', () => ({
    prisma: {
        user: {
            findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
            update: (...args: unknown[]) => mockUserUpdate(...args),
        },
        mobileRefreshToken: {
            create: (...args: unknown[]) => mockMobileRefreshCreate(...args),
            findUnique: (...args: unknown[]) => mockMobileRefreshFindUnique(...args),
            updateMany: (...args: unknown[]) => mockMobileRefreshUpdateMany(...args),
        },
        $transaction: jest.fn((ops: Promise<unknown>[] | ((tx: typeof mockRotation) => unknown)) =>
            typeof ops === 'function' ? ops(mockRotation) : Promise.all(ops)),
    },
}));

jest.mock('@/auth', () => ({
    auth: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn().mockResolvedValue({ allowed: true, remaining: 19, limit: 20, resetAt: Date.now() + 60000 }),
    getClientIdentifier: jest.fn().mockReturnValue('mobile-test-client'),
    rateLimitHeaders: jest.fn(() => ({})),
}));

import { SignJWT } from 'jose';
import { POST as refreshPost } from '../route';
import { POST as logoutPost } from '@/app/api/mobile/auth/logout/route';
import { generateTokenPair, getAuthenticatedUser, verifyJWT, hashMobileRefreshToken } from '@/lib/mobile/auth';

describe('RF-19 & HN-4 Mobile Refresh Token Rotation, Replay Revocation, & JWT Hardening', () => {
    const origJwtSecret = process.env.JWT_SECRET;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.JWT_SECRET = 'mobile-test-jwt-secret-at-least-32-bytes';
    });

    afterAll(() => {
        if (origJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = origJwtSecret;
    });

    it('rotates a valid single-use refresh token and preserves familyId', async () => {
        mockMobileRefreshCreate.mockResolvedValue({ id: 'mrt-1' });
        const initial = await generateTokenPair('user-1', 0);
        const initialHash = hashMobileRefreshToken(initial.refreshToken);

        mockUserFindUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 0 });
        mockMobileRefreshFindUnique.mockResolvedValue({
            id: 'mrt-1',
            tokenHash: initialHash,
            familyId: 'fam-1',
            userId: 'user-1',
            expiresAt: new Date(Date.now() + 86400_000),
            consumedAt: null,
            revokedAt: null,
        });
        mockRotation.mobileRefreshToken.updateMany.mockResolvedValue({ count: 1 });
        mockRotation.mobileRefreshToken.create.mockResolvedValue({ id: 'mrt-2' });

        const req = new NextRequest('http://localhost/api/mobile/v1/auth/refresh', {
            method: 'POST',
            body: JSON.stringify({ refreshToken: initial.refreshToken }),
        });
        const res = await refreshPost(req);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.refreshToken).toBeDefined();
        expect(body.refreshToken).not.toBe(initial.refreshToken);

        expect(mockRotation.$executeRaw).toHaveBeenCalledWith(expect.anything(), JSON.stringify(['mobile-refresh', 'fam-1']));
        expect(mockRotation.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
            mockRotation.mobileRefreshToken.updateMany.mock.invocationCallOrder[0]
        );
        expect(mockRotation.mobileRefreshToken.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: 'mrt-1', consumedAt: null, revokedAt: null }),
            })
        );
        expect(mockRotation.mobileRefreshToken.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ familyId: 'fam-1', userId: 'user-1' }),
            })
        );
    });

    it.each([null, new Date()])('revokes the family if the atomic claim loses, even with a stale read (%s)', async consumedAt => {
        mockMobileRefreshCreate.mockResolvedValue({ id: 'mrt-1' });
        const initial = await generateTokenPair('user-1', 0);

        mockUserFindUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 0 });
        mockMobileRefreshFindUnique.mockResolvedValue({
            id: 'mrt-1',
            tokenHash: hashMobileRefreshToken(initial.refreshToken),
            familyId: 'fam-compromised',
            userId: 'user-1',
            expiresAt: new Date(Date.now() + 86400_000),
            consumedAt,
            revokedAt: null,
        });
        mockRotation.mobileRefreshToken.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 2 });

        const req = new NextRequest('http://localhost/api/mobile/v1/auth/refresh', {
            method: 'POST',
            body: JSON.stringify({ refreshToken: initial.refreshToken }),
        });
        const res = await refreshPost(req);
        expect(res.status).toBe(401);
        expect(mockRotation.$executeRaw).toHaveBeenCalledWith(expect.anything(), JSON.stringify(['mobile-refresh', 'fam-compromised']));
        expect(mockRotation.mobileRefreshToken.create).not.toHaveBeenCalled();
        expect(mockRotation.mobileRefreshToken.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { familyId: 'fam-compromised', revokedAt: null },
            })
        );
    });

    it('defaults omitted tokenVersion to 0 in both access and refresh checks', async () => {
        const secret = new TextEncoder().encode(process.env.JWT_SECRET);
        const legacyRefresh = await new SignJWT({ userId: 'user-1', type: 'refresh' })
            .setProtectedHeader({ alg: 'HS256' })
            .setIssuer('runflow')
            .setAudience('runflow-mobile')
            .setExpirationTime('1d')
            .sign(secret);

        mockUserFindUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 1 });
        const res = await refreshPost(new NextRequest('http://localhost/api/mobile/v1/auth/refresh', {
            method: 'POST',
            body: JSON.stringify({ refreshToken: legacyRefresh }),
        }));
        expect(res.status).toBe(401);

        const legacyAccess = await new SignJWT({ userId: 'user-1', type: 'access' })
            .setProtectedHeader({ alg: 'HS256' })
            .setIssuer('runflow')
            .setAudience('runflow-mobile')
            .setExpirationTime('1h')
            .sign(secret);
        mockUserFindUnique.mockResolvedValue({
            id: 'user-1',
            email: 'a@b.com',
            name: 'Runner',
            image: null,
            emailVerified: null,
            tokenVersion: 1,
        });
        const user = await getAuthenticatedUser(new NextRequest('http://localhost/api/mobile/v1/activities', {
            headers: { Authorization: `Bearer ${legacyAccess}` },
        }));
        expect(user).toBeNull();
    });

    it('revokes mobile refresh tokens on logout and rejects alg=none JWTs (HN-4)', async () => {
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({ userId: 'user-1', type: 'access', iss: 'runflow', aud: 'runflow-mobile' })).toString('base64url');
        expect(await verifyJWT(`${header}.${payload}.`)).toBeNull();

        mockMobileRefreshCreate.mockResolvedValue({ id: 'mrt-logout' });
        const pair = await generateTokenPair('user-1', 0);
        mockUserFindUnique.mockResolvedValue({
            id: 'user-1',
            email: 'a@b.com',
            name: 'Runner',
            image: null,
            emailVerified: null,
            tokenVersion: 0,
        });
        mockUserUpdate.mockResolvedValue({ id: 'user-1' });
        mockMobileRefreshUpdateMany.mockResolvedValue({ count: 1 });

        const res = await logoutPost(new NextRequest('http://localhost/api/mobile/auth/logout', {
            method: 'POST',
            headers: { Authorization: `Bearer ${pair.accessToken}` },
        }));
        expect(res.status).toBe(200);
        expect(mockMobileRefreshUpdateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { userId: 'user-1', revokedAt: null },
            })
        );
    });
});
