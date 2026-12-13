import { NextRequest, NextResponse } from 'next/server';
import { logger, generateRequestId } from '@/lib/logging/logger';
import { recordTrackedRequest } from '@/lib/monitoring/request-tracker';
import { serverOrigin } from '@/lib/server-origin';

const ADMIN_JWT_ISSUER = 'runflow-admin';
const ADMIN_JWT_AUDIENCE = 'runflow-admin';

function decodeBase64UrlBytes(input: string): Uint8Array | null {
    if (!/^[A-Za-z0-9\-_]+$/.test(input)) return null;
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
    try {
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    } catch {
        return null;
    }
}

async function verifyAdminCookieJwt(token: string): Promise<boolean> {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
        return false;
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
        return false;
    }
    const [encodedHeader, encodedPayload, encodedSig] = parts;
    const headerBytes = decodeBase64UrlBytes(encodedHeader);
    const payloadBytes = decodeBase64UrlBytes(encodedPayload);
    const sigBytes = decodeBase64UrlBytes(encodedSig);
    if (!headerBytes || !payloadBytes || !sigBytes || sigBytes.length === 0) {
        return false;
    }

    try {
        const decoder = new TextDecoder();
        const header = JSON.parse(decoder.decode(headerBytes)) as { alg?: string };
        if (header.alg !== 'HS256') {
            return false;
        }

        const encoder = new TextEncoder();
        const key = await crypto.subtle.importKey(
            'raw',
            encoder.encode(secret),
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['verify']
        );
        const signingInput = encoder.encode(`${encodedHeader}.${encodedPayload}`);
        const validSig = await crypto.subtle.verify('HMAC', key, sigBytes as BufferSource, signingInput);
        if (!validSig) {
            return false;
        }

        const payload = JSON.parse(decoder.decode(payloadBytes)) as {
            type?: string;
            iss?: string;
            aud?: string | string[];
            exp?: number;
        };
        const audOk = Array.isArray(payload.aud)
            ? payload.aud.includes(ADMIN_JWT_AUDIENCE)
            : payload.aud === ADMIN_JWT_AUDIENCE;
        const expOk = typeof payload.exp === 'number' && payload.exp * 1000 > Date.now();
        return payload.type === 'admin' && payload.iss === ADMIN_JWT_ISSUER && audOk && expOk;
    } catch {
        return false;
    }
}

/**
 * CORS Configuration
 * 
 * Defines allowed origins for cross-origin requests.
 * In production, this should match your deployed domain(s) over HTTPS without synthesizing http://.
 */
const computeAllowedOrigins = (): string[] => {
    const origins: string[] = [];
    const isProd = process.env.NODE_ENV === 'production';

    const addConfiguredOrigin = (raw?: string) => {
        if (!raw) return;
        try {
            const parsed = new URL(raw);
            if (isProd && parsed.protocol === 'http:') {
                origins.push(`https://${parsed.host}`);
                return;
            }
            origins.push(parsed.origin);
            if (!isProd) {
                if (parsed.protocol === 'http:') {
                    origins.push(`https://${parsed.host}`);
                } else if (parsed.protocol === 'https:') {
                    origins.push(`http://${parsed.host}`);
                }
            }
        } catch {
            origins.push(raw);
        }
    };

    // Add the app URL from environment
    addConfiguredOrigin(process.env.NEXT_PUBLIC_APP_URL);

    // Fallback: NEXTAUTH_URL is always available at runtime (even in Docker)
    addConfiguredOrigin(process.env.NEXTAUTH_URL);

    // Add localhost for development
    if (process.env.NODE_ENV === 'development') {
        origins.push('http://localhost:3000');
        origins.push('http://127.0.0.1:3000');
    }

    // Remove duplicates
    return Array.from(new Set(origins));
};

const ALLOWED_ORIGINS = computeAllowedOrigins();

