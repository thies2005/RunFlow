/** @jest-environment node */

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { DELETE, POST } from '../route';

jest.mock('@/lib/db', () => ({
    prisma: {
        $transaction: jest.fn(), $executeRaw: jest.fn(),
        user: { findUnique: jest.fn() },
        activity: {
            findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(),
            create: jest.fn(), update: jest.fn(), delete: jest.fn(),
        },
        mobileActivityReceipt: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), findFirst: jest.fn() },
    },
}));
jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: async () => ({ id: 'runner' }) }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: async () => ({ allowed: true }), getClientIdentifier: () => 'client', RATE_LIMITS: {},
}));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));
jest.mock('@/lib/metrics/fitnessCache', () => ({ updateFitnessCache: jest.fn() }));

const key = '906ec8d6-14dd-46fe-b12b-fa9b6cd86452';
const phone = {
    source: 'RUNFLOW', name: 'Phone run', type: 'RUN', startDate: '2026-02-10T00:01:00Z',
    distance: 5020, movingTime: 1520, elapsedTime: 1550, notes: 'Easy',
    streams: { time: [0, 1], heartrate: [120, 123] },
};
const imported = {
    id: 'existing', userId: 'runner', source: 'STRAVA', stravaId: 123n, externalId: '123',
    startDate: new Date('2026-02-09T23:59:00Z'), movingTime: 1500, distance: 5000,
};

function request(source = 'RUNFLOW', keyed = true) {
    return new NextRequest('http://localhost/api/mobile/v1/activities', {
        method: 'POST', headers: keyed ? { 'Idempotency-Key': key } : {},
        body: JSON.stringify({ ...phone, source }),
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(fn => fn(prisma));
    (prisma.mobileActivityReceipt.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.activity.findMany as jest.Mock).mockResolvedValue([imported]);
    (prisma.activity.findFirst as jest.Mock).mockResolvedValue(imported);
    (prisma.activity.update as jest.Mock).mockImplementation(({ data }) => ({ ...imported, ...data }));
    (prisma.activity.create as jest.Mock).mockImplementation(({ data }) => ({ id: 'new', ...data }));
});

it('preserves the phone original in place, retains its remote link and does not claim creation', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
        duplicate: true, activity: {
            id: 'existing', source: 'RUNFLOW', stravaId: '123', externalId: null,
            name: phone.name, description: phone.notes, distance: phone.distance, movingTime: phone.movingTime,
            streams: phone.streams,
        },
    });
    expect(prisma.activity.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId: 'runner', id: 'existing', source: 'STRAVA', stravaId: 123n },
    }));
    expect(prisma.activity.create).not.toHaveBeenCalled();
    expect(prisma.mobileActivityReceipt.create).toHaveBeenCalledWith({
        data: { userId: 'runner', key, payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/), activityId: 'existing', createdHere: false },
    });
    expect(updateFitnessCache).toHaveBeenCalledWith('runner', [{ startDate: imported.startDate }]);
    expect(invalidateUserDashboardCache).toHaveBeenCalledWith('runner');

    // A remote deletion detaches a RUNFLOW row. A retry or cancellation must
    // still refer to the original receipt and must never delete that row.
    const detached = { ...imported, source: 'RUNFLOW', stravaId: null, externalId: null };
    (prisma.mobileActivityReceipt.findUnique as jest.Mock).mockResolvedValue({ activity: detached, createdHere: false });
    expect((await POST(request())).status).toBe(200);
    expect(prisma.activity.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.activity.update).toHaveBeenCalledTimes(1);
    expect((await DELETE(request())).status).toBe(204);
    expect(prisma.mobileActivityReceipt.update).toHaveBeenCalledWith({
        where: { userId_key: { userId: 'runner', key } }, data: { activityId: null },
    });
    expect(prisma.activity.delete).not.toHaveBeenCalled();
    (prisma.mobileActivityReceipt.findUnique as jest.Mock).mockResolvedValue({ activity: null });
    expect((await POST(request())).status).toBe(410);
    expect(prisma.activity.findMany).toHaveBeenCalledTimes(1);
});

it.each([
    ['HEALTH_CONNECT', true, 'STRAVA'], ['INTERVALS_ICU', true, 'STRAVA'],
    ['RUNFLOW', false, 'STRAVA'], ['RUNFLOW', true, 'FIT_UPLOAD'],
] as const)('leaves other matches untouched for %s keyed=%s matching %s', async (source, keyed, owner) => {
    (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({ ...imported, source: owner });
    expect((await POST(request(source, keyed))).status).toBe(200);
    expect(prisma.activity.update).not.toHaveBeenCalled();
    expect(prisma.activity.create).not.toHaveBeenCalled();
});

it('creates a separate recording for ambiguous matches and excludes earlier keyed recordings', async () => {
    (prisma.activity.findMany as jest.Mock).mockResolvedValue([imported, { ...imported, id: 'another', stravaId: 456n }]);
    expect((await POST(request())).status).toBe(201);
    expect(prisma.activity.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
            NOT: { mobileReceipts: { some: { createdHere: true } } },
            OR: [{ source: { not: 'RUNFLOW' } }, { mobileReceipts: { none: {} } }],
        }),
    }));
    expect(prisma.activity.update).not.toHaveBeenCalled();
    expect(prisma.mobileActivityReceipt.create).toHaveBeenCalledWith({
        data: { userId: 'runner', key, payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/), activityId: 'new', createdHere: true },
    });
});

it('replays identical recordings and rejects changed content under a bound key', async () => {
    await POST(request());
    const { payloadHash } = (prisma.mobileActivityReceipt.create as jest.Mock).mock.calls[0][0].data;
    (prisma.mobileActivityReceipt.findUnique as jest.Mock).mockResolvedValue({ activity: imported, payloadHash });
    expect((await POST(request())).status).toBe(200);
    expect((await POST(request('HEALTH_CONNECT'))).status).toBe(422);
    expect(prisma.mobileActivityReceipt.create).toHaveBeenCalledTimes(1);
});
