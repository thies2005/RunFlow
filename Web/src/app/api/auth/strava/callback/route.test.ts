/** @jest-environment node */
import { decryptToken } from '@/lib/crypto';
import { NextRequest } from 'next/server';
import { GET } from './route';
import { POST as startStrava } from '@/app/api/mobile/v1/auth/strava/start/route';
import { GET as trampoline } from '@/app/auth/app-callback/route';
import { clearStravaMobilePkceStoreForTests } from '@/lib/mobile/stravaPkceStore';

describe('self-hosted mobile Strava callback (SEC-AUTH-01)', () => {
    const originalNextAuthUrl = process.env.NEXTAUTH_URL;
    const originalEncryptionKey = process.env.ENCRYPTION_KEY;

    beforeEach(() => {
        clearStravaMobilePkceStoreForTests();
    });

    afterAll(() => {
        if (originalNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
        else process.env.NEXTAUTH_URL = originalNextAuthUrl;
        if (originalEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = originalEncryptionKey;
    });

    it('routes a server-issued PKCE state through the configured host and consumes it atomically', async () => {
        process.env.NEXTAUTH_URL = 'https://training.example.org';
        process.env.ENCRYPTION_KEY = Buffer.alloc(32, 0x61).toString('base64');
        const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

        const startRes = await startStrava(new NextRequest('https://training.example.org/api/mobile/v1/auth/strava/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ codeChallenge: challenge, platform: 'android' }),
        }));
        expect(startRes.status).toBe(200);
        const { state } = await startRes.json();
        expect(state).toMatch(/^android_\d+_[0-9a-f]{48}$/);
        expect(state).not.toContain(challenge);

        const response = await GET(new NextRequest(`https://training.example.org/api/auth/strava/callback?code=abc&scope=read,activity:write&state=${state}`));
        const location = response.headers.get('location')!;
        const url = new URL(location);
        expect(url.origin).toBe('https://training.example.org');
        expect(url.pathname).toBe('/auth/app-callback');
        expect(url.searchParams.get('state')).toBe(state);
        const wrappedCode = url.searchParams.get('code')!;
        expect(wrappedCode.startsWith('pkce1.')).toBe(true);

        expect(JSON.parse(decryptToken(wrappedCode.slice('pkce1.'.length)))).toMatchObject({
            c: 'abc', cc: challenge, scope: 'read,activity:write',
        });

        const page = await trampoline(new NextRequest(location));
        expect(page.headers.get('referrer-policy')).toBe('no-referrer');
        const html = await page.text();
        expect(html).toContain('id="open"');
        expect(html).toContain(`runflow2://auth/callback?code=${encodeURIComponent(wrappedCode)}&amp;state=${state}`);
        expect(html).toContain('https://training.example.org/login');

        // Replaying the same state must fail closed (single-use consumption)
        const replayRes = await GET(new NextRequest(`https://training.example.org/api/auth/strava/callback?code=abc&state=${state}`));
        expect(replayRes.headers.get('location')).toContain('error=invalid_state');
    });

    it('rejects client-forged 4-part state with embedded codeChallenge (PKCE-wrapping oracle)', async () => {
        process.env.NEXTAUTH_URL = 'https://training.example.org';
        process.env.ENCRYPTION_KEY = Buffer.alloc(32, 0x61).toString('base64');
        const attackerChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
        const forgedState = `android_${Date.now()}_${'a'.repeat(48)}_${attackerChallenge}`;
        const response = await GET(new NextRequest(`https://training.example.org/api/auth/strava/callback?code=victim_code&state=${forgedState}`));
        expect(response.headers.get('location')).toContain('error=invalid_state');
    });

    it('rejects unknown mobile state nonces', async () => {
        process.env.NEXTAUTH_URL = 'https://training.example.org';
        process.env.ENCRYPTION_KEY = Buffer.alloc(32, 0x61).toString('base64');
        const unknownState = `android_${Date.now()}_${'b'.repeat(48)}`;
        const response = await GET(new NextRequest(`https://training.example.org/api/auth/strava/callback?code=abc&state=${unknownState}`));
        expect(response.headers.get('location')).toContain('error=invalid_state');
    });

    it('rejects stale mobile state', async () => {
        process.env.NEXTAUTH_URL = 'https://training.example.org';
        const response = await GET(new NextRequest(`https://training.example.org/api/auth/strava/callback?code=abc&state=android_1_${'c'.repeat(48)}`));
        expect(response.headers.get('location')).toContain('error=invalid_state');
    });
});
