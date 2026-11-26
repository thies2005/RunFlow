/**
 * @jest-environment node
 *
 * Regression tests for the CalorieSnap daily quota lost update
 * (p3: caloriesnap.quota.lost-update).
 *
 * The prisma mock emulates read-committed, no-lock database semantics: reads
 * return point-in-time snapshots after a macrotask yield, while updateMany
 * evaluates its WHERE clause and applies the mutation as ONE synchronous unit
 * (a single SQL UPDATE with row locking). With the old read-compare-then-set
 * code, concurrent scans straddling the multi-second Gemini round-trip all
 * passed the same stale pre-check, each issued a paid provider call, and
 * their absolute write-backs collapsed into a single counter increment. With
 * the atomic pre-call reservation, concurrent requests beyond the tier limit
 * must be rejected BEFORE any provider spend, and failures must refund the
 * claimed unit (mirroring src/lib/ai/__tests__/feedback-quota.test.ts).
 */
import { POST } from '../route';

type NumberFilter = number | { lt?: number; gt?: number };

jest.mock('@/lib/db', () => {
    type Row = Record<string, unknown>;

    const rows = new Map<string, Row>();
    const updateManyCalls: Array<{ where: unknown; data: unknown }> = [];
    let globalSettings: Row | null = null;

    function rowMatches(row: Row, where: Record<string, unknown>): boolean {
        return Object.entries(where).every(([key, filter]) => {
            const actual = row[key];
            if (actual instanceof Date) {
                const dateFilter = filter as { lt?: Date; gte?: Date };
                if (dateFilter.lt !== undefined && !(actual.getTime() < dateFilter.lt.getTime())) return false;
                if (dateFilter.gte !== undefined && !(actual.getTime() >= dateFilter.gte.getTime())) return false;
                return dateFilter.lt !== undefined || dateFilter.gte !== undefined;
            }
            if (typeof actual === 'number') {
                const numFilter = filter as NumberFilter;
                if (typeof numFilter === 'number') return actual === numFilter;
                if (numFilter.lt !== undefined && !(actual < numFilter.lt)) return false;
                if (numFilter.gt !== undefined && !(actual > numFilter.gt)) return false;
                return true;
            }
            return actual === filter;
        });
    }

    function applyData(row: Row, data: Record<string, unknown>): void {
        for (const [key, op] of Object.entries(data)) {
            if (op !== null && typeof op === 'object' && 'increment' in (op as object)) {
                row[key] = (row[key] as number) + (op as { increment: number }).increment;
            } else if (op !== null && typeof op === 'object' && 'decrement' in (op as object)) {
                row[key] = (row[key] as number) - (op as { decrement: number }).decrement;
            } else {
                row[key] = op;
            }
        }
    }

    const defaults = (): Row => ({
        userId: '',
        usageTier: 'tier1',
        adminAllowed: true,
        aiEnabled: true,
        lastUsageReset: new Date(),
        calorieSnapsUsedToday: 0,
    });

    const prisma: any = {
        __setRow(partial: Row) {
            const row = { ...defaults(), ...partial };
            rows.set(row.userId as string, row);
        },
        __getRow(userId: string) {
            return rows.get(userId) ? { ...rows.get(userId) } : null;
        },
        __setGlobal(settings: Row | null) {
            globalSettings = settings;
        },
        __updateManyCalls: updateManyCalls,
        __reset() {
            rows.clear();
            updateManyCalls.length = 0;
            globalSettings = null;
        },
        userAiSettings: {
            findUnique: async ({ where }: { where: { userId: string } }) => {
                await new Promise((resolve) => setImmediate(resolve));
                const row = rows.get(where.userId);
                return row ? { ...row } : null;
            },
            update: async () => null,
            updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                updateManyCalls.push({ where: args.where, data: args.data });
                const matched: Row[] = [];
                for (const row of rows.values()) {
                    if (rowMatches(row, args.where)) matched.push(row);
                }
                for (const row of matched) {
                    applyData(row, args.data);
                }
                return { count: matched.length };
            },
        },
        globalAiSettings: {
            findUnique: async () => globalSettings,
        },
        aiProvider: {
            findFirst: async () => ({ id: 'p1', type: 'google', isActive: true, baseUrl: 'https://gemini.example', apiKey: 'enc' }),
            findMany: async () => [
                {
                    id: 'p1',
                    name: 'Gemini',
                    slug: 'google',
                    type: 'google',
                    isActive: true,
                    baseUrl: 'https://gemini.example',
                    apiKey: 'enc',
                    models: ['gemini-test'],
                    monthlyTokenLimit: null,
                    monthlyInputTokensUsed: 0,
                    monthlyOutputTokensUsed: 0,
                    lastUsageReset: new Date(),
                },
            ],
            findUnique: async () => null,
        },
    };

    return { prisma };
});

jest.mock('@/lib/ai/executor', () => ({
    executeVisionWithFallback: jest.fn(),
    executeCompletionWithFallback: jest.fn(),
}));

