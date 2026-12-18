/** @jest-environment node */
import { GET, POST } from '../route';
import { logger } from '@/lib/logging/logger';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { enqueueStravaWebhook, scheduleStravaWebhookDrain } from '@/lib/strava/webhookQueue';
import { decryptToken } from '@/lib/crypto';

const mockTx = {
  $executeRaw: jest.fn(),
  account: { findFirst: jest.fn(), delete: jest.fn(), update: jest.fn() },
  stravaWebhookJob: { deleteMany: jest.fn() },
  user: { update: jest.fn(), delete: jest.fn() },
  activity: { updateMany: jest.fn(), deleteMany: jest.fn() },
  apiRouteMetric: { deleteMany: jest.fn() },
  errorLog: { deleteMany: jest.fn() },
  sessionReplay: { deleteMany: jest.fn() },
};

jest.mock('@/lib/db', () => ({
  prisma: {
    $transaction: jest.fn(work => work(mockTx)),
    account: { findFirst: jest.fn() },
    activity: { findFirst: jest.fn() },
    dailyFitness: { deleteMany: jest.fn() },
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

    it.each([
      'token=post-secret%3Fhub.verify_token%3Dtest-token&hub.mode=subscribe&hub.challenge=a%3Fb',
      'token=post-secret%3Fhub.challenge%3Da%3Fb&hub.mode=subscribe&hub.verify_token=test-token',
      'token=post-secret?hub.verify_token=test-token&hub.mode=subscribe&hub.challenge=a%3Fb',
      'token=post-secret?hub.challenge=a%3Fb&hub.mode=subscribe&hub.verify_token=test-token',
      'token=post-secret&hub.mode=subscribe&hub.verify_token=test-token&hub.challenge=a%3Fb',
    ])('echoes the decoded challenge for a tokenized callback %s', async query => {
      const res = await GET(new NextRequest('https://localhost/api/webhooks/strava?' + query));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ 'hub.challenge': 'a?b' });
    });

    it('still requires the verification token when Strava appends a second question mark', async () => {
      const req = new NextRequest('https://localhost/api/webhooks/strava?token=post-secret?hub.verify_token=wrong&hub.mode=subscribe&hub.challenge=123');
      expect((await GET(req)).status).toBe(403);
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

    it.each(['delete', 'update'])('rejects subscription-only %s notifications before enqueueing', async aspect_type => {
      process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID = '98765';
      jest.mocked(prisma.account.findFirst).mockResolvedValue({ userId: 'user-1' } as never);
      jest.mocked(enqueueStravaWebhook).mockResolvedValue(true);

      const res = await POST(requestActivityUpdate('', {}, { subscription_id: 98765, aspect_type }));
      expect(res.status).toBe(403);
      expect(enqueueStravaWebhook).not.toHaveBeenCalled();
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

    describe('deauthorization', () => {
      const account = {
        access_token: 'expired-access', refresh_token: 'valid-refresh', expires_at: 1234,
        user: { stravaId: '200', stravaAccessToken: 'access-copy', stravaRefreshToken: 'refresh-copy', stravaTokenExpiry: null },
      };
      const rejected = { errors: [{ resource: 'RefreshToken', field: 'refresh_token', code: 'invalid' }] };
      const rotated = { access_token: 'new-a', refresh_token: 'new-r', expires_at: 2000000000 };

      beforeEach(() => {
        process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID = '98765';
        process.env.STRAVA_WEBHOOK_SECRET = 'test-token';
        jest.mocked(decryptToken).mockImplementation(value => 'dec:' + value);
        jest.mocked(prisma.account.findFirst).mockResolvedValue({ id: 'link', userId: 'user-1' } as never);
        mockTx.account.findFirst.mockReset().mockResolvedValue(account);
      });

      function deauthorize() {
        return POST(requestActivityUpdate('?token=test-token', {}, {
          object_type: 'athlete', subscription_id: 98765, updates: { authorized: 'false' },
        }));
      }

      function refresh(status: number, body: unknown) {
        jest.mocked(global.fetch)
          .mockResolvedValueOnce(new Response(null, { status: 401 }))
          .mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
      }

      function expectNoWrites() {
        expect(mockTx.account.delete).not.toHaveBeenCalled();
        expect(mockTx.account.update).not.toHaveBeenCalled();
        expect(mockTx.user.delete).not.toHaveBeenCalled();
        expect(mockTx.user.update).not.toHaveBeenCalled();
        expect(mockTx.activity.deleteMany).not.toHaveBeenCalled();
        expect(mockTx.stravaWebhookJob.deleteMany).not.toHaveBeenCalled();
        expect(mockTx.apiRouteMetric.deleteMany).not.toHaveBeenCalled();
      }

      it('reads credentials under the refresh lock and ignores an active token', async () => {
        jest.mocked(global.fetch).mockResolvedValueOnce(new Response());
        expect((await deauthorize()).status).toBe(200);
        expect(mockTx.$executeRaw).toHaveBeenCalledWith(expect.anything(), JSON.stringify(['strava-refresh', 'user-1']));
        expect(mockTx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mockTx.account.findFirst.mock.invocationCallOrder[0]);
        expect(decryptToken).toHaveBeenCalledWith('expired-access');
        expectNoWrites();
      });

      it.each([
        [400, {}],
        [401, { message: 'Authorization Error' }],
        [401, { error: 'invalid_client' }],
        [400, { errors: [{ resource: 'Application', field: 'client_id', code: 'invalid' }] }],
        [400, { errors: [...rejected.errors, { field: 'client_secret', code: 'invalid' }] }],
        [500, rejected],
        [200, { access_token: 'incomplete' }],
      ] as const)('leaves data intact for ambiguous response %i %p', async (status, body) => {
        refresh(status, body);
        expect((await deauthorize()).status).toBe(503);
        expectNoWrites();
      });

      it.each(['expired-access', 'valid-refresh'])('fails closed on decryption failure for %s', async corrupt => {
        jest.mocked(decryptToken).mockImplementation(value => {
          if (value === corrupt) throw new Error('Bad ciphertext');
          return 'dec:' + value;
        });
        refresh(400, rejected);
        expect((await deauthorize()).status).toBe(503);
        expect(global.fetch).toHaveBeenCalledTimes(corrupt === 'expired-access' ? 0 : 1);
        expectNoWrites();
      });

      it.each(['refresh token', 'STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET'])('cannot verify without %s', async missing => {
        if (missing === 'refresh token') {
          mockTx.account.findFirst.mockResolvedValueOnce({
            ...account, refresh_token: null, user: { ...account.user, stravaRefreshToken: null },
          });
        } else {
          delete process.env[missing];
        }
        refresh(401, rejected);
        expect((await deauthorize()).status).toBe(503);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expectNoWrites();
      });

      it('ignores a link that disappeared while waiting for the lock', async () => {
        mockTx.account.findFirst.mockResolvedValueOnce(null);
        expect((await deauthorize()).status).toBe(200);
        expect(global.fetch).not.toHaveBeenCalled();
        expectNoWrites();
      });

      it.each([[400, rejected], [200, rotated]] as const)('ignores stale verification after relink for %i', async (status, body) => {
        mockTx.account.findFirst.mockResolvedValueOnce(account).mockResolvedValueOnce(null);
        refresh(status, body);
        expect((await deauthorize()).status).toBe(200);
        expect(mockTx.account.findFirst).toHaveBeenLastCalledWith({
          where: {
            ...account, id: 'link', provider: 'strava', providerAccountId: '200', userId: 'user-1',
            user: expect.objectContaining(account.user),
          },
          select: { user: { select: { passwordHash: true } } },
        });
        expectNoWrites();
      });

      it('preserves the user if a password was set during verification', async () => {
        mockTx.account.findFirst.mockResolvedValueOnce(account).mockResolvedValueOnce({ user: { passwordHash: 'hashed' } });
        refresh(400, rejected);
        expect((await deauthorize()).status).toBe(200);
        expect(mockTx.user.delete).not.toHaveBeenCalled();
        expect(mockTx.account.delete).toHaveBeenCalledWith({ where: { id: 'link' } });
        expect(mockTx.stravaWebhookJob.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
        expect(mockTx.activity.deleteMany).toHaveBeenCalledWith({
          where: { userId: 'user-1', source: 'STRAVA', stravaId: { gt: BigInt(0) } },
        });
      });

      it('removes a Strava-only user and telemetry on explicit revocation', async () => {
        mockTx.account.findFirst.mockResolvedValueOnce(account).mockResolvedValueOnce({ user: { passwordHash: null } });
        refresh(401, rejected);
        expect((await deauthorize()).status).toBe(200);
        expect(mockTx.user.delete).toHaveBeenCalledWith({ where: { id: 'user-1' } });
        for (const model of [mockTx.apiRouteMetric, mockTx.sessionReplay, mockTx.errorLog]) {
          expect(model.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
        }
      });

      it('persists both encrypted copies of a rotated pair in one transaction', async () => {
        refresh(200, rotated);
        expect((await deauthorize()).status).toBe(200);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(mockTx.account.update).toHaveBeenCalledWith({
          where: { id: 'link' },
          data: { access_token: 'enc:new-a', refresh_token: 'enc:new-r', expires_at: rotated.expires_at },
        });
        expect(mockTx.user.update).toHaveBeenCalledWith({
          where: { id: 'user-1' },
          data: { stravaAccessToken: 'enc:new-a', stravaRefreshToken: 'enc:new-r', stravaTokenExpiry: new Date(rotated.expires_at * 1000) },
        });
        expect(mockTx.user.delete).not.toHaveBeenCalled();
        expect(mockTx.account.delete).not.toHaveBeenCalled();
      });

      it('propagates rotation write failures so the transaction rolls back', async () => {
        refresh(200, rotated);
        mockTx.user.update.mockRejectedValueOnce(new Error('Write failed'));
        expect((await deauthorize()).status).toBe(500);
        expect(mockTx.account.update).toHaveBeenCalledTimes(1);
        expect(mockTx.user.delete).not.toHaveBeenCalled();
      });
    });
  });
});
