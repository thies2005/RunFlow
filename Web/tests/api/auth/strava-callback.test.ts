/**
 * @jest-environment node
 */

jest.mock('@/lib/db', () => jest.requireActual('./mockPkceDb').mockPkceDb());
import { GET } from '@/app/api/auth/strava/callback/route';
import { storeStravaMobilePkce } from '@/lib/mobile/stravaPkceStore';

jest.mock('@/lib/logging/logger', () => ({
    logger: {
        error: jest.fn(),
        warn: jest.fn(),
        info: jest.fn(),
        debug: jest.fn(),
    },
}));

// Record every redirect the route issues so assertions can inspect the
// Location and status without depending on the real NextResponse runtime.
const redirects: Array<{ url: string; status: number }> = [];

jest.mock('next/server', () => {
    class MockNextResponse {
        public headers: Map<string, string>;
        constructor(public body: any, public init?: any) {
            this.headers = new Map();
        }
        static redirect(url: URL | string, init?: number | { status?: number }) {
            const status = typeof init === 'number' ? init : init?.status ?? 307;
            redirects.push({ url: url.toString(), status });
            return new MockNextResponse(null, init);
        }
        static json(body: any, init: any) {
            return new MockNextResponse(body, init);
        }
    }
    return { NextRequest: jest.fn(), NextResponse: MockNextResponse };
});

type GetParams = Parameters<typeof GET>[0];

function callbackRequest(query: Record<string, string>): GetParams {
    return { nextUrl: { searchParams: new URLSearchParams(query) } } as unknown as GetParams;
}

function redirectedLocation(): URL {
    expect(redirects).toHaveLength(1);
    return new URL(redirects[0].url);
}

const TEST_PKCE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const originalEncryptionKey = process.env.ENCRYPTION_KEY;

beforeEach(() => {
    redirects.length = 0;
    process.env.NEXTAUTH_URL = 'https://runflow.schuelken.uk';
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 0x61).toString('base64');
});

afterAll(() => {
    if (originalEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = originalEncryptionKey;
});

describe('GET /api/auth/strava/callback — mobile branch state parsing', () => {
    it('forwards encrypted pkce1 code, state and scope for a fresh PKCE-bound mobile state', async () => {
        const { state } = await storeStravaMobilePkce(TEST_PKCE_CHALLENGE, 'flutter');

        await GET(callbackRequest({ code: 'CODE', state, scope: 'read' }));

        expect(redirects[0].status).toBe(302);
        const location = redirectedLocation();
        expect(location.pathname).toBe('/auth/app-callback');
        const wrappedCode = location.searchParams.get('code');
        expect(wrappedCode).not.toBeNull();
        expect(wrappedCode!.startsWith('pkce1.')).toBe(true);
        // the state (timestamp + nonce + challenge) must reach the app untouched: the
        // app verifies the nonce against the in-flight flow
        expect(location.searchParams.get('state')).toBe(state);
        expect(location.searchParams.get('scope')).toBe('read');
    });

    it('rejects legacy mobile states missing PKCE challenge with invalid_state', async () => {
        const state = `flutter_${Date.now()}`;

        await GET(callbackRequest({ code: 'CODE', state }));

        const location = redirectedLocation();
        expect(location.pathname).toBe('/auth/app-callback');
        expect(location.searchParams.get('error')).toBe('invalid_state');
        expect(location.searchParams.get('code')).toBeNull();
    });

    it('routes the android_ prefix like flutter_', async () => {
        const { state } = await storeStravaMobilePkce(TEST_PKCE_CHALLENGE, 'android');

        await GET(callbackRequest({ code: 'CODE', state }));

        const location = redirectedLocation();
        expect(location.pathname).toBe('/auth/app-callback');
        expect(location.searchParams.get('code')?.startsWith('pkce1.')).toBe(true);
    });

    it('rejects a stale nonce-bound state with invalid_state', async () => {
        const state = `flutter_${Date.now() - 11 * 60 * 1000}_3fa9b2c1d4e5f60718293a4b5c6d7e8f`;

        await GET(callbackRequest({ code: 'CODE', state }));

        const location = redirectedLocation();
        expect(location.pathname).toBe('/auth/app-callback');
        expect(location.searchParams.get('error')).toBe('invalid_state');
    });

    it('rejects a malformed timestamp with invalid_state', async () => {
        await GET(callbackRequest({ code: 'CODE', state: 'flutter_notanumber_3fa9' }));

        expect(redirectedLocation().searchParams.get('error')).toBe('invalid_state');
    });

    it('rejects a prefix-only state with invalid_state', async () => {
        await GET(callbackRequest({ code: 'CODE', state: 'flutter_' }));

        expect(redirectedLocation().searchParams.get('error')).toBe('invalid_state');
    });

    it('forwards an error to the mobile branch without a code', async () => {
        const state = `flutter_${Date.now()}_3fa9b2c1d4e5f60718293a4b5c6d7e8f`;

        await GET(callbackRequest({ error: 'access_denied', state }));

        const location = redirectedLocation();
        expect(location.pathname).toBe('/auth/app-callback');
        expect(location.searchParams.get('error')).toBe('access_denied');
    });
});

describe('GET /api/auth/strava/callback — web branch stays on NextAuth', () => {
    it('forwards non-mobile state to the NextAuth callback untouched', async () => {
        const state = 'some-nextauth-session-bound-state';

        await GET(callbackRequest({ code: 'CODE', state, scope: 'read' }));

        const location = redirectedLocation();
        expect(location.pathname).toBe('/api/auth/callback/strava');
        expect(location.searchParams.get('code')).toBe('CODE');
        expect(location.searchParams.get('state')).toBe(state);
        expect(location.searchParams.get('scope')).toBe('read');
    });
});

it('binds mobile state to the full token and grants exactly one callback across replicas', async () => {
    const { state } = await storeStravaMobilePkce('a'.repeat(43), 'android');
    const db = jest.requireMock('@/lib/db');
    jest.resetModules();
    jest.doMock('@/lib/db', () => db);
    const replica = jest.requireActual<typeof import('@/lib/mobile/stravaPkceStore')>('@/lib/mobile/stravaPkceStore');
    expect(await replica.consumeStravaMobilePkce(state.replace('android', 'flutter'))).toBeNull();
    const results = await Promise.all([replica.consumeStravaMobilePkce(state), replica.consumeStravaMobilePkce(state)]);
    expect(results.filter(Boolean)).toEqual([{ platform: 'android', codeChallenge: 'a'.repeat(43) }]);
});
