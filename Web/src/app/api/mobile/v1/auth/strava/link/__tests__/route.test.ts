/** @jest-environment node */
import { NextRequest } from 'next/server';
import { POST } from '../route';
import { getAuthenticatedUser, linkStravaAccountFromCode } from '@/lib/mobile/auth';

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
    linkStravaAccountFromCode: jest.fn(),
}));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn().mockResolvedValue({ allowed: true }),
    getClientIdentifier: jest.fn().mockReturnValue('test-client'),
    rateLimitHeaders: jest.fn().mockReturnValue({}),
}));
jest.mock('@/lib/server-origin', () => ({
    serverOrigin: () => 'https://runflow.schuelken.uk',
}));

describe('POST /api/mobile/v1/auth/strava/link', () => {
    const validVerifier = 'a'.repeat(64);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('rejects unauthenticated callers', async () => {
        jest.mocked(getAuthenticatedUser).mockResolvedValueOnce(null);
        const req = new NextRequest('http://localhost/api/mobile/v1/auth/strava/link', {
            method: 'POST',
            body: JSON.stringify({ code: 'pkce1.abc', codeVerifier: validVerifier }),
        });
        const res = await POST(req);
        expect(res.status).toBe(401);
    });

    it('links Strava to the authenticated user', async () => {
        jest.mocked(getAuthenticatedUser).mockResolvedValueOnce({ id: 'user-1', authMethod: 'jwt' });
        jest.mocked(linkStravaAccountFromCode).mockResolvedValueOnce({
            stravaConnected: true,
            stravaHasWriteScope: true,
            stravaId: '12345',
        });

        const req = new NextRequest('http://localhost/api/mobile/v1/auth/strava/link', {
            method: 'POST',
            headers: { Authorization: 'Bearer jwt-token' },
            body: JSON.stringify({ code: 'pkce1.abc', codeVerifier: validVerifier }),
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            stravaConnected: true,
            stravaHasWriteScope: true,
            stravaId: '12345',
        });
        expect(linkStravaAccountFromCode).toHaveBeenCalledWith(
            'user-1',
            'pkce1.abc',
            'https://runflow.schuelken.uk/api/auth/strava/callback',
            validVerifier,
        );
    });

    it('returns 409 when Strava account belongs to another user', async () => {
        jest.mocked(getAuthenticatedUser).mockResolvedValueOnce({ id: 'user-1', authMethod: 'jwt' });
        jest.mocked(linkStravaAccountFromCode).mockResolvedValueOnce({
            error: 'This Strava account is already linked to another RunFlow account.',
            status: 409,
        });

        const req = new NextRequest('http://localhost/api/mobile/v1/auth/strava/link', {
            method: 'POST',
            headers: { Authorization: 'Bearer jwt-token' },
            body: JSON.stringify({ code: 'pkce1.abc', codeVerifier: validVerifier }),
        });
        const res = await POST(req);
        expect(res.status).toBe(409);
    });
});
