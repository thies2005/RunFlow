/**
 * @jest-environment node
 */

import { NextRequest } from 'next/server';
import { POST } from '../route';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkPlanBuilderEligibility } from '@/lib/ai/routing';
import { checkRateLimitAsync } from '@/lib/rateLimit';
import { reserveUsageSlot } from '@/lib/ai';

jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: jest.fn() }));
jest.mock('@/lib/db', () => ({
    prisma: {
        goal: { findFirst: jest.fn() },
    },
}));
jest.mock('@/lib/ai/routing', () => ({ checkPlanBuilderEligibility: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(() => '127.0.0.1'),
    RATE_LIMITS: { aiChat: { limit: 30, windowSeconds: 60, prefix: 'ai-chat' } },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/ai', () => ({
    reserveUsageSlot: jest.fn(),
    releaseUsageReservation: jest.fn(),
    incrementUsage: jest.fn(),
    countTokens: jest.fn(() => 10),
}));
jest.mock('@/lib/ai/executor', () => ({
    executeStreamWithFallback: jest.fn(),
    executeVisionWithFallback: jest.fn(),
}));
jest.mock('@/lib/logging/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

describe('POST /api/plan-advanced/[goalId]/ai-chat size bounds (RF-31, NV-04)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'u1', authMethod: 'session' });
        (checkPlanBuilderEligibility as jest.Mock).mockResolvedValue({ canUsePlanBuilder: true });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
    });

    it('rejects oversized base64 image string before Buffer.from allocation (RF-31)', async () => {
        const bufferSpy = jest.spyOn(Buffer, 'from');
        // Just over maxBase64Len (~10.67MB) while still under 12MB raw body cap
        const hugeBase64 = `data:image/png;base64,${'A'.repeat(11 * 1024 * 1024)}`;
        const req = new NextRequest('http://localhost/api/plan-advanced/goal-1/ai-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Import calendar', imageDataUrl: hugeBase64 }),
        });

        try {
            const res = await POST(req, { params: Promise.resolve({ goalId: 'goal-1' }) });
            expect(res.status).toBe(413);
            expect(reserveUsageSlot).not.toHaveBeenCalled();
            expect(prisma.goal.findFirst).not.toHaveBeenCalled();
            expect(bufferSpy).not.toHaveBeenCalledWith(expect.any(String), 'base64');
        } finally {
            bufferSpy.mockRestore();
        }
    });
});
