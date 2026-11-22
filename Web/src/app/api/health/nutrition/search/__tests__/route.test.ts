/**
 * @jest-environment node
 */

import { GET } from '../route';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { checkRateLimitAsync } from '@/lib/rateLimit';

jest.mock('@/auth', () => ({
    auth: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        foodItem: {
            findMany: jest.fn(),
        },
    },
}));

jest.mock('@/lib/data/blsSearch', () => ({
    searchBLS: jest.fn(() => []),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(() => '127.0.0.1'),
    rateLimitHeaders: jest.fn(() => ({})),
}));

describe('GET /api/health/nutrition/search (RF-15)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (auth as jest.Mock).mockResolvedValue({ user: { id: 'user-1' } });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (prisma.foodItem.findMany as jest.Mock).mockResolvedValue([]);
    });

    it('restricts FoodItem search to global items (userId: null) or the current user', async () => {
        const req = new Request('http://localhost/api/health/nutrition/search?q=apple');
        const res = await GET(req);

        expect(res.status).toBe(200);
        expect(prisma.foodItem.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    AND: [
                        { name: { contains: 'apple', mode: 'insensitive' } },
                        { OR: [{ userId: null }, { userId: 'user-1' }] },
                    ],
                },
            })
        );
    });
});
