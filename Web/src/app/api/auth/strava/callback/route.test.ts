/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from './route';
import { GET as trampoline } from '@/app/auth/app-callback/route';

describe('self-hosted mobile Strava callback', () => {
    const originalNextAuthUrl = process.env.NEXTAUTH_URL;
    const originalEncryptionKey = process.env.ENCRYPTION_KEY;
    afterAll(() => {
        if (originalNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
        else process.env.NEXTAUTH_URL = originalNextAuthUrl;
        if (originalEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = originalEncryptionKey;
    });
    it('routes a valid PKCE state through the configured host and custom scheme', async () => {
        process.env.NEXTAUTH_URL = 'https://training.example.org';
        process.env.ENCRYPTION_KEY = Buffer.alloc(32, 0x61).toString('base64');
        const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
        const state = `android_${Date.now()}_abcdef_${challenge}`;
        const response = await GET(new NextRequest(`https://training.example.org/api/auth/strava/callback?code=abc&state=${state}`));
        const location = response.headers.get('location')!;
        const url = new URL(location);
        expect(url.origin).toBe('https://training.example.org');
        expect(url.pathname).toBe('/auth/app-callback');
        expect(url.searchParams.get('state')).toBe(state);
        const wrappedCode = url.searchParams.get('code')!;
        expect(wrappedCode.startsWith('pkce1.')).toBe(true);
        const page = await trampoline(new NextRequest(location));
        expect(page.headers.get('referrer-policy')).toBe('no-referrer');
        const html = await page.text();
        expect(html).toContain('id="open"');
        expect(html).toContain(`runflow2://auth/callback?code=${encodeURIComponent(wrappedCode)}&amp;state=${state}`);
        expect(html).toContain('https://training.example.org/login');
    });
    it('rejects 3-part legacy mobile state without PKCE challenge', async () => {
        process.env.NEXTAUTH_URL = 'https://training.example.org';
        process.env.ENCRYPTION_KEY = Buffer.alloc(32, 0x61).toString('base64');
        const state = `android_${Date.now()}_abcdef`;
        const response = await GET(new NextRequest(`https://training.example.org/api/auth/strava/callback?code=abc&state=${state}`));
        expect(response.headers.get('location')).toContain('error=invalid_state');
    });
    it('rejects stale mobile state', async () => {
        process.env.NEXTAUTH_URL = 'https://training.example.org';
        const response = await GET(new NextRequest('https://training.example.org/api/auth/strava/callback?code=abc&state=android_1_nonce'));
        expect(response.headers.get('location')).toContain('error=invalid_state');
    });
});