function resolveCanonicalOrigin(request: NextRequest): string {
    if (process.env.NODE_ENV === 'production') {
        try {
            return serverOrigin();
        } catch {}
    }
    return request.nextUrl.origin;
}

/**
 * Pre-auth request-body size gate (p4: `missing-preauth-body-size-gate`).
 *
 * next@15 enforces no body-size limit on App Router route handlers (its only
 * limits cover Server Actions and bodies cloned into middleware), so the
 * anonymous intake surface (auth, webhooks, public plan generation/export,
 * admin/mobile logins) previously buffered unbounded bodies before any
 * authentication or signature check ran. This is the cheap header-only first
 * line of defense: any mutating request to a pre-auth API path that DECLARES a
 * Content-Length above the cap is rejected with 413 before the body is read.
 * Absent/lying Content-Length headers and chunked transfers are bounded by the
 * route-level `readBodyWithLimit` guard (src/lib/api/bodyLimit.ts) — this gate
 * must never read or clone the request body itself.
 */
const PREAUTH_JSON_BODY_CAP_BYTES = 64 * 1024;
// /api/public/plan/export posts the full generated plan back (up to the
// 104-week horizon the generate route allows), which reaches a few hundred KB.
const PUBLIC_API_BODY_CAP_BYTES = 2 * 1024 * 1024;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const PREAUTH_JSON_PREFIXES = [
    '/api/auth/',
    '/api/webhooks/',
    '/api/mobile/auth/',
    '/api/mobile/v1/auth/',
];
const PREAUTH_JSON_EXACT_PATHS = new Set(['/api/admin/login']);

function preAuthBodyCapFor(pathname: string): number | null {
    if (PREAUTH_JSON_EXACT_PATHS.has(pathname)) {
        return PREAUTH_JSON_BODY_CAP_BYTES;
    }
    for (const prefix of PREAUTH_JSON_PREFIXES) {
        if (pathname.startsWith(prefix)) {
            return PREAUTH_JSON_BODY_CAP_BYTES;
        }
    }
    if (pathname.startsWith('/api/public/') || pathname.startsWith('/mcp')) {
        return PUBLIC_API_BODY_CAP_BYTES;
    }
    return null;
}

function enforcePreAuthBodyCap(request: NextRequest): NextResponse | null {
    if (!MUTATING_METHODS.has(request.method)) {
        return null;
    }
    const pathname = request.nextUrl.pathname;
    if (!pathname.startsWith('/api/') && !pathname.startsWith('/mcp')) {
        return null;
    }
    const cap = preAuthBodyCapFor(pathname);
    if (cap === null) {
        return null;
    }
    const declaredLength = request.headers.get('content-length');
    if (declaredLength === null) {
        // No declared size (e.g. chunked): the route-level bounded read enforces.
        return null;
    }
    const length = Number(declaredLength);
    if (Number.isFinite(length) && length > cap) {
        return new NextResponse(
            JSON.stringify({ error: 'Payload too large' }),
            {
                status: 413,
                headers: { 'content-type': 'application/json' },
            },
        );
    }
    return null;
}

function isMcpCorsPath(pathname: string): boolean {
    return pathname === '/mcp' ||
        pathname === '/mcp/public' ||
        pathname === '/mcp/oauth/token' ||
        pathname === '/mcp/oauth/register' ||
        pathname.startsWith('/.well-known/');
}

function appendVaryOrigin(response: NextResponse): void {
    const existing = response.headers.get('Vary');
    if (!existing) {
        response.headers.set('Vary', 'Origin');
    } else if (!existing.split(',').map((v) => v.trim().toLowerCase()).includes('origin')) {
        response.headers.append('Vary', 'Origin');
    }
}

/**
 * Handle CORS for API routes
 */
