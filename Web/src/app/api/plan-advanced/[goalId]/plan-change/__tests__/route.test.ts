import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { applyPlanChange, previewPlanChange, undoPlanChange } from '@/lib/plans/plan-change';
import { checkRateLimitAsync, RATE_LIMITS } from '@/lib/rateLimit';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { POST as apply } from '../apply/route';
import { POST as preview } from '../preview/route';
import { POST as undo } from '../undo/route';

jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: jest.fn() }));
jest.mock('@/lib/plans/plan-change', () => ({
    applyPlanChange: jest.fn(),
    previewPlanChange: jest.fn(),
    undoPlanChange: jest.fn(),
}));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(() => 'client'),
    RATE_LIMITS: { general: { limit: 100 } },
    rateLimitHeaders: jest.fn(() => ({})),
}));
jest.mock('@/lib/redis', () => ({ invalidateUserDashboardCache: jest.fn() }));

const auth = jest.mocked(getAuthenticatedUser);
const rateLimit = jest.mocked(checkRateLimitAsync);
const identity = { userId: 'runner', goalId: 'goal' };
const context = { params: Promise.resolve({ goalId: identity.goalId }) };
const operations = [{ type: 'MOVE', workoutId: 'workout', scheduledDate: '2026-12-10' }];
const proposal = { operations, expectedPlanRevision: 7, proposalHash: 'a'.repeat(64) };

function request(body: unknown, headers?: HeadersInit) {
    return new Request('http://localhost/api/plan-advanced/goal/plan-change', {
        method: 'POST',
        body: JSON.stringify(body),
        headers,
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    auth.mockResolvedValue({ id: identity.userId, authMethod: 'session' });
    rateLimit.mockResolvedValue({ allowed: true, remaining: 99, resetAt: 123, limit: 100 });
});

test.each([['preview', preview], ['apply', apply], ['undo', undo]])(
    '%s requires authentication',
    async (_name, post) => {
        auth.mockResolvedValue(null);
        const req = request({});
        expect((await post(req, context)).status).toBe(401);
        expect(auth).toHaveBeenCalledWith(req);
        expect(rateLimit).not.toHaveBeenCalled();
    },
);

test('rejects rate-limited requests before calling the service', async () => {
    rateLimit.mockResolvedValue({ allowed: false, remaining: 0, resetAt: 123, limit: 100 });
    expect((await preview(request({ operations }), context)).status).toBe(429);
    expect(rateLimit).toHaveBeenCalledWith('client', RATE_LIMITS.general);
    expect(previewPlanChange).not.toHaveBeenCalled();
});

test('preview returns the service result', async () => {
    const result = {
        status: 200 as const, operations: [], changes: [], basePlanRevision: 7,
        proposalHash: proposal.proposalHash, weeklyDeltas: [], safetyAdvisories: [],
    };
    jest.mocked(previewPlanChange).mockResolvedValue(result);
    const response = await preview(request({ operations }), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(previewPlanChange).toHaveBeenCalledWith({ ...identity, operations });
});

test('preview rejects a body without operations', async () => {
    expect((await preview(request({}), context)).status).toBe(422);
    expect(previewPlanChange).not.toHaveBeenCalled();
});

test('apply prefers the header key and invalidates the dashboard cache on success', async () => {
    const result = { status: 200 as const, receiptId: 'receipt', planRevision: 8, appliedCount: 1, changes: [] };
    jest.mocked(applyPlanChange).mockResolvedValue(result);
    const response = await apply(request({ ...proposal, idempotencyKey: 'body-key' }, { 'Idempotency-Key': 'header-key' }), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(applyPlanChange).toHaveBeenCalledWith({ ...identity, ...proposal, idempotencyKey: 'header-key' });
    expect(invalidateUserDashboardCache).toHaveBeenCalledWith(identity.userId);
});

test('apply accepts a body key and returns a conflict without invalidating the cache', async () => {
    const result = {
        status: 409 as const, error: 'REVISION_CONFLICT', expectedPlanRevision: 7, currentPlanRevision: 8,
    };
    jest.mocked(applyPlanChange).mockResolvedValue(result);
    const response = await apply(request({ ...proposal, idempotencyKey: 'body-key' }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(result);
    expect(applyPlanChange).toHaveBeenCalledWith({ ...identity, ...proposal, idempotencyKey: 'body-key' });
    expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
});

test('undo invalidates the dashboard cache on success', async () => {
    const result = { status: 200 as const, receiptId: 'receipt', planRevision: 9, undoneCount: 1 };
    jest.mocked(undoPlanChange).mockResolvedValue(result);
    const response = await undo(request({ receiptId: 'receipt' }), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(undoPlanChange).toHaveBeenCalledWith({ ...identity, receiptId: 'receipt' });
    expect(invalidateUserDashboardCache).toHaveBeenCalledWith(identity.userId);
});

test('undo returns a conflict without invalidating the cache', async () => {
    const result = {
        status: 409 as const, error: 'REVISION_CONFLICT', workoutId: 'workout',
        expectedWorkoutRevision: 2, currentWorkoutRevision: 3,
    };
    jest.mocked(undoPlanChange).mockResolvedValue(result);
    const response = await undo(request({ receiptId: 'receipt' }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(result);
    expect(invalidateUserDashboardCache).not.toHaveBeenCalled();
});
