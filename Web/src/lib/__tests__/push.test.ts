// Mock needs to be outside or hoisted
jest.mock('web-push', () => ({
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
  prisma: {
    pushSubscription: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock('@/lib/logging/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

describe('sendPushToUser', () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...OLD_ENV };
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'test-public-key';
    process.env.VAPID_PRIVATE_KEY = 'test-private-key';
    process.env.NEXTAUTH_URL = 'https://example.com';
    jest.clearAllMocks();
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it('should skip push if VAPID keys are missing', async () => {
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;

    // Re-import after changing env to trigger top-level checks
    const { sendPushToUser } = require('../push');
    // We need to re-require the mocked module to get a fresh reference if needed,
    // but the mock definition is constant.
    // However, we want to ensure prisma mock is reset/fresh.
    const { prisma } = require('@/lib/db');
    const { logger } = require('@/lib/logging/logger');

    const result = await sendPushToUser('user-1', { title: 'T', body: 'B' });

    expect(result).toEqual({ sent: 0, failed: 0 });
    expect(prisma.pushSubscription.findMany).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('VAPID keys not configured, skipping push notification');
  });

  it('should return 0 sent/failed if no subscriptions found', async () => {
    const { sendPushToUser } = require('../push');
    const { prisma } = require('@/lib/db');

    prisma.pushSubscription.findMany.mockResolvedValue([]);

    const result = await sendPushToUser('user-1', { title: 'T', body: 'B' });

    expect(result).toEqual({ sent: 0, failed: 0 });
  });

  it('should send notification and cleanup expired', async () => {
    const { sendPushToUser } = require('../push');
    const { prisma } = require('@/lib/db');
    const { logger } = require('@/lib/logging/logger');
    const webpush = require('web-push');

    const subscriptions = [
      { id: 'sub-1', endpoint: 'https://fcm.googleapis.com/fcm/send/e1', p256dh: 'k1', auth: 'a1' },
      { id: 'sub-2', endpoint: 'https://fcm.googleapis.com/fcm/send/e2', p256dh: 'k2', auth: 'a2' },
    ];
    prisma.pushSubscription.findMany.mockResolvedValue(subscriptions);

    webpush.sendNotification.mockResolvedValueOnce({});
    webpush.sendNotification.mockRejectedValueOnce({ statusCode: 410 });

    const result = await sendPushToUser('user-1', { title: 'T', body: 'B' });

    expect(result).toEqual({ sent: 1, failed: 1 });
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['sub-2'] } },
    });
    expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Cleaned up 1 expired push subscriptions'),
        expect.objectContaining({ count: 1, userId: 'user-1' })
    );
  });

  it('should handle generic errors without deleting subscription', async () => {
    const { sendPushToUser } = require('../push');
    const { prisma } = require('@/lib/db');
    const { logger } = require('@/lib/logging/logger');
    const webpush = require('web-push');

    const subscriptions = [
      { id: 'sub-1', endpoint: 'https://fcm.googleapis.com/fcm/send/e1', p256dh: 'k1', auth: 'a1' },
    ];
    prisma.pushSubscription.findMany.mockResolvedValue(subscriptions);

    webpush.sendNotification.mockRejectedValueOnce({ statusCode: 500, message: 'Server error' });

    const result = await sendPushToUser('user-1', { title: 'T', body: 'B' });

    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(prisma.pushSubscription.deleteMany).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Push failed for subscription sub-1'),
        expect.objectContaining({ error: 'Server error' })
    );
  });

  it('validates push endpoints against the push-service allowlist (RF-22)', async () => {
    const { isAllowedPushEndpoint, sendPushToUser } = require('../push');
    const { prisma } = require('@/lib/db');
    const webpush = require('web-push');

    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=xyz')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://android.googleapis.com/gcm/send/abc')).toBe(true);

    expect(isAllowedPushEndpoint('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedPushEndpoint('https://internal.corp:8443/push')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://evil.com/push')).toBe(false);

    prisma.pushSubscription.findMany.mockResolvedValue([
      { id: 'sub-ssrf', endpoint: 'https://169.254.169.254/latest', p256dh: 'k', auth: 'a' },
    ]);
    const result = await sendPushToUser('user-1', { title: 'T', body: 'B' });
    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['sub-ssrf'] } },
    });
  });
});
