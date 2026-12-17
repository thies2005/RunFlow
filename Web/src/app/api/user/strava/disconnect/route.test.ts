/** @jest-environment node */
import { prisma } from '@/lib/db';
import { POST } from './route';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(async () => ({ id: 'runner', authMethod: 'jwt' })),
}));
jest.mock('@/lib/crypto', () => ({ decryptToken: jest.fn(() => 'access') }));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));
jest.mock('@/lib/metrics/fitnessCache', () => ({ updateFitnessCache: jest.fn() }));
jest.mock('@/lib/db', () => ({
    prisma: {
        $executeRaw: jest.fn(),
        $queryRaw: jest.fn(),
        $transaction: jest.fn(work => work(prisma)),
        account: { findFirst: jest.fn(), deleteMany: jest.fn() },
        stravaWebhookJob: { deleteMany: jest.fn() },
        user: { update: jest.fn() },
        activity: { updateMany: jest.fn(), deleteMany: jest.fn(async () => ({ count: 1 })), findFirst: jest.fn() },
        dailyFitness: { deleteMany: jest.fn() },
    },
}));

const originalFetch = global.fetch;

beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn().mockResolvedValue(new Response());
    jest.mocked(prisma.account.findFirst).mockResolvedValue({ access_token: 'encrypted' } as never);
    jest.mocked(prisma.$queryRaw).mockResolvedValue([{ email: 'runner@example.org', passwordHash: 'hash' }]);
});

afterAll(() => { global.fetch = originalFetch; });

function disconnect() {
    return POST(new Request('http://localhost/api/user/strava/disconnect', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-jwt' },
        body: JSON.stringify({ deleteActivities: true }),
    }));
}

it.each([
    { email: 'runner@example.org', passwordHash: null },
    { email: null, passwordHash: 'hash' },
    { email: '  ', passwordHash: 'hash' },
])('refuses to remove the only login before deauthorization for %p', async login => {
    jest.mocked(prisma.$queryRaw).mockResolvedValue([login]);
    const response = await disconnect();
    expect(response.status).toBe(409);
    expect(prisma.account.findFirst).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(prisma.account.deleteMany).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.activity.deleteMany).not.toHaveBeenCalled();
});

it('deletes only Strava imports, preserving exported originals and negative placeholders', async () => {
    const response = await disconnect();
    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith('https://www.strava.com/oauth/deauthorize', expect.objectContaining({
        method: 'POST', body: 'access_token=access',
    }));
    expect(prisma.account.deleteMany).toHaveBeenCalledWith({ where: { userId: 'runner', provider: 'strava' } });
    expect(prisma.activity.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: { stravaId: null, stravaUpload: null },
    }));
    expect(prisma.activity.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'runner', source: 'STRAVA', stravaId: { gt: 0n } },
    });
});