function handleCors(request: NextRequest): NextResponse | null {
    const origin = request.headers.get('origin');
    const allowedOrigins = computeAllowedOrigins();
    const requestOrigin = resolveCanonicalOrigin(request);
    const isSameOrigin = process.env.NODE_ENV === 'production'
        ? (allowedOrigins.length > 0 ? allowedOrigins.includes(origin || '') : origin === requestOrigin)
        : origin === requestOrigin;
    const pathname = request.nextUrl.pathname;

    // Handle preflight OPTIONS requests
    if (request.method === 'OPTIONS') {
        const response = new NextResponse(null, { status: 204 });

        if (isMcpCorsPath(pathname)) {
            response.headers.set('Access-Control-Allow-Origin', origin || '*');
            if (origin) {
                appendVaryOrigin(response);
            }
            response.headers.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
            response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id');
            response.headers.set('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
            response.headers.set('Access-Control-Max-Age', '86400');
            response.headers.delete('Access-Control-Allow-Credentials');
            return response;
        }

        if (origin && (allowedOrigins.includes(origin) || isSameOrigin)) {
            response.headers.set('Access-Control-Allow-Origin', origin);
            appendVaryOrigin(response);
            response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
            response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token, Mcp-Session-Id');
            response.headers.set('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
            response.headers.set('Access-Control-Allow-Credentials', 'true');
            response.headers.set('Access-Control-Max-Age', '86400');
        }

        return response;
    }

    // For actual requests from allowed origins, we'll add headers in the response
    // For disallowed origins on API routes, block the request
    if (origin && !allowedOrigins.includes(origin) && !isSameOrigin) {
        if (isMcpCorsPath(pathname)) {
            return null;
        }
        if (pathname.startsWith('/api/')) {
            // Allow webhooks and auth endpoints without origin check (they validate differently)
            if (!request.nextUrl.pathname.startsWith('/api/webhooks') &&
                !request.nextUrl.pathname.startsWith('/api/auth') &&
                !request.nextUrl.pathname.startsWith('/api/public')) {
                console.warn(`[CORS] Blocked request from origin: ${origin}`);
                return new NextResponse('Forbidden', { status: 403 });
            }
        }
    }

    return null; // Continue to next middleware
}

/**
 * Add CORS headers to response
 */
function addCorsHeaders(response: NextResponse, request: NextRequest): NextResponse {
    const origin = request.headers.get('origin');
    const allowedOrigins = computeAllowedOrigins();
    const requestOrigin = resolveCanonicalOrigin(request);
    const pathname = request.nextUrl.pathname;

    if (isMcpCorsPath(pathname)) {
        response.headers.set('Access-Control-Allow-Origin', origin || '*');
        if (origin) {
            appendVaryOrigin(response);
        }
        response.headers.set('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
        response.headers.delete('Access-Control-Allow-Credentials');
        return response;
    }

    const isAllowedOrigin = origin && (
        allowedOrigins.includes(origin) ||
        (process.env.NODE_ENV !== 'production' && origin === requestOrigin)
    );
    if (isAllowedOrigin) {
        response.headers.set('Access-Control-Allow-Origin', origin);
        appendVaryOrigin(response);
        response.headers.set('Access-Control-Allow-Credentials', 'true');
    }

    return response;
}

// Middleware function that handles CORS, CSP, logging, and rewrites
export async function middleware(request: NextRequest) {
    // Cheap pre-auth body-size gate first: reject oversized anonymous API
    // bodies on the declared Content-Length before anything else runs.
    const bodyCapResponse = enforcePreAuthBodyCap(request);
    if (bodyCapResponse) {
        return bodyCapResponse;
    }

    // Handle CORS first
    const corsResponse = handleCors(request);
    if (corsResponse) {
        return corsResponse;
    }

    const url = request.nextUrl;

    // Server-side gate on /admin pages (except /admin/login): prevent rendering the
    // admin shell HTML unless a cryptographically valid admin JWT cookie is present.
    if (
        (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) &&
        url.pathname !== '/admin/login'
    ) {
        const adminCookie = request.cookies.get('runflow_admin_token')?.value;
        const validAdminJwt = adminCookie ? await verifyAdminCookieJwt(adminCookie) : false;
        if (!validAdminJwt) {
            return NextResponse.redirect(new URL('/admin/login', resolveCanonicalOrigin(request)));
        }
    }

    // Generate request ID and start timing
    const requestId = generateRequestId();
    const startTime = Date.now();

    // Log incoming request - only in development or for API routes
    const shouldLogIncoming = process.env.NODE_ENV === 'development' ||
                             url.pathname.startsWith('/api/');

    if (shouldLogIncoming) {
        logger.info('Incoming request', {
            requestId,
            method: request.method,
            path: request.nextUrl.pathname,
            userAgent: request.headers.get('user-agent'),
        });
    }

    const requestHeaders = new Headers(request.headers)

    // Override CSP (retains script-src 'unsafe-inline' for Next.js 15 static/PWA hydration & next-themes)
    const csp = [
        `default-src 'self'`,
        `script-src 'self' 'unsafe-inline' https://cdn.sentry.io https://*.sentry.io`,
        `style-src 'self' 'unsafe-inline'`,
        `img-src 'self' data: https://*.strava.com https://*.googleusercontent.com https://dgalywyr863hv.cloudfront.net https://avatars.githubusercontent.com`,
        `font-src 'self' data:`,
        `connect-src 'self' https://www.strava.com https://api.openai.com https://api.anthropic.com https://generativelanguage.googleapis.com https://openrouter.ai https://*.sentry.io https://*.ingest.sentry.io`,
        `frame-src 'none'`,
        `frame-ancestors 'none'`,
        `object-src 'none'`,
        `base-uri 'self'`,
        `form-action 'self' https://www.strava.com`,
        `manifest-src 'self'`,
        `upgrade-insecure-requests`
    ].join('; ')

    requestHeaders.set('Content-Security-Policy', csp)

    // Continue with normal middleware chain
    const response = NextResponse.next({
        request: {
            headers: requestHeaders,
        },
    });

    response.headers.set('Content-Security-Policy', csp)
    // Add request ID header for tracing
    response.headers.set('x-request-id', requestId)

    const duration = Date.now() - startTime;
    const shouldLog = process.env.NODE_ENV === 'development' ||
                      request.nextUrl.pathname.startsWith('/api/') ||
                      duration > 100 ||
                      response.status >= 400;

    if (shouldLog) {
        logger.info('Request completed', {
            requestId,
            method: request.method,
            path: request.nextUrl.pathname,
            status: response.status,
            duration,
        });
    }

    if (request.nextUrl.pathname.startsWith('/api/') &&
        !request.nextUrl.pathname.startsWith('/api/auth') &&
        !request.nextUrl.pathname.startsWith('/api/webhooks') &&
        request.nextUrl.pathname !== '/api/health' &&
        !request.nextUrl.pathname.startsWith('/api/monitoring')) {
        recordTrackedRequest({
            routePath: request.nextUrl.pathname,
            method: request.method,
            statusCode: response.status,
            responseTime: duration,
            timestamp: Date.now(),
        });
    }

    return addCorsHeaders(response, request);
}

export const config = {
    matcher: [
        /*
         * Match all request paths except for the ones starting with:
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         * - icons (public icons folder)
         * - manifest.json (PWA manifest)
         * - sw.js (Service Worker)
         * - swe-worker (Service Worker Workbox)
         * - workbox (Service Worker Libraries)
         * - api/health (health check endpoints — must be lightweight)
         * - api/monitoring (monitoring endpoints)
         *
         * /login and /register are deliberately included so CSP and security headers
         * protect credential entry pages.
         */
        '/((?!api/health$|api/monitoring(?:/|$)|_next/static|_next/image|favicon.ico|icons|manifest.json|sw.js|swe-worker|workbox).*)',
    ],
}
