/** @jest-environment node */
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { GET, PATCH } from '@/app/api/mobile/v1/user/profile/route';
import { GET as getZones, POST as editZones } from '@/app/api/settings/training-vdot/route';
import { recalculateWorkoutPaces } from '@/lib/plans/recalculate-paces';

jest.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'runner' } }) }));
jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: async () => ({ id: 'runner' }) }));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));
jest.mock('@/lib/strava/upload', () => ({ hasStravaWriteScope: () => false }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: async () => ({ allowed: true }), getClientIdentifier: () => 'test',
    RATE_LIMITS: {}, rateLimitHeaders: () => ({}),
}));
jest.mock('@/lib/plans/recalculate-paces', () => ({ recalculateWorkoutPaces: jest.fn() }));
jest.mock('@/lib/db', () => ({
    prisma: {
        user: { findUnique: jest.fn(), update: jest.fn() },
        account: { findFirst: async () => null },
        goal: { findFirst: async () => ({ id: 'goal', currentVdot: 36 }) },
        activity: { findMany: async () => [] },
        $transaction: jest.fn(fn => fn(prisma)),
        $executeRaw: jest.fn(),
    },
}));

function request(body?: object) {
    return new NextRequest('http://localhost/api', body ? { method: 'POST', body: JSON.stringify(body) } : {});
}

beforeEach(() => {
    jest.clearAllMocks();
    const profile = { id: 'runner', createdAt: new Date(), manualVdot: null, autoEstimateVdot: true, vdotCorrectionFactor: 1.15 };
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(profile);
    (prisma.user.update as jest.Mock).mockImplementation(({ data }) => Object.assign(profile, data));
});

it('round trips the mobile override through Web settings and an explicit clear back to mobile', async () => {
    const edit = { manualVdot: 49.5, autoEstimateVdot: false };
    const saved = await PATCH(request(edit));
    expect((await saved.json()).user).toMatchObject(edit);
    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'runner' }, select: expect.objectContaining({ manualVdot: true, autoEstimateVdot: true }),
    }));
    expect(invalidateUserDashboardCache).toHaveBeenCalledWith('runner');
    expect(await (await getZones(request())).json()).toMatchObject({ ...edit, vdot: 49.5, vdotSource: 'MANUAL' });
    const auto = { manualVdot: null, autoEstimateVdot: true };
    expect(await (await editZones(request(auto))).json()).toMatchObject({ ...auto, vdot: 36, updatedCount: 0 });
    expect((await (await GET(request())).json()).user).toMatchObject(auto);
    expect(recalculateWorkoutPaces).not.toHaveBeenCalled();
});

it('can apply new zones to the active goal in the same transaction', async () => {
    (recalculateWorkoutPaces as jest.Mock).mockResolvedValue({ updatedCount: 4 });
    const response = await editZones(request({ manualVdot: 50, autoEstimateVdot: false, recalculatePaces: true }));
    expect(await response.json()).toMatchObject({ vdot: 50, currentVdot: 50, updatedCount: 4 });
    expect(recalculateWorkoutPaces).toHaveBeenCalledWith('goal', 50, undefined, prisma);
});

it.each([{ manualVdot: 18 }, { manualVdot: '55' }, { autoEstimateVdot: 1 }, { vdotCorrectionFactor: 2 }])(
    'rejects invalid patches %j on both endpoints', async patch => {
        expect((await PATCH(request(patch))).status).toBe(400);
        expect((await editZones(request(patch))).status).toBe(400);
        expect(prisma.user.update).not.toHaveBeenCalled();
    },
);

it.each([{ autoEstimateVdot: false }, { autoEstimateVdot: false, manualVdot: null }])(
    'rejects manual mode without a manual VDOT %j on mobile profile PATCH', async patch => {
        expect((await PATCH(request(patch))).status).toBe(400);
        expect(prisma.user.update).not.toHaveBeenCalled();
        expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
    },
);
