/**
 * @jest-environment node
 *
 * SICK / INJURED tags are health data. Once HEALTH_DATA consent is withdrawn
 * they must not be re-created, while TRAVEL / REST tags remain available
 * (p3: HEALTH_DATA_WITHDRAWN_INCOMPLETE_CASCADE).
 */

import { NextRequest } from 'next/server';
import { POST } from '../route';

jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn().mockResolvedValue({ allowed: true }),
    getClientIdentifier: jest.fn(() => 'client-1'),
    RATE_LIMITS: {
        settings: { limit: 10, windowSeconds: 60, prefix: 'settings' },
        general: { limit: 60, windowSeconds: 60, prefix: 'general' },
    },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/db', () => ({
    prisma: {
        user: { findUnique: jest.fn() },
        userConsent: { findFirst: jest.fn() },
        calendarStatusTag: { create: jest.fn() },
        $transaction: jest.fn(),
    },
}));
jest.mock('@/lib/readiness/write', () => ({ lockHealthDataUser: jest.fn() }));
jest.mock('@/lib/errors/handler', () => ({
    handleError: jest.fn(() => new Response(JSON.stringify({ error: 'Internal server error' }), { status: 500 })),
}));

import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';

function request(status: string) {
    return new NextRequest('http://localhost/api/calendar/status-tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, startDate: '2026-12-14', endDate: '2026-12-16' }),
    });
}

describe('POST /api/calendar/status-tags after HEALTH_DATA consent was withdrawn', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1', authMethod: 'session' });
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({ healthTrackingEnabled: false });
        (prisma.userConsent.findFirst as jest.Mock).mockResolvedValue({ action: 'WITHDRAWN' });
        (prisma.calendarStatusTag.create as jest.Mock).mockImplementation(async ({ data }) => data);
        (prisma.$transaction as jest.Mock).mockImplementation(work => work(prisma));
        (lockHealthDataUser as jest.Mock).mockResolvedValue(undefined);
    });

    it.each(['SICK', 'INJURED'])('refuses a %s tag before creating anything', async status => {
        const response = await POST(request(status));

        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: HEALTH_DATA_WITHDRAWN_MESSAGE });
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.calendarStatusTag.create).not.toHaveBeenCalled();
    });

    it('re-checks under the health-data lock in case consent was withdrawn in between', async () => {
        (prisma.userConsent.findFirst as jest.Mock)
            .mockResolvedValueOnce({ action: 'GRANTED' })
            .mockResolvedValueOnce({ action: 'WITHDRAWN' });

        const response = await POST(request('INJURED'));

        expect(lockHealthDataUser).toHaveBeenCalledWith(prisma, 'user-1');
        expect(response.status).toBe(403);
        expect(prisma.calendarStatusTag.create).not.toHaveBeenCalled();
    });

    it.each(['TRAVEL', 'REST'])('still allows a %s tag, which is not health data', async status => {
        const response = await POST(request(status));

        expect(response.status).toBe(201);
        expect(prisma.calendarStatusTag.create).toHaveBeenCalledTimes(1);
        expect(lockHealthDataUser).not.toHaveBeenCalled();
    });
});
