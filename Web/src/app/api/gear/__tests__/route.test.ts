/** @jest-environment node */
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { GET, POST } from '../route';
import { PATCH, DELETE } from '../[id]/route';
import { POST as install, PATCH as changeComponent } from '../[id]/components/route';

jest.mock('@/lib/db', () => ({
    prisma: {
        gear: {
            findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn(),
            deleteMany: jest.fn(), create: jest.fn(),
        },
        gearComponent: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
        activity: { groupBy: jest.fn(), aggregate: jest.fn() },
        $transaction: jest.fn(),
    },
}));
jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: async () => ({ id: 'owner' }) }));
jest.mock('@/lib/rateLimit', () => ({
    getClientIdentifier: () => 'test', checkRateLimitAsync: async () => ({ allowed: true }), RATE_LIMITS: {},
}));
jest.mock('@/lib/errors/handler', () => ({ handleError: (error: unknown) => { throw error; } }));

const ctx = { params: Promise.resolve({ id: 'shoe' }) };
const request = (body?: object) => new NextRequest('http://localhost/api/gear', body
    ? { method: 'POST', body: JSON.stringify(body) } : {});
const gear = { id: 'shoe', type: 'SHOE', initialDistanceMeters: 100000, maxDistanceMeters: 700000,
    purchasePrice: 140, isRetired: false, isPrimary: true,
    components: [{ installedDistanceMeters: 600000, maxDistanceMeters: 200000 }] };

beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(callback => callback(prisma));
    (prisma.gear.findFirst as jest.Mock).mockResolvedValue(gear);
    (prisma.gear.findMany as jest.Mock).mockResolvedValue([gear]);
});

it.each([[599000, false, 99], [600000, true, 100]])('computes wear at %i logged metres without premature replacement', async (distance, due, wearPct) => {
    (prisma.activity.groupBy as jest.Mock).mockResolvedValue([{ gearId: gear.id, _sum: { distance }, _count: { _all: 5 } }]);
    const result = await (await GET(request())).json();
    expect(prisma.activity.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'owner', gearId: { not: null } } }));
    expect(result.gear[0]).toMatchObject({
        activityCount: 5, totalDistanceMeters: distance + 100000, costPerKm: 0.2, needsReplacement: due, wearPct,
        components: [{ currentDistanceMeters: distance - 500000 }],
    });
});

it('creates primary shoes only after clearing the same type for this owner', async () => {
    expect((await POST(request({ name: ' New ', isPrimary: true }))).status).toBe(201);
    expect(prisma.gear.updateMany).toHaveBeenCalledWith({ where: { userId: 'owner', type: 'SHOE', isPrimary: true }, data: { isPrimary: false } });
    expect(prisma.gear.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ name: 'New', userId: 'owner', maxDistanceMeters: 700000 }),
    }));
});

it('clears primary when retiring and refuses retired primary gear', async () => {
    expect((await PATCH(request({ isRetired: true }), ctx)).status).toBe(200);
    expect(prisma.gear.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'shoe', userId: 'owner' }, data: { isPrimary: false, isRetired: true, retiredAt: expect.any(Date) },
    }));
    expect((await PATCH(request({ isPrimary: true, isRetired: true }), ctx)).status).toBe(400);
    expect(prisma.gear.update).toHaveBeenCalledTimes(1);
});

it('installs at the current odometer, including initial distance', async () => {
    (prisma.activity.aggregate as jest.Mock).mockResolvedValue({ _sum: { distance: 3000 } });
    expect((await install(request({ name: 'Insoles' }), ctx)).status).toBe(201);
    expect(prisma.gearComponent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ installedDistanceMeters: 103000, gearId: 'shoe' }),
    });
});

it('does not delete foreign gear or update a component on a different item', async () => {
    (prisma.gear.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
    expect((await DELETE(request(), ctx)).status).toBe(404);
    expect(prisma.gear.deleteMany).toHaveBeenCalledWith({ where: { id: 'shoe', userId: 'owner' } });
    (prisma.gearComponent.findFirst as jest.Mock).mockResolvedValue(null);
    expect((await changeComponent(request({ componentId: 'elsewhere', isRetired: true }), ctx)).status).toBe(404);
    expect(prisma.gearComponent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'elsewhere', gearId: 'shoe' } }));
    expect(prisma.gearComponent.update).not.toHaveBeenCalled();
});
