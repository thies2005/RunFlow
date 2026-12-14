/** @jest-environment node */

import { NextRequest } from 'next/server';
jest.mock('jose', () => ({
    SignJWT: class MockSignJWT {
        private payload: Record<string, unknown>;
        constructor(payload: Record<string, unknown>) { this.payload = { ...payload }; }
        setProtectedHeader() { return this; }
        setIssuer(iss: string) { this.payload.iss = iss; return this; }
        setAudience(aud: string) { this.payload.aud = aud; return this; }
        setIssuedAt() { return this; }
        setExpirationTime(exp: string) { this.payload.exp = exp; return this; }
        async sign() { return `mock.${Buffer.from(JSON.stringify(this.payload)).toString('base64url')}.sig`; }
    },
    jwtVerify: async (token: string) => {
        if (!token.startsWith('mock.') || !token.endsWith('.sig')) {
            throw new Error('Invalid JWT');
        }
        const payload = JSON.parse(Buffer.from(token.slice(5, -4), 'base64url').toString('utf8'));
        if (payload.exp === 'expired') throw new Error('JWT expired');
        return { payload };
    },
}));
import { SignJWT } from 'jose';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { GET as getChatHistory, DELETE as deleteChatHistory } from '@/app/api/ai/chat/history/route';
import { GET as getAiSettings } from '@/app/api/ai/settings/route';
import { POST as postTestKey } from '@/app/api/ai/test-key/route';
import { GET as getIntervalsConn } from '@/app/api/integrations/intervals/connection/route';
import { GET as getPlans } from '@/app/api/plans/route';
import { POST as postEmailLogin } from '@/app/api/mobile/v1/auth/email-login/route';
import { POST as postMobileActivity } from '@/app/api/mobile/v1/activities/route';
import { PUT as putMobileActivity } from '@/app/api/mobile/v1/activities/[id]/route';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/integrations/intervals', () => ({
    saveIntervalsConnection: jest.fn(),
    updateIntervalsConnectionSettings: jest.fn(),
}));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(async () => ({ allowed: true, remaining: 10, resetAt: Date.now() + 60000 })),
    getClientIdentifier: jest.fn(() => 'test-client'),
    RATE_LIMITS: { general: {}, settings: {}, activities: {} },
    rateLimitHeaders: jest.fn(() => ({})),
    resetRateLimit: jest.fn(async () => {}),
}));
jest.mock('@/lib/redis', () => ({
    invalidateUserDashboardCache: jest.fn(async () => {}),
}));
jest.mock('@/lib/ai', () => ({
    getUsageStats: jest.fn(async () => ({ daily: 0, monthly: 0 })),
}));
jest.mock('@/lib/ai/routing', () => ({
    getAvailableModelsForUser: jest.fn(async () => ({ models: [], modeDefaults: {}, isByok: false })),
    detectByokProviderType: jest.fn(() => 'openai'),
    parseApiKeys: jest.fn((k: string) => [k]),
}));
jest.mock('@/lib/ai/providers', () => ({
    testAiConfig: jest.fn(async () => ({ success: true, model: 'gpt-4o-mini' })),
    tryDecryptAiKey: jest.fn((k: string) => k),
    validateBaseUrl: jest.fn(() => true),
}));
jest.mock('@/lib/admin/auth', () => ({
    COOKIE_NAME: 'runflow_admin_token',
    requireAdmin: jest.fn(async () => ({
        error: new Response(JSON.stringify({ error: 'Admin Unauthorized' }), { status: 401 }),
    })),
}));
jest.mock('@/lib/auth/auth-email', () => ({
    verifyPassword: jest.fn(async () => true),
}));
jest.mock('@/lib/health/consent-gate', () => ({
    healthDataConsentWithdrawn: jest.fn(async () => false),
    HEALTH_DATA_WITHDRAWN_MESSAGE: 'Consent withdrawn',
}));
jest.mock('@/lib/metrics/fitnessCache', () => ({
    updateFitnessCache: jest.fn(async () => {}),
}));
jest.mock('@/lib/strava/transform', () => ({
    enrichActivityMetrics: jest.fn(() => ({
        trimp: 50,
        runningTss: 45,
        estimatedVdot: 52,
        calculatedCalories: 400,
        zoneTimes: { z1: 10, z2: 20, z3: 30, z4: 0, z5: 0, z6: 0, z7: 0 },
    })),
}));
jest.mock('@/lib/db', () => ({
    prisma: {
        user: { findUnique: jest.fn() },
        mobileRefreshToken: { create: jest.fn(async () => ({ id: 'rt-1' })) },
        chatMessage: { findMany: jest.fn(), deleteMany: jest.fn() },
        userAiSettings: { findUnique: jest.fn() },
        globalAiSettings: { findUnique: jest.fn() },
        syncConnection: { findUnique: jest.fn() },
        goal: { findMany: jest.fn() },
        activity: { findMany: jest.fn(async () => []), findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), findUnique: jest.fn() },
        $executeRaw: jest.fn(),
        $transaction: jest.fn(),
    },
}));

