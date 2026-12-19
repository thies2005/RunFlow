/** @jest-environment node */

import { NextRequest } from 'next/server';
import { PUT } from '../route';
import { prisma } from '@/lib/db';

jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: async () => ({ id: 'athlete' }) }));
jest.mock('@/lib/db', () => ({
    prisma: { userAiSettings: { findUnique: jest.fn(), upsert: jest.fn() } },
}));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: async () => ({ allowed: true }),
    getClientIdentifier: () => 'client',
    RATE_LIMITS: { settings: {} },
}));
jest.mock('@/lib/ai', () => ({}));
jest.mock('@/lib/ai/routing', () => ({}));
jest.mock('@/lib/ai/feedback', () => ({}));
jest.mock('@/lib/ai/providers', () => ({ validateBaseUrl: () => true }));
jest.mock('@/lib/crypto', () => ({ encryptToken: () => 'encrypted' }));

const saved = { customApiKey: 'saved', customBaseUrl: 'https://one.example/v1' };
const put = (body: object) => PUT(new NextRequest('http://localhost/api/ai/settings', {
    method: 'PUT', body: JSON.stringify(body),
}));

beforeEach(() => {
    jest.clearAllMocks();
    (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue(saved);
    (prisma.userAiSettings.upsert as jest.Mock).mockResolvedValue(saved);
});

it.each(['https://two.example/v1', null, ''])('refuses to send a saved key to a changed endpoint %s', async customBaseUrl => {
    const response = await put({ customBaseUrl });
    expect(response.status).toBe(400);
    expect(prisma.userAiSettings.upsert).not.toHaveBeenCalled();
});

it('allows changing models without resending the saved provider details', async () => {
    const response = await put({ customBaseUrl: saved.customBaseUrl, customModel: 'test-model' });
    expect(response.status).toBe(200);
    expect(prisma.userAiSettings.upsert).toHaveBeenCalledWith(expect.objectContaining({
        update: { customModel: 'test-model' },
    }));
});

it('accepts a new provider paired with a new key and masks the returned secret', async () => {
    const customBaseUrl = 'https://two.example/v1';
    const response = await put({ customBaseUrl, customApiKey: 'synthetic-key' });
    expect(response.status).toBe(200);
    expect(prisma.userAiSettings.upsert).toHaveBeenCalledWith(expect.objectContaining({
        update: expect.objectContaining({ customBaseUrl, customApiKey: 'encrypted' }),
    }));
    expect((await response.json()).settings.customApiKey).toBe('••••••••');
});
