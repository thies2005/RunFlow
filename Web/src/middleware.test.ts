/**
 * @jest-environment node
 */
import { middleware, config } from './middleware';
import { NextRequest } from 'next/server';
import { createHmac } from 'crypto';

function signTestAdminJwt(secret: string, overrides?: Record<string, unknown>, alg = 'HS256'): string {
  const header = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    type: 'admin',
    username: 'admin',
    iss: 'runflow-admin',
    aud: 'runflow-admin',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...(overrides || {}),
  })).toString('base64url');
  if (alg === 'none') {
    return `${header}.${payload}.`;
  }
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

// Mock generateRequestId to avoid random values in snapshots if we used them
jest.mock('@/lib/logging/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
  generateRequestId: () => 'test-request-id',
}));

describe('Middleware CSP', () => {
  it('should implement CSP headers allowing unsafe-inline for Next.js SSG compatibility', async () => {
    const request = new NextRequest(new URL('http://localhost:3000/'));
    const response = await middleware(request);

    const csp = response.headers.get('content-security-policy');

    expect(csp).toBeDefined();

    // Verify script-src & tightened frame-ancestors / form-action (RF-16)
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https:");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://www.strava.com");
    expect(csp).not.toContain('http:');

    // Verify style-src
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
  });

  it('RF-16: does not synthesize http:// CORS origin in production', async () => {
    const origEnv = process.env.NODE_ENV;
    const origUrl = process.env.NEXT_PUBLIC_APP_URL;
    const origNextAuth = process.env.NEXTAUTH_URL;
    Object.defineProperty(process.env, 'NODE_ENV', { value: 'production', configurable: true });
    process.env.NEXT_PUBLIC_APP_URL = 'https://runflow.schuelken.uk';
    process.env.NEXTAUTH_URL = 'https://runflow.schuelken.uk';

    try {
      const httpPreflight = new NextRequest(new URL('https://runflow.schuelken.uk/api/dashboard'), {
        method: 'OPTIONS',
        headers: { origin: 'http://runflow.schuelken.uk' },
      });
      const resHttp = await middleware(httpPreflight);
      expect(resHttp.headers.get('access-control-allow-origin')).toBeNull();

      const httpsPreflight = new NextRequest(new URL('https://runflow.schuelken.uk/api/dashboard'), {
        method: 'OPTIONS',
        headers: { origin: 'https://runflow.schuelken.uk' },
      });
      const resHttps = await middleware(httpsPreflight);
      expect(resHttps.headers.get('access-control-allow-origin')).toBe('https://runflow.schuelken.uk');
    } finally {
      Object.defineProperty(process.env, 'NODE_ENV', { value: origEnv, configurable: true });
      process.env.NEXT_PUBLIC_APP_URL = origUrl;
      process.env.NEXTAUTH_URL = origNextAuth;
    }
  });
});

describe('Pre-auth request body size gate (p4: missing-preauth-body-size-gate)', () => {
  const SIXTY_FOUR_KB = 64 * 1024;
  const TWO_MB = 2 * 1024 * 1024;

  function makeRequest(
    path: string,
    method: string,
    contentLength?: string,
  ): NextRequest {
    return new NextRequest(new URL(`http://localhost:3000${path}`), {
      method,
      headers: contentLength === undefined ? {} : { 'content-length': contentLength },
    });
  }

  it('rejects an oversized anonymous auth POST with 413 before reading the body', async () => {
    const response = await middleware(
      makeRequest('/api/auth/register', 'POST', String(SIXTY_FOUR_KB + 1)),
    );
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
  });

  it.each([
    '/api/auth/register',
    '/api/auth/forgot-password',
    '/api/webhooks/strava',
    '/api/admin/login',
    '/api/mobile/auth/login',
    '/api/mobile/v1/auth/refresh',
  ])('rejects oversized mutating requests to %s', async (path) => {
    const response = await middleware(makeRequest(path, 'POST', '99999999'));
    expect(response.status).toBe(413);
  });

  it('allows an in-cap anonymous auth POST to continue through the middleware', async () => {
    const response = await middleware(
      makeRequest('/api/auth/register', 'POST', '512'),
    );
    expect(response.status).not.toBe(413);
  });

  it('applies the larger 2MB cap to /api/public/ (plan export posts full plans)', async () => {
    const ok = await middleware(
      makeRequest('/api/public/plan/export', 'POST', String(TWO_MB)),
    );
    expect(ok.status).not.toBe(413);

    const tooBig = await middleware(
      makeRequest('/api/public/plan/export', 'POST', String(TWO_MB + 1)),
    );
    expect(tooBig.status).toBe(413);
  });

  it('does not gate authenticated API paths (CSV import is capped in-route)', async () => {
    const response = await middleware(
      makeRequest('/api/plan-advanced/42/csv/import', 'POST', '99999999'),
    );
    expect(response.status).not.toBe(413);
  });

  it('does not gate GET requests even on pre-auth paths', async () => {
    const response = await middleware(
      makeRequest('/api/auth/session', 'GET', '99999999'),
    );
    expect(response.status).not.toBe(413);
  });

  it('does not gate pre-auth POSTs without a declared Content-Length (chunked)', async () => {
    const response = await middleware(makeRequest('/api/auth/register', 'POST'));
    expect(response.status).not.toBe(413);
  });

  it('does not gate non-API paths', async () => {
    const response = await middleware(makeRequest('/plan', 'POST', '99999999'));
    expect(response.status).not.toBe(413);
  });

  it('does not gate the matcher-excluded health surface', async () => {
    // Matcher-excluded paths never traverse middleware at all; this documents
    // that the gate (and middleware generally) is not the enforcement there.
    const response = await middleware(
      makeRequest('/api/health', 'POST', '99999999'),
    );
    expect(response.status).not.toBe(413);
  });
});

