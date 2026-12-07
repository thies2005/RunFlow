/** @jest-environment node */

import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { SignJWT } from 'jose';
import { checkRateLimitAsync } from '@/lib/rateLimit';
import { PATCH as bulk } from '../workouts/bulk/route';
import { POST as undo } from '../undo/route';
import { GET as plannedFitness } from '../planned-fitness/route';

jest.mock('jose', () => {
    // Use real jose through Node 24's native require(esm), bypassing Jest's CJS loader.
    return process.getBuiltinModule('module')!.createRequire(process.cwd() + '/package.json')('jose');
});
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(() => 'client'),
    RATE_LIMITS: { settings: {}, general: {} },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/db', () => ({
    prisma: {
        user: { findUnique: jest.fn() },
        goal: { findFirst: jest.fn() },
        workout: { findMany: jest.fn(), deleteMany: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
        planSnapshot: { findFirst: jest.fn(), count: jest.fn(), create: jest.fn() },
        dailyFitness: { findMany: jest.fn() },
        // The bulk route locks the Goal row (FOR NO KEY UPDATE) before snapshotting.
        $queryRaw: jest.fn(),
        $transaction: jest.fn(),
    },
}));

const secret = 'runflow-test-secret-only-for-plan-route-jwts';
const savedSecret = process.env.JWT_SECRET;
const rateLimit = checkRateLimitAsync as jest.Mock;
const ctx = { params: Promise.resolve({ goalId: 'goal-1' }) };

const endpoints = [
    { name: 'bulk', method: 'PATCH', handler: bulk, body: { operation: 'DELETE', workoutIds: ['w-1'] } },
    { name: 'undo', method: 'POST', handler: undo, body: { snapshotId: 'snap-1' } },
    { name: 'planned-fitness', method: 'GET', handler: plannedFitness, body: undefined },
];

function token(userId: string, expiry: string) {
    return new SignJWT({ userId, type: 'access', tokenVersion: 1 })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer('runflow')
        .setAudience('runflow-mobile')
        .setExpirationTime(expiry)
        .sign(new TextEncoder().encode(secret));
}

function request(endpoint: typeof endpoints[number], bearer?: string, body = endpoint.body) {
    return new Request(`http://localhost/api/plan-advanced/goal-1/${endpoint.name}`, {
        method: endpoint.method,
        headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
        body: JSON.stringify(body),
    });
}

beforeAll(() => { process.env.JWT_SECRET = secret; });
afterAll(() => {
    if (savedSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = savedSecret;
});
beforeEach(() => {
    jest.clearAllMocks();
    (auth as jest.Mock).mockResolvedValue({ user: { id: 'owner' } });
    rateLimit.mockResolvedValue({ allowed: true });
    (prisma.user.findUnique as jest.Mock).mockImplementation(async ({ where }) => ({ id: where.id, tokenVersion: 1 }));
    (prisma.goal.findFirst as jest.Mock).mockImplementation(async ({ where }) =>
        where.userId === 'owner' && where.deletedAt === null ? { id: where.id } : null,
    );
    (prisma.workout.findMany as jest.Mock).mockImplementation(async ({ where }) => where.id ? [{ id: 'w-1' }] : []);
    (prisma.workout.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.planSnapshot.findFirst as jest.Mock).mockResolvedValue({ id: 'snap-1', snapshot: [] });
    (prisma.planSnapshot.count as jest.Mock).mockResolvedValue(1);
    (prisma.dailyFitness.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ requireWorkoutRevisions: false }]);
    (prisma.$transaction as jest.Mock).mockImplementation(callback => callback(prisma));
});

describe.each(endpoints)('$name scoped dual auth', endpoint => {
    it('accepts a Web session and a valid mobile JWT for the plan owner', async () => {
        expect((await endpoint.handler(request(endpoint), ctx)).status).toBe(200);
        (auth as jest.Mock).mockResolvedValue(null);
        expect((await endpoint.handler(request(endpoint, await token('owner', '1h')), ctx)).status).toBe(200);
        expect(prisma.goal.findFirst).toHaveBeenCalledWith({
            where: { id: 'goal-1', userId: 'owner', deletedAt: null },
        });
        expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    });

    it('rejects expired JWTs even when a session cookie could authenticate', async () => {
        const response = await endpoint.handler(request(endpoint, await token('owner', '1 hour ago')), ctx);
        expect(response.status).toBe(401);
        expect(auth).not.toHaveBeenCalled();
        expect(prisma.goal.findFirst).not.toHaveBeenCalled();
    });

    it('rejects a foreign JWT and a deleted goal', async () => {
        expect((await endpoint.handler(request(endpoint, await token('foreign', '1h')), ctx)).status).toBe(404);
        expect(prisma.goal.findFirst).toHaveBeenCalledWith({
            where: { id: 'goal-1', userId: 'foreign', deletedAt: null },
        });
        (prisma.goal.findFirst as jest.Mock).mockResolvedValueOnce(null);
        expect((await endpoint.handler(request(endpoint), ctx)).status).toBe(404);
        expect(prisma.workout.findMany).not.toHaveBeenCalled();
    });

    it('rate-limits authenticated callers before querying a goal', async () => {
        rateLimit.mockResolvedValueOnce({ allowed: false, retryAfter: 30 });
        expect((await endpoint.handler(request(endpoint, await token('owner', '1h')), ctx)).status).toBe(429);
        expect(prisma.goal.findFirst).not.toHaveBeenCalled();
    });
});

it('rejects a bulk workout from a different goal before snapshot or deletion', async () => {
    (prisma.workout.findMany as jest.Mock).mockResolvedValueOnce([]);
    const response = await bulk(request(endpoints[0], await token('owner', '1h'), {
        operation: 'DELETE', workoutIds: ['foreign-workout'],
    }), ctx);
    expect(response.status).toBe(404);
    expect(prisma.workout.findMany).toHaveBeenCalledWith({ where: {
        id: { in: ['foreign-workout'] }, goalId: 'goal-1', goal: { userId: 'owner', deletedAt: null },
    } });
    expect(prisma.workout.deleteMany).not.toHaveBeenCalled();
    expect(prisma.planSnapshot.create).not.toHaveBeenCalled();
});

it('rejects a foreign snapshot before restoring workouts', async () => {
    (prisma.planSnapshot.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const response = await undo(request(endpoints[1], await token('owner', '1h'), { snapshotId: 'foreign-snapshot' }), ctx);
    expect(response.status).toBe(404);
    expect(prisma.planSnapshot.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
            id: 'foreign-snapshot', goalId: 'goal-1',
            goal: { userId: 'owner', deletedAt: null },
        }),
    }));
    expect(prisma.workout.deleteMany).not.toHaveBeenCalled();
});
