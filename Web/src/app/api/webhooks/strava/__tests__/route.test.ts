/** @jest-environment node */
import { GET, POST } from '../route';
import { logger } from '@/lib/logging/logger';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { enqueueStravaWebhook, scheduleStravaWebhookDrain } from '@/lib/strava/webhookQueue';
import { decryptToken } from '@/lib/crypto';

const mockTx = {
  account: { deleteMany: jest.fn() },
  stravaWebhookJob: { deleteMany: jest.fn() },
  user: { update: jest.fn(), delete: jest.fn() },
  activity: { updateMany: jest.fn(), deleteMany: jest.fn() },
};

// Mock dependencies
jest.mock('@/lib/db', () => ({
  prisma: {
    $transaction: jest.fn((work: unknown) => {
      if (typeof work === 'function') return (work as (tx: typeof mockTx) => unknown)(mockTx);
      return Promise.all(work as Promise<unknown>[]);
    }),
    account: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    user: {
      delete: jest.fn(),
      update: jest.fn(),
    },
    activity: {
      findFirst: jest.fn(),
      deleteMany: jest.fn(),
    },
    dailyFitness: {
      deleteMany: jest.fn(),
    },
    apiRouteMetric: { deleteMany: jest.fn() },
    errorLog: { deleteMany: jest.fn() },
    sessionReplay: { deleteMany: jest.fn() },
  },
}));

jest.mock('@/lib/strava/webhookQueue', () => ({
  enqueueStravaWebhook: jest.fn(),
  scheduleStravaWebhookDrain: jest.fn(),
}));

jest.mock('@/lib/crypto', () => ({
  decryptToken: jest.fn((v: string) => `dec:${v}`),
  encryptToken: jest.fn((v: string) => `enc:${v}`),
}));

jest.mock('@/lib/redis', () => ({
  invalidateUserDashboardCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/metrics/fitnessCache', () => ({
  updateFitnessCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/rateLimit', () => ({
  checkRateLimitAsync: jest.fn().mockResolvedValue({ allowed: true }),
  getClientIdentifier: jest.fn().mockReturnValue('test-client'),
  RATE_LIMITS: { webhooks: {} },
  rateLimitHeaders: jest.fn().mockReturnValue({}),
}));

jest.mock('@/lib/utils/backgroundTask', () => ({
  runBackgroundTask: jest.fn((task) => task()), // Execute immediately
}));