jest.mock('@/lib/ai/usage', () => ({
    ...jest.requireActual('@/lib/ai/usage'),
    incrementUsage: jest.fn(async () => undefined),
}));

jest.mock('@/auth', () => ({
    auth: jest.fn(async () => ({ user: { id: 'u1' } })),
}));

jest.mock('@/lib/logging/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@/lib/utils/imageMagic', () => ({
    detectImageMime: jest.fn(() => 'image/jpeg'),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(async () => ({ allowed: true })),
    rateLimitHeaders: jest.fn(() => ({ 'Retry-After': '60' })),
}));

import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { AiProviderError } from '@/lib/ai/errors';
import { executeVisionWithFallback } from '@/lib/ai/executor';
import { checkRateLimitAsync } from '@/lib/rateLimit';

const ENGINE = prisma as any;

const VALID_SCAN = JSON.stringify({
    mealName: 'Oatmeal',
    items: [{ name: 'Oats', estimatedGrams: 40, calories: 150, protein: 5, carbs: 27, fats: 3 }],
    totalCalories: 150,
    totalProtein: 5,
    totalCarbs: 27,
    totalFats: 3,
    confidence: 'high',
});

function visionOk(text: string) {
    return {
        text,
        attempts: 1,
        targetUsed: {
            providerId: 'p1',
            providerSlug: 'google',
            providerName: 'Gemini',
            provider: 'google' as const,
            baseUrl: 'https://gemini.example',
            apiKey: 'test-key',
            apiKeys: ['test-key'],
            model: 'gemini-test',
            keyOverride: false,
            isByok: false,
        },
    };
}

function buildRequest(): Request {
    return new Request('http://localhost/api/health/nutrition/scan-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'data:image/jpeg;base64,AAAA' }),
    });
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
}