const TEST_SECRET = 'cycle1-test-jwt-secret-32-bytes-minimum';
const savedSecret = process.env.JWT_SECRET;

async function makeAccessToken(userId: string, tokenVersion = 1, expiry = '1h') {
    return new SignJWT({ userId, type: 'access', tokenVersion })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer('runflow')
        .setAudience('runflow-mobile')
        .setExpirationTime(expiry)
        .sign(new TextEncoder().encode(TEST_SECRET));
}

beforeAll(() => {
    process.env.JWT_SECRET = TEST_SECRET;
});

afterAll(() => {
    if (savedSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = savedSecret;
});

beforeEach(() => {
    jest.clearAllMocks();
    (auth as jest.Mock).mockResolvedValue(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: 'user-1',
        email: 'runner@example.com',
        name: 'Runner',
        image: null,
        emailVerified: new Date('2026-01-01T00:00:00.000Z'),
        passwordHash: 'hashed',
        tokenVersion: 1,
        isAdmin: false,
    });
    (prisma.$transaction as jest.Mock).mockImplementation(async (cb: (tx: unknown) => unknown) => cb(prisma));
});

describe('Cycle 1 unified auth & mobile wire contracts', () => {
    it('accepts case-insensitive bearer header and fails closed on invalid bearer', async () => {
        const jwt = await makeAccessToken('user-1');
        const reqLower = new NextRequest('http://localhost/api/test', {
            headers: { authorization: `bearer   ${jwt}  ` },
        });
        const user = await getAuthenticatedUser(reqLower);
        expect(user).toEqual({
            id: 'user-1',
            email: 'runner@example.com',
            name: 'Runner',
            image: null,
            authMethod: 'jwt',
        });

        // Invalid Bearer must NOT fall back to web session
        (auth as jest.Mock).mockResolvedValue({ user: { id: 'cookie-user' } });
        const reqInvalid = new NextRequest('http://localhost/api/test', {
            headers: { authorization: 'Bearer invalid.jwt.token' },
        });
        expect(await getAuthenticatedUser(reqInvalid)).toBeNull();
        expect(auth).not.toHaveBeenCalled();
    });

    it('fetches and deletes activity chat history without forcing sessionId: null', async () => {
        const jwt = await makeAccessToken('user-1');
        (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
        (prisma.chatMessage.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

        const resGet = await getChatHistory(
            new NextRequest('http://localhost/api/ai/chat/history?activityId=act-42', {
                headers: { Authorization: `Bearer ${jwt}` },
            })
        );
        expect(resGet.status).toBe(200);
        expect(prisma.chatMessage.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { userId: 'user-1', activityId: 'act-42' },
            })
        );

        const resDel = await deleteChatHistory(
            new NextRequest('http://localhost/api/ai/chat/history?activityId=act-42', {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${jwt}` },
            })
        );
        expect(resDel.status).toBe(200);
        expect(prisma.chatMessage.deleteMany).toHaveBeenCalledWith({
            where: { userId: 'user-1', activityId: 'act-42' },
        });
    });

    it('authenticates /api/ai/settings via mobile Bearer and masks encrypted key without ciphertext slice', async () => {
        const jwt = await makeAccessToken('user-1');
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({
            userId: 'user-1',
            aiEnabled: true,
            customApiKey: 'enc:v1:iv:abcdef1234',
        });
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({
            dailyMessageLimit: 50,
            monthlyMessageLimit: 500,
        });

        const res = await getAiSettings(
            new NextRequest('http://localhost/api/ai/settings', {
                headers: { Authorization: `Bearer ${jwt}` },
            })
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.settings.customApiKey).toBe('••••••••');
        expect(body.settings.hasCustomApiKey).toBe(true);
    });

    it('allows mobile Bearer JWT on /api/ai/test-key without hitting admin auth', async () => {
        const jwt = await makeAccessToken('user-1');
        const res = await postTestKey(
            new NextRequest('http://localhost/api/ai/test-key', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${jwt}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ apiKey: 'sk-test-1234567890', provider: 'openai' }),
            })
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.valid).toBe(true);
    });

    it('authenticates Intervals.icu connection via mobile Bearer and fails closed on /api/plans', async () => {
        const jwt = await makeAccessToken('user-1');
        (prisma.syncConnection.findUnique as jest.Mock).mockResolvedValue(null);

        const resConn = await getIntervalsConn(
            new NextRequest('http://localhost/api/integrations/intervals/connection', {
                headers: { Authorization: `Bearer ${jwt}` },
            })
        );
        expect(resConn.status).toBe(200);
        expect(await resConn.json()).toEqual({ connected: false, connection: null });

        // Inverted dual-auth regression: invalid Bearer must return 401 even if web cookie session exists
        (auth as jest.Mock).mockResolvedValue({ user: { id: 'cookie-user' } });
        const resPlans = await getPlans(
            new NextRequest('http://localhost/api/plans', {
                headers: { Authorization: 'Bearer expired.or.bad' },
            })
        );
        expect(resPlans.status).toBe(401);
        expect(auth).not.toHaveBeenCalled();
    });

    it('returns boolean emailVerified on /api/mobile/v1/auth/email-login', async () => {
        const res = await postEmailLogin(
            new NextRequest('http://localhost/api/mobile/v1/auth/email-login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: 'runner@example.com', password: 'secret' }),
            })
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.user.emailVerified).toBe(true);
    });

    it.each(['RUNFLOW', 'HEALTH_CONNECT', 'INTERVALS_ICU', undefined])(
        'preserves source %s, multi-sport training type, watts and notes on mobile activity POST', async source => {
        const jwt = await makeAccessToken('user-1');
        const nowIso = new Date().toISOString();
        (prisma.activity.findFirst as jest.Mock).mockResolvedValue(null);
        (prisma.activity.create as jest.Mock).mockImplementation(async ({ data }) => ({
            id: 'act-new',
            ...data,
        }));
        (prisma.activity.findUnique as jest.Mock).mockImplementation(async () => ({
            id: 'act-new',
            stravaId: BigInt(-1),
            startDate: new Date(nowIso),
            trainingType: 'BRICK',
            description: 'Felt strong on transition',
        }));

        const res = await postMobileActivity(
            new NextRequest('http://localhost/api/mobile/v1/activities', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${jwt}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    source,
                    name: 'Sunday Brick',
                    type: 'RIDE',
                    startDate: nowIso,
                    distance: 40000,
                    movingTime: 4200,
                    elapsedTime: 4300,
                    trainingType: 'BRICK',
                    notes: 'Felt strong on transition',
                    streams: { time: [0, 1, 2], watts: [210, 225, 240] },
                }),
            })
        );
        expect(res.status).toBe(201);
        expect(prisma.activity.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    source: source ?? 'HEALTH_CONNECT', stravaId: null,
                    trainingType: 'BRICK',
                    description: 'Felt strong on transition',
                    streams: { time: [0, 1, 2], watts: [210, 225, 240] },
                }),
            })
        );
    });

    it('fails closed on empty/malformed Bearer header and tokenVersion mismatch', async () => {
        (auth as jest.Mock).mockResolvedValue({ user: { id: 'cookie-user' } });
        const emptyBearerReq = new NextRequest('http://localhost/api/test', {
            headers: { authorization: 'Bearer   ' },
        });
        expect(await getAuthenticatedUser(emptyBearerReq)).toBeNull();
        expect(auth).not.toHaveBeenCalled();

        const staleJwt = await makeAccessToken('user-1', 0);
        const staleReq = new NextRequest('http://localhost/api/test', {
            headers: { authorization: `Bearer ${staleJwt}` },
        });
        expect(await getAuthenticatedUser(staleReq)).toBeNull();
        expect(auth).not.toHaveBeenCalled();
    });

    it('blocks non-admin mobile Bearer on /api/ai/test-key when providerId is passed', async () => {
        const jwt = await makeAccessToken('user-1');
        const res = await postTestKey(
            new NextRequest('http://localhost/api/ai/test-key', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${jwt}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ providerId: 'prov-1', provider: 'openai' }),
            })
        );
        expect(res.status).toBe(401);
    });

    it('scopes /api/ai/chat/history to sessionId: null when neither param is provided', async () => {
        const jwt = await makeAccessToken('user-1');
        (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
        const res = await getChatHistory(
            new NextRequest('http://localhost/api/ai/chat/history', {
                headers: { Authorization: `Bearer ${jwt}` },
            })
        );
        expect(res.status).toBe(200);
        expect(prisma.chatMessage.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { userId: 'user-1', sessionId: null },
            })
        );
    });

    it('persists notes to description on PUT /api/mobile/v1/activities/[id]', async () => {
        const jwt = await makeAccessToken('user-1');
        const now = new Date();
        (prisma.activity.findFirst as jest.Mock).mockResolvedValue({
            id: 'act-1',
            userId: 'user-1',
            startDate: now,
        });
        (prisma.activity.update as jest.Mock).mockResolvedValue({
            id: 'act-1',
            userId: 'user-1',
            stravaId: BigInt(-1),
            startDate: now,
            createdAt: now,
            updatedAt: now,
            description: 'Updated note',
        });

        const res = await putMobileActivity(
            new NextRequest('http://localhost/api/mobile/v1/activities/act-1', {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${jwt}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ notes: 'Updated note' }),
            }),
            { params: Promise.resolve({ id: 'act-1' }) }
        );
        expect(res.status).toBe(200);
        expect(prisma.activity.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'act-1' },
                data: { description: 'Updated note' },
            })
        );
    });
});
