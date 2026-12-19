/** @jest-environment node */
import type { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { POST as daily, GET as health } from '../daily/route';
import { POST as checkIn } from '../readiness/daily/route';
import { GET as scan } from '../nutrition/scan/route';
import { POST as addFood } from '../nutrition/log/route';
import { PUT as editFood } from '../nutrition/log/[id]/route';
import { POST as copy } from '../nutrition/log/copy/route';
import { searchOpenFoodFacts } from '@/lib/data/externalFoodSearch';
import { PUT as reminders } from '../../reminders/settings/route';
import { GET as cron } from '../../cron/reminders/route';
import { sendPushToUser } from '@/lib/push';

jest.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'runner' } }) }));
jest.mock('@/lib/health/consent-gate', () => ({ healthDataConsentWithdrawn: async () => false, HealthDataWithdrawnError: class extends Error {} }));
jest.mock('@/lib/errors/handler', () => ({ handleError: (e: unknown) => { throw e; } }));
jest.mock('@/lib/cronAuth', () => ({ verifyCronSecret: () => true }));
jest.mock('@/lib/push', () => ({ sendPushToUser: jest.fn(async () => ({ sent: 1 })) }));
jest.mock('@/lib/redis', () => ({ getRedisClient: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: async () => ({ allowed: true }), getClientIdentifier: () => 'local', RATE_LIMITS: {},
}));
jest.mock('@/lib/db', () => ({ prisma: {
    $transaction: jest.fn(), $executeRaw: jest.fn(),
    dailyHealthLog: { findUnique: jest.fn(), upsert: jest.fn(), findFirst: jest.fn() },
    userNutritionTarget: { findUnique: jest.fn() }, activity: { findMany: jest.fn(async () => []) },
    dailyReadinessRecord: { findUnique: jest.fn(), upsert: jest.fn() },
    supplement: { findUnique: jest.fn() }, supplementStack: { findUnique: jest.fn() },
    supplementLog: { findMany: jest.fn(async () => []), create: jest.fn() },
    nutritionLog: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn(), findMany: jest.fn(async () => []), createMany: jest.fn() },
    foodItem: { findUnique: jest.fn(), create: jest.fn() },
    offFoodCache: { findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn(), count: jest.fn() },
    reminderSettings: { upsert: jest.fn(), findMany: jest.fn(), update: jest.fn() },
} }));
const date = '2026-12-18';
function request(body: object = {}) {
    return new Request('http://localhost/?date=' + date, { method: 'POST', body: JSON.stringify({ date, ...body }) }) as NextRequest;
}
beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(fn => fn(prisma));
    (prisma.dailyHealthLog.upsert as jest.Mock).mockImplementation(({ update }) => update);
    (prisma.dailyReadinessRecord.upsert as jest.Mock).mockImplementation(({ create }) =>
        ({ id: 'record', createdAt: new Date(), ...create }));
});
it('preserves a manual 72.5 kg against a wearable update while accepting new steps', async () => {
    (prisma.dailyHealthLog.findUnique as jest.Mock).mockResolvedValueOnce({ weight: 72.5 });
    const res = await daily(request({ action: 'updateHealth', source: 'health_connect', weight: 77, steps: 3100 }));
    expect(await res.json()).toEqual({ steps: 3100 });
    expect(await (await daily(request({ action: 'updateHealth', weight: 72.5 }))).json()).toEqual({ weight: 72.5 });
});
it('reports the date of the last measurement and excludes future weights', async () => {
    (prisma.dailyHealthLog.findFirst as jest.Mock).mockResolvedValueOnce({ date: new Date('2026-12-16'), weight: 72.5 });
    expect((await (await health(request())).json()).dailyHealth).toMatchObject({
        weight: 72.5, isWeightCarriedForward: true, weightMeasurementDate: '2026-12-16',
    });
    expect(prisma.dailyHealthLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId: 'runner', weight: { not: null }, date: { lte: new Date(date) } },
    }));
});
it.each([{ amount: -300, total: 0 }, { amount: 250, total: 350 }])('adjusts water $amount ml', async ({ amount, total }) => {
    (prisma.dailyHealthLog.findUnique as jest.Mock).mockResolvedValueOnce({ waterIntake: 100 });
    expect(await (await daily(request({ action: 'updateWater', amount }))).json()).toEqual({ waterIntake: total });
});
it.each([
    { action: 'updateHealth', weight: -7 }, { action: 'updateHealth', steps: -1 },
    { action: 'updateWater', amount: '250' }, { action: 'updateWater', amount: 12.5 },
    { action: 'updateWater', amount: 500, date: '2026-02-29' },
])('rejects invalid daily input %j before writing', async body => {
    expect((await daily(request(body))).status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
});
it('limits stacks to scheduled active supplements and rejects a foreign supplement', async () => {
    (prisma.supplementStack.findUnique as jest.Mock).mockResolvedValueOnce({ userId: 'runner', supplements: [
        { id: 'due', daysOfWeek: [5] }, { id: 'inactive', isActive: false }, { id: 'other', daysOfWeek: [4] },
    ] });
    expect((await daily(request({ action: 'toggleStack', stackId: 'stack', taken: true }))).status).toBe(200);
    expect(prisma.supplementLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.supplementLog.create).toHaveBeenCalledWith({ data: { supplementId: 'due', date: new Date(date), taken: true } });
    (prisma.supplement.findUnique as jest.Mock).mockResolvedValueOnce({ userId: 'other' });
    expect((await daily(request({ action: 'toggleSupplement', supplementId: 'other', taken: true }))).status).toBe(404);
});
it('distinguishes no inputs, HRV alone, and a valid worst rating', async () => {
    expect((await checkIn(request())).status).toBe(400);
    expect(await (await checkIn(request({ hrvMs: 42 }))).json()).toMatchObject({ state: 'unavailable', computedAt: null });
    expect(await (await checkIn(request({ energy: 1 }))).json()).toMatchObject({ state: 'REST', compositeScore: 0 });
});
it('agrees on 100g, kcal and mg for barcode and search, including stale cached units', async () => {
    const product = { product_name: 'Oats', code: '12345678', serving_size: '25g', serving_quantity: 25,
        nutriments: { energy_100g: 1255.2, sodium_100g: 0.24, proteins_100g: 12, fat_100g: 0, fat_value: 6 } };
    (prisma.offFoodCache.findUnique as jest.Mock).mockResolvedValueOnce({
        results: [{ source: 'off', servingSize: '25', sodium: 0.24 }], updatedAt: new Date(),
    });
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ status: 1, product, products: [product] })));
    const scanned = await (await scan(new Request('http://localhost/?barcode=12345678'))).json();
    const [searched] = await searchOpenFoodFacts('oats');
    for (const entry of [scanned, searched]) {
        expect(entry).toMatchObject({ servingSize: '100g', sodium: 240, protein: 12, fats: 0 });
        expect(entry.calories).toBeCloseTo(300);
    }
});
it('scales all nutrients consistently across create and historical edit, preserving zero and unknown', async () => {
    const foodItem = { id: 'food', name: 'Oats', calories: 300, protein: 12, carbs: 55, fats: 0, sodium: 240, fiber: 6, sugar: 0 };
    (prisma.foodItem.create as jest.Mock).mockResolvedValueOnce(foodItem);
    (prisma.nutritionLog.create as jest.Mock).mockImplementationOnce(({ data }) => data);
    const res = await addFood(request({ date: '2026-12-01', mealType: 'LUNCH', quantity: 0.25, foodItem }));
    expect(await res.json()).toMatchObject({ calories: 75, sodium: 60, fiber: 1.5, sugar: 0, iron: null });
    (prisma.nutritionLog.findUnique as jest.Mock).mockResolvedValueOnce({ userId: 'runner', foodItem });
    (prisma.nutritionLog.update as jest.Mock).mockImplementationOnce(({ data }) => data);
    const edit = await editFood(request({ mealType: 'DINNER', quantity: 1.5 }), { params: Promise.resolve({ id: 'meal' }) });
    const updated = await edit.json();
    expect(updated).toMatchObject({ calories: 450, sodium: 360, fiber: 9, sugar: 0, iron: null });
    expect(updated).not.toHaveProperty('date');
});
it('copies the previous calendar date regardless of server timezone', async () => {
    await copy(request({ targetDate: '2024-03-01', mealType: 'LUNCH' }));
    expect(prisma.nutritionLog.findMany).toHaveBeenCalledWith({ where: { userId: 'runner', date: '2024-02-29', mealType: 'LUNCH' } });
});
it.each([{ foodLunchTime: '24:00' }, { supplementMorningTime: '08:65' }, { timezone: 'Bad/Zone' }])('rejects unschedulable reminders %j', async body => {
    expect((await reminders(request(body))).status).toBe(400);
    expect(prisma.reminderSettings.upsert).not.toHaveBeenCalled();
});
it('uses the athlete’s local time and suppresses repeat pushes on the same day', async () => {
    const now = new Date('2026-12-18T16:01:00Z');
    jest.useFakeTimers().setSystemTime(now);
    try {
        const settings = { userId: 'runner', timezone: 'America/Los_Angeles', supplementMorningEnabled: true, supplementMorningTime: '08:00' };
        (prisma.reminderSettings.findMany as jest.Mock).mockResolvedValueOnce([settings]).mockResolvedValueOnce([{ ...settings, lastSupplementMorningSent: now }]);
        await cron(request());
        await cron(request());
        expect(sendPushToUser).toHaveBeenCalledTimes(1);
        expect(sendPushToUser).toHaveBeenCalledWith('runner', expect.objectContaining({ tag: 'supplement-morning' }));
    } finally { jest.useRealTimers(); }
});