describe('POST /api/health/nutrition/scan-image CalorieSnap quota reservation', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (auth as jest.Mock).mockResolvedValue({ user: { id: 'u1' } });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        ENGINE.__reset();
        ENGINE.__setGlobal({
            id: 'singleton',
            calorieSnapModel: 'gemini-test',
            tier1CalorieSnapLimit: 1,
            tier2CalorieSnapLimit: 3,
            tier3CalorieSnapLimit: 6,
        });
        ENGINE.__setRow({ userId: 'u1', usageTier: 'tier1' });
        (executeVisionWithFallback as jest.Mock).mockImplementation(async () => visionOk(VALID_SCAN));
    });

    it('enforces the tier limit sequentially (control)', async () => {
        const first = await POST(buildRequest());
        expect(first.status).toBe(200);
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(1);

        const second = await POST(buildRequest());
        expect(second.status).toBe(429);
        const body = await second.json();
        expect(body.limitReached).toBe(true);

        expect(executeVisionWithFallback).toHaveBeenCalledTimes(1);
    });

    it('rejects concurrent scans beyond the limit with exactly one provider call', async () => {
        // The audit race: several concurrent requests while the winner sits
        // inside the multi-second Gemini call. The reservation must reject
        // the others BEFORE any provider spend.
        const providerStarted = deferred<void>();
        const inFlight = deferred<ReturnType<typeof visionOk>>();
        (executeVisionWithFallback as jest.Mock).mockImplementation(() => {
            providerStarted.resolve();
            return inFlight.promise;
        });

        const requests = [POST(buildRequest()), POST(buildRequest()), POST(buildRequest())];
        await providerStarted.promise;
        inFlight.resolve(visionOk(VALID_SCAN));

        const responses = await Promise.all(requests);
        expect(responses.map((response) => response.status).sort()).toEqual([200, 429, 429]);

        expect(executeVisionWithFallback).toHaveBeenCalledTimes(1);
        // The lost update is gone: three attempts advanced the counter by one.
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(1);
    });

    it('claims the slot with a conditional update guarded by the tier limit', async () => {
        await POST(buildRequest());

        const claim = ENGINE.__updateManyCalls.find(
            (call: any) => call.data && typeof call.data.calorieSnapsUsedToday === 'object'
        );
        expect(claim).toBeDefined();
        expect(claim.where).toEqual({
            userId: 'u1',
            calorieSnapsUsedToday: { lt: 1 },
            lastUsageReset: { gte: expect.any(Date), lt: expect.any(Date) },
        });
        expect(claim.data.calorieSnapsUsedToday).toEqual({ increment: 1 });
    });

    it('releases the reservation when the provider call fails', async () => {
        (executeVisionWithFallback as jest.Mock).mockRejectedValueOnce(
            new AiProviderError({
                code: 'PROVIDER_UNAVAILABLE',
                httpStatus: 502,
                userMessage: 'AI provider returned an error',
            })
        );

        const res = await POST(buildRequest());
        expect(res.status).toBe(502);

        // Claim incremented to 1, then the guarded decrement refunded it.
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(0);
        const counterWrites = ENGINE.__updateManyCalls.filter(
            (call: any) => typeof call.data.calorieSnapsUsedToday === 'object'
        );
        expect(counterWrites).toHaveLength(2); // claim + refund
        const refund = counterWrites[1];
        expect(refund.where).toEqual({
            userId: 'u1',
            calorieSnapsUsedToday: { gt: 0 },
            lastUsageReset: counterWrites[0].where.lastUsageReset,
        });
        expect(refund.data.calorieSnapsUsedToday).toEqual({ decrement: 1 });

        // The released slot is claimable again.
        (executeVisionWithFallback as jest.Mock).mockImplementation(async () => visionOk(VALID_SCAN));
        const retry = await POST(buildRequest());
        expect(retry.status).toBe(200);
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(1);
    });

    it('keeps the reservation spent and records usage when the AI response has no items (RF-06)', async () => {
        (executeVisionWithFallback as jest.Mock).mockImplementation(async () => visionOk(JSON.stringify({ nope: true })));

        const res = await POST(buildRequest());
        expect(res.status).toBe(422);
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(1);
        expect(executeVisionWithFallback).toHaveBeenCalledTimes(1);
    });

    it('keeps the reservation spent when the AI response has no text content (RF-06)', async () => {
        (executeVisionWithFallback as jest.Mock).mockImplementation(async () => visionOk(''));

        const res = await POST(buildRequest());
        expect(res.status).toBe(422);
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(1);
    });

    it('rejects captions over 1000 chars before provider spend (RF-06)', async () => {
        const req = new Request('http://localhost/api/health/nutrition/scan-image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                imageBase64: 'data:image/jpeg;base64,AAAA',
                caption: 'x'.repeat(1001),
            }),
        });

        const res = await POST(req);
        expect(res.status).toBe(400);
        expect(executeVisionWithFallback).not.toHaveBeenCalled();
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(0);
    });

    it('enforces per-user rate limit on calorieSnap requests (RF-06)', async () => {
        (checkRateLimitAsync as jest.Mock).mockResolvedValueOnce({
            allowed: false,
            resetAt: Date.now() + 60_000,
        });

        const blocked = await POST(buildRequest());
        expect(blocked.status).toBe(429);
        const blockedBody = await blocked.json();
        expect(blockedBody.error).toContain('Too many requests');
        expect(checkRateLimitAsync).toHaveBeenCalledWith('u1', {
            limit: 20,
            windowSeconds: 60,
            prefix: 'nutrition-scan-image',
        });
        expect(executeVisionWithFallback).not.toHaveBeenCalled();
    });

    it('does not claim a slot for BYOK users on the none tier', async () => {
        ENGINE.__setRow({
            userId: 'u1',
            usageTier: 'none',
            customApiKey: 'enc:own-key',
            customBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        });

        const first = await POST(buildRequest());
        const second = await POST(buildRequest());
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);

        expect(executeVisionWithFallback).toHaveBeenCalledTimes(2);
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(0);
        // The lazy rollover may run (a no-op UPDATE), but no claim/refund ever
        // increments or decrements the counter.
        const counterWrites = ENGINE.__updateManyCalls.filter(
            (call: any) => typeof call.data.calorieSnapsUsedToday === 'object'
        );
        expect(counterWrites).toHaveLength(0);
    });

    it('rejects none-tier users without a customApiKey with 403 NOT_CONFIGURED', async () => {
        ENGINE.__setRow({ userId: 'u1', usageTier: 'none', customApiKey: null });

        const res = await POST(buildRequest());
        expect(res.status).toBe(403);
        const body = await res.json();
        expect(body.errorCode).toBe('NOT_CONFIGURED');
        expect(executeVisionWithFallback).not.toHaveBeenCalled();
    });

    it('rolls the counter over on a new day before claiming', async () => {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        ENGINE.__setRow({ userId: 'u1', usageTier: 'tier1', lastUsageReset: yesterday, calorieSnapsUsedToday: 1 });

        const res = await POST(buildRequest());
        expect(res.status).toBe(200);

        // 0 after rollover + 1 claim
        expect(ENGINE.__getRow('u1').calorieSnapsUsedToday).toBe(1);

        expect(
            ENGINE.__updateManyCalls.some(
                (call: any) => call.data?.calorieSnapsUsedToday === 0 && call.where?.userId === 'u1'
            )
        ).toBe(true);
    });

    it('fast-rejects on a fresh snapshot at the limit without touching the provider', async () => {
        ENGINE.__setRow({ userId: 'u1', usageTier: 'tier1', calorieSnapsUsedToday: 1, lastUsageReset: new Date() });

        const res = await POST(buildRequest());
        expect(res.status).toBe(429);
        expect(executeVisionWithFallback).not.toHaveBeenCalled();
        const counterWrites = ENGINE.__updateManyCalls.filter(
            (call: any) => typeof call.data.calorieSnapsUsedToday === 'object'
        );
        expect(counterWrites).toHaveLength(0);
    });
});
