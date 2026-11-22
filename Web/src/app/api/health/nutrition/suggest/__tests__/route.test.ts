/**
 * @jest-environment node
 */

import { POST } from '../route';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { executeCompletionWithFallback } from '@/lib/ai/executor';
import { checkRateLimitAsync } from '@/lib/rateLimit';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/ai/executor', () => ({
    executeCompletionWithFallback: jest.fn(),
}));
jest.mock('@/lib/ai/usage', () => ({
    ...jest.requireActual('@/lib/ai/usage'),
    incrementUsage: jest.fn(async () => undefined),
}));
jest.mock('@/lib/logging/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/lib/db', () => {
    let userRow: Record<string, unknown> = {};
    let globalRow: Record<string, unknown> = {};
    return {
        prisma: {
            __setUser: (r: Record<string, unknown>) => {
                userRow = { ...r };
            },
            __getUser: () => ({ ...userRow }),
            __setGlobal: (r: Record<string, unknown>) => {
                globalRow = { ...r };
            },
            userAiSettings: {
                findUnique: jest.fn(async () => ({ ...userRow })),
                updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                    if (where.mealSuggestsUsedToday && typeof where.mealSuggestsUsedToday === 'object' && 'lt' in where.mealSuggestsUsedToday) {
                        if ((userRow.mealSuggestsUsedToday as number) >= (where.mealSuggestsUsedToday.lt as number)) {
                            return { count: 0 };
                        }
                    }
                    if (where.mealSuggestsUsedToday && typeof where.mealSuggestsUsedToday === 'object' && 'gt' in where.mealSuggestsUsedToday) {
                        if ((userRow.mealSuggestsUsedToday as number) <= (where.mealSuggestsUsedToday.gt as number)) {
                            return { count: 0 };
                        }
                    }
                    for (const [k, v] of Object.entries(data)) {
                        if (v && typeof v === 'object' && 'increment' in (v as object)) {
                            userRow[k] = ((userRow[k] as number) || 0) + (v as { increment: number }).increment;
                        } else if (v && typeof v === 'object' && 'decrement' in (v as object)) {
                            userRow[k] = ((userRow[k] as number) || 0) - (v as { decrement: number }).decrement;
                        } else {
                            userRow[k] = v;
                        }
                    }
                    return { count: 1 };
                }),
            },
            globalAiSettings: {
                findUnique: jest.fn(async () => ({ ...globalRow })),
            },
            savedMeal: {
                findMany: jest.fn(async () => []),
            },
            nutritionLog: {
                groupBy: jest.fn(async () => []),
            },
            foodItem: {
                findMany: jest.fn(async () => []),
            },
        },
    };
});

const DB = prisma as unknown as {
    __setUser: (r: Record<string, unknown>) => void;
    __getUser: () => Record<string, unknown>;
    __setGlobal: (r: Record<string, unknown>) => void;
};

describe('POST /api/health/nutrition/suggest (RF-06, NV-04)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (auth as jest.Mock).mockResolvedValue({ user: { id: 'u1' } });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        DB.__setGlobal({
            id: 'singleton',
            tier1MealSuggestLimit: 1,
            tier2MealSuggestLimit: 3,
            tier3MealSuggestLimit: 5,
            tier1DailyTokenLimit: 30000,
            tier1MonthlyTokenLimit: 300000,
        });
        DB.__setUser({
            userId: 'u1',
            usageTier: 'tier1',
            aiEnabled: true,
            adminAllowed: true,
            mealSuggestsUsedToday: 0,
            inputTokensUsedToday: 0,
            outputTokensUsedToday: 0,
            inputTokensUsedThisMonth: 0,
            outputTokensUsedThisMonth: 0,
            lastUsageReset: new Date(),
        });
    });

    it('returns 429 when rate limit is exceeded before hitting DB or LLM (RF-06)', async () => {
        (checkRateLimitAsync as jest.Mock).mockResolvedValueOnce({ allowed: false, resetAt: Date.now() + 5000 });
        const req = new Request('http://localhost/api/health/nutrition/suggest', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ remainingCalories: 500 }),
        });

        const res = await POST(req);
        expect(res.status).toBe(429);
        expect(executeCompletionWithFallback).not.toHaveBeenCalled();
    });

    it('keeps mealSuggest slot consumed when provider returns non-JSON (RF-06)', async () => {
        (executeCompletionWithFallback as jest.Mock).mockResolvedValueOnce({
            text: 'Not JSON at all',
            targetUsed: { providerId: 'p1', model: 'gpt-4o-mini' },
        });
        const req = new Request('http://localhost/api/health/nutrition/suggest', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ remainingCalories: 600, remainingProtein: 40, remainingCarbs: 60, remainingFats: 15 }),
        });

        const res = await POST(req);
        expect(res.status).toBe(500);
        expect(DB.__getUser().mealSuggestsUsedToday).toBe(1);
    });
});