jest.mock('@/lib/logging/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// Mock crypto for signature verification
jest.mock('crypto', () => {
  const actual = jest.requireActual('crypto');
  return {
    ...actual,
    createHmac: jest.fn().mockReturnValue({
      update: jest.fn().mockReturnValue({
        digest: jest.fn().mockReturnValue('mock-signature'),
      }),
    }),
  };
});

describe('Strava Webhook Route', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    process.env.STRAVA_VERIFY_TOKEN = 'test-token';
    process.env.STRAVA_CLIENT_ID = '193995';
    process.env.STRAVA_CLIENT_SECRET = 'test-secret';
    delete process.env.STRAVA_WEBHOOK_SECRET;
    delete process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID;
    global.fetch = jest.fn();
  });

  afterAll(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  describe('GET', () => {
    it('should log critical error if verification token is not set', async () => {
      delete process.env.STRAVA_VERIFY_TOKEN;
      const req = new NextRequest('http://localhost/api/webhooks/strava');

      const res = await GET(req);

      expect(logger.error).toHaveBeenCalledWith('CRITICAL: STRAVA_VERIFY_TOKEN not set!');
      expect(res.status).toBe(500);
    });

    it('should log verification details and success', async () => {
      const req = new NextRequest('http://localhost/api/webhooks/strava?hub.mode=subscribe&hub.verify_token=test-token&hub.challenge=123');

      const res = await GET(req);

      expect(logger.info).toHaveBeenCalledWith('[Strava Webhook] Token verification:', expect.any(Object));
      expect(logger.info).toHaveBeenCalledWith('[Strava Webhook] Verification successful');
      expect(res.status).toBe(200);
    });

    it('should log warning on verification failure', async () => {
      const req = new NextRequest('http://localhost/api/webhooks/strava?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=123');

      const res = await GET(req);

      expect(logger.warn).toHaveBeenCalledWith('[Strava Webhook] Verification failed.', expect.any(Object));
      expect(res.status).toBe(403);
    });
  });

  describe('POST', () => {
    function requestActivityUpdate(extraUrl = '', headers: Record<string, string> = { 'x-hub-signature': 'mock-signature' }, extraBody: Record<string, unknown> = {}) {
      return new NextRequest(`http://localhost/api/webhooks/strava${extraUrl}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          object_type: 'activity', aspect_type: 'update', object_id: 100,
          owner_id: 200, event_time: 300, updates: { title: 'Renamed' },
          ...extraBody,
        }),
      });
    }

    it('persists an authenticated event before starting its drain', async () => {
      jest.mocked(prisma.account.findFirst).mockResolvedValue({ userId: 'user-1' } as never);
      jest.mocked(enqueueStravaWebhook).mockResolvedValue(true);
      expect((await POST(requestActivityUpdate())).status).toBe(200);
      expect(enqueueStravaWebhook).toHaveBeenCalledWith('user-1', '200', 100, 300, 'update', { title: 'Renamed' });
      expect(scheduleStravaWebhookDrain).toHaveBeenCalledWith('user-1', false);
    });

    it('accepts unsigned Strava webhook POSTs when subscription_id matches STRAVA_WEBHOOK_SUBSCRIPTION_ID', async () => {
      process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID = '98765';
      jest.mocked(prisma.account.findFirst).mockResolvedValue({ userId: 'user-1' } as never);
      jest.mocked(enqueueStravaWebhook).mockResolvedValue(true);

      const res = await POST(requestActivityUpdate('', {}, { subscription_id: 98765 }));
      expect(res.status).toBe(200);
      expect(enqueueStravaWebhook).toHaveBeenCalled();
    });

    it('accepts unsigned Strava webhook POSTs when ?token= matches STRAVA_WEBHOOK_SECRET', async () => {
      process.env.STRAVA_WEBHOOK_SECRET = 'super-secret-token';
      jest.mocked(prisma.account.findFirst).mockResolvedValue({ userId: 'user-1' } as never);
      jest.mocked(enqueueStravaWebhook).mockResolvedValue(true);

      const res = await POST(requestActivityUpdate('?token=super-secret-token', {}));
      expect(res.status).toBe(200);
    });

    it('rejects unsigned POST when neither signature, secret token, nor subscription_id is configured', async () => {
      const req = new NextRequest('http://localhost/api/webhooks/strava', {
        method: 'POST',
        body: JSON.stringify({ object_type: 'activity', owner_id: 200 }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
    });

    it('returns a retryable error when the event could not be persisted', async () => {
      jest.mocked(prisma.account.findFirst).mockResolvedValue({ userId: 'user-1' } as never);
      jest.mocked(enqueueStravaWebhook).mockRejectedValueOnce(new Error('Database unavailable'));
      expect((await POST(requestActivityUpdate())).status).toBe(500);
      expect(scheduleStravaWebhookDrain).not.toHaveBeenCalled();
    });

    it('ignores forged deauthorization webhook if Strava confirms token is still active', async () => {
      process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID = '98765';
      jest.mocked(prisma.account.findFirst).mockResolvedValue({
        userId: 'user-1',
        access_token: 'enc-token',
        user: { id: 'user-1', passwordHash: 'hashed', stravaAccessToken: 'enc-token' },
      } as never);
      jest.mocked(global.fetch as jest.Mock).mockResolvedValueOnce({ status: 200, ok: true });

      const req = new NextRequest('http://localhost/api/webhooks/strava', {
        method: 'POST',
        body: JSON.stringify({
          object_type: 'athlete',
          owner_id: 200,
          subscription_id: 98765,
          updates: { authorized: 'false' },
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(decryptToken).toHaveBeenCalledWith('enc-token');
      expect(mockTx.account.deleteMany).not.toHaveBeenCalled();
      expect(mockTx.activity.deleteMany).not.toHaveBeenCalled();
    });

    it('purges Strava-sourced activities and webhook jobs for email users on confirmed deauthorization', async () => {
      process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID = '98765';
      jest.mocked(prisma.account.findFirst).mockResolvedValue({
        userId: 'user-1',
        access_token: 'enc-token',
        user: { id: 'user-1', passwordHash: 'hashed', stravaAccessToken: 'enc-token' },
      } as never);
      jest.mocked(global.fetch as jest.Mock).mockResolvedValueOnce({ status: 401, ok: false });

      const req = new NextRequest('http://localhost/api/webhooks/strava', {
        method: 'POST',
        body: JSON.stringify({
          object_type: 'athlete',
          owner_id: 200,
          subscription_id: 98765,
          updates: { authorized: 'false' },
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockTx.account.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1', provider: 'strava' } });
      expect(mockTx.stravaWebhookJob.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
      expect(mockTx.activity.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', source: 'STRAVA', stravaId: { gt: BigInt(0) } },
      });
    });

    it('does not purge data when 6-hour access token is expired but refresh_token still succeeds', async () => {
      process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID = '98765';
      jest.mocked(prisma.account.findFirst).mockResolvedValue({
        userId: 'user-1',
        access_token: 'expired-access',
        refresh_token: 'valid-refresh',
        user: { id: 'user-1', passwordHash: 'hashed', stravaAccessToken: 'expired-access', stravaRefreshToken: 'valid-refresh' },
      } as never);
      jest.mocked(global.fetch as jest.Mock)
        .mockResolvedValueOnce({ status: 401, ok: false })
        .mockResolvedValueOnce({ status: 200, ok: true });

      const req = new NextRequest('http://localhost/api/webhooks/strava', {
        method: 'POST',
        body: JSON.stringify({
          object_type: 'athlete',
          owner_id: 200,
          subscription_id: 98765,
          updates: { authorized: 'false' },
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockTx.account.deleteMany).not.toHaveBeenCalled();
      expect(mockTx.activity.deleteMany).not.toHaveBeenCalled();
    });

    it('persists rotated Strava tokens when the refresh grant used for verification succeeds', async () => {
      process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID = '98765';
      jest.mocked(prisma.account.findFirst).mockResolvedValue({
        userId: 'user-1',
        access_token: 'expired-access',
        refresh_token: 'valid-refresh',
        user: { id: 'user-1', passwordHash: 'hashed', stravaAccessToken: 'expired-access', stravaRefreshToken: 'valid-refresh' },
      } as never);
      jest.mocked(global.fetch as jest.Mock)
        .mockResolvedValueOnce({ status: 401, ok: false })
        .mockResolvedValueOnce({
          status: 200,
          ok: true,
          json: async () => ({ access_token: 'new-a', refresh_token: 'new-r', expires_at: 2000000000 }),
        });

      const req = new NextRequest('http://localhost/api/webhooks/strava', {
        method: 'POST',
        body: JSON.stringify({
          object_type: 'athlete', owner_id: 200, subscription_id: 98765, updates: { authorized: 'false' },
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(prisma.account.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ access_token: 'enc:new-a', refresh_token: 'enc:new-r' }),
      }));
      expect(mockTx.account.deleteMany).not.toHaveBeenCalled();
    });
  });
});
