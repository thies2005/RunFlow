/** @jest-environment node */
import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { GET, POST, PUT, PATCH } from '../route';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/db', () => ({ prisma: { user: { update: jest.fn(), findUnique: jest.fn() } } }));

const update = prisma.user.update as jest.Mock;
let stored: Record<string, unknown>;
const request = (body: unknown) => new NextRequest('http://localhost/api/settings/profile', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

beforeEach(() => {
    jest.clearAllMocks();
    (auth as jest.Mock).mockResolvedValue({ user: { id: 'synthetic-athlete' } });
    stored = { weight: 70, height: 175, useImperial: false };
    update.mockImplementation(async ({ data }) => {
        for (const [key, value] of Object.entries(data)) if (value !== undefined) stored[key] = value;
        return stored;
    });
    (prisma.user.findUnique as jest.Mock).mockImplementation(async () => ({ ...stored }));
});

describe('profile canonical units contract', () => {
    it.each([POST, PUT, PATCH])('stores fractional kg/cm without scaling for imperial preferences', async handler => {
        const weight = 155.75 * 0.45359237;
        const height = 69.25 * 2.54;
        expect((await handler(request({ weight, height, useImperial: true }))).status).toBe(200);
        const response = await GET();
        expect((await response.json()).user).toMatchObject({ weight, height, useImperial: true });
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'synthetic-athlete' } }));
    });

    it.each([
        { weight: 29.99 }, { weight: 200.01 }, { height: 99.99 }, { height: 250.01 },
        { weight: null }, { height: '' }, { weight: '70.5' }, { height: -1 }, { weight: 0 },
        { weight: Number.POSITIVE_INFINITY },
    ])('rejects invalid supplied values before any write: %j', async body => {
        expect((await POST(request(body))).status).toBe(400);
        expect(update).not.toHaveBeenCalled();
    });

    it.each([{ weight: 30, height: 100 }, { weight: 200, height: 250 }])('accepts inclusive canonical limits: %j', async body => {
        expect((await POST(request(body))).status).toBe(200);
        expect(stored).toMatchObject(body);
    });

    it('preserves historic values during unrelated partial saves and preference toggles', async () => {
        stored = { weight: 20, height: 70, useImperial: true };
        expect((await PATCH(request({ useImperial: false, thresholdHeartRate: 165 }))).status).toBe(200);
        expect(stored).toMatchObject({ weight: 20, height: 70, useImperial: false, thresholdHeartRate: 165 });
    });

    it('requires authentication', async () => {
        (auth as jest.Mock).mockResolvedValue(null);
        expect((await POST(request({ weight: 70 }))).status).toBe(401);
        expect(update).not.toHaveBeenCalled();
    });
});