describe('Admin route cookie gate', () => {
  it('redirects unauthenticated /admin requests to /admin/login', async () => {
    const request = new NextRequest(new URL('http://localhost:3000/admin'));
    const response = await middleware(request);
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3000/admin/login');
  });

  it('allows unauthenticated requests to /admin/login', async () => {
    const request = new NextRequest(new URL('http://localhost:3000/admin/login'));
    const response = await middleware(request);
    expect(response.status).toBe(200);
  });

  it('RF-38: redirects forged or unsigned runflow_admin_token cookies to /admin/login', async () => {
    const origSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-admin-jwt-secret-at-least-32-chars-long';
    try {
      for (const badCookie of [
        'fake.jwt.value',
        signTestAdminJwt(process.env.JWT_SECRET, {}, 'none'),
        signTestAdminJwt('wrong-secret-key', {}),
        signTestAdminJwt(process.env.JWT_SECRET, { type: 'user' }),
        signTestAdminJwt(process.env.JWT_SECRET, { exp: Math.floor(Date.now() / 1000) - 60 }),
      ]) {
        const request = new NextRequest(new URL('http://localhost:3000/admin'), {
          headers: { cookie: `runflow_admin_token=${badCookie}` },
        });
        const response = await middleware(request);
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe('http://localhost:3000/admin/login');
      }
    } finally {
      if (origSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origSecret;
    }
  });

  it('RF-38: allows /admin requests with validly signed HS256 admin JWT cookie', async () => {
    const origSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-admin-jwt-secret-at-least-32-chars-long';
    try {
      const token = signTestAdminJwt(process.env.JWT_SECRET);

      const request = new NextRequest(new URL('http://localhost:3000/admin'), {
        headers: { cookie: `runflow_admin_token=${token}` },
      });
      const response = await middleware(request);
      expect(response.status).toBe(200);
    } finally {
      if (origSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origSecret;
    }
  });
});

describe('Middleware matcher regex', () => {
  it('excludes /api/health while matching /api/health/* user routes and /login, /register (RF-16)', () => {
    const pattern = config.matcher[0];
    // Convert Next.js matcher pattern '/((?!...).*)' to a RegExp
    const regex = new RegExp(`^${pattern}$`);

    expect(regex.test('/login')).toBe(true);
    expect(regex.test('/register')).toBe(true);
    expect(regex.test('/api/health')).toBe(false);
    expect(regex.test('/api/health/daily')).toBe(true);
    expect(regex.test('/api/health/nutrition/log')).toBe(true);
    expect(regex.test('/api/monitoring')).toBe(false);
    expect(regex.test('/api/monitoring/track')).toBe(false);
  });
});

describe('CORS Vary: Origin header', () => {
  it('appends Vary: Origin whenever echoing Origin into Access-Control-Allow-Origin', async () => {
    const apiPreflight = new NextRequest(new URL('http://localhost:3000/api/auth/session'), {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:3000' },
    });
    const apiPreflightRes = await middleware(apiPreflight);
    expect(apiPreflightRes.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:3000');
    expect(apiPreflightRes.headers.get('Vary')).toContain('Origin');

    const mcpPreflight = new NextRequest(new URL('http://localhost:3000/mcp'), {
      method: 'OPTIONS',
      headers: { origin: 'https://client.example.com' },
    });
    const mcpPreflightRes = await middleware(mcpPreflight);
    expect(mcpPreflightRes.headers.get('Access-Control-Allow-Origin')).toBe('https://client.example.com');
    expect(mcpPreflightRes.headers.get('Vary')).toContain('Origin');
  });
});
