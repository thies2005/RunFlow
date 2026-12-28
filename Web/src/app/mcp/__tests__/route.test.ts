/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { createHash } from 'crypto';
import { GET as getProtectedResource } from '@/app/.well-known/oauth-protected-resource/route';
import { GET as getAuthorizationServer } from '@/app/.well-known/oauth-authorization-server/route';
import { POST as registerClient } from '@/app/mcp/oauth/register/route';
import { GET as authorizeGet, POST as authorizePost } from '@/app/mcp/oauth/authorize/route';
import { POST as tokenPost } from '@/app/mcp/oauth/token/route';
import { GET as mcpGet, POST as mcpPost } from '@/app/mcp/route';
import { recalculateWorkoutPaces } from '@/lib/plans/recalculate-paces';
import { evaluatePlanSafety } from '@/lib/mcp/safety';
import { createConsentCsrfToken, isAllowedMcpRedirectUri, getPublicOrigin } from '@/lib/mcp/oauth';

// Mock dependencies
jest.mock('@/lib/redis', () => ({
    getRedisClient: jest.fn().mockResolvedValue(null),
    invalidateUserDashboardCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/auth', () => ({
    auth: jest.fn(() => Promise.resolve({
        user: { id: 'user-paid-1', email: 'pro@runflow.com', name: 'Pro Runner' },
    })),
}));

jest.mock('@/lib/db', () => {
    const mockDbInternal: any = {
        mcpOAuthClient: {
            create: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
        },
        mcpOAuthCode: {
            create: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn(),
        },
        mcpOAuthToken: {
            create: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn(),
        },
        user: {
            findUnique: jest.fn(),
            update: jest.fn(),
        },
        apiKey: {
            findFirst: jest.fn(),
            update: jest.fn().mockResolvedValue({}),
        },
        goal: {
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            findMany: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn(),
            delete: jest.fn(),
        },
        workout: {
            findMany: jest.fn(),
            findUnique: jest.fn(),
            create: jest.fn(),
            createMany: jest.fn().mockResolvedValue({ count: 0 }),
            update: jest.fn(),
            updateMany: jest.fn(),
            delete: jest.fn(),
            deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        activity: {
            findMany: jest.fn(),
            findFirst: jest.fn(),
        },
        dailyFitness: {
            findMany: jest.fn(),
            findFirst: jest.fn(),
        },
        dailyReadinessRecord: {
            findMany: jest.fn(),
            findFirst: jest.fn(),
            update: jest.fn(),
        },
        dailyHealthLog: {
            findMany: jest.fn(),
            upsert: jest.fn(),
        },
        readinessBaseline: {
            findFirst: jest.fn(),
        },
        planSnapshot: {
            create: jest.fn(),
            findFirst: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn(),
            count: jest.fn().mockResolvedValue(0),
            deleteMany: jest.fn(),
        },
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest.fn().mockResolvedValue([{ requireWorkoutRevisions: false }]),
        $transaction: jest.fn(async (cbOrArray: any) => {
            if (Array.isArray(cbOrArray)) {
                return Promise.all(cbOrArray);
            }
            return cbOrArray(mockDbInternal);
        }),
    };
    return { prisma: mockDbInternal };
});

import { prisma } from '@/lib/db';
const mockDb = prisma as any;

jest.mock('@/lib/metrics/fitnessCache', () => ({
    ensureFitnessCacheUpToDate: jest.fn().mockResolvedValue(undefined),
    updateFitnessCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/plans/adapt', () => ({
    adaptPlanFromRecentActivities: jest.fn().mockResolvedValue({ adapted: true }),
}));

jest.mock('@/lib/plans/recalculate-paces', () => ({
    recalculateWorkoutPaces: jest.fn().mockResolvedValue({ updatedCount: 4, skippedCount: 0 }),
}));

function makeRequest(url: string, method: string, body?: any, headers?: Record<string, string>): NextRequest {
    const reqHeaders = new Headers({
        'content-type': 'application/json',
        ...(headers || {}),
    });

    return new NextRequest(url, {
        method,
        headers: reqHeaders,
        body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
}

describe('Paid-Premium MCP Suite (/mcp)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockDb.$queryRaw.mockResolvedValue([{ requireWorkoutRevisions: false }]);
        process.env.NEXTAUTH_URL = 'https://runflow.schuelken.uk';
        process.env.NEXT_PUBLIC_APP_URL = 'https://runflow.schuelken.uk';
    });

    describe('1. OAuth Discovery Endpoints', () => {
        it('returns protected resource metadata at /.well-known/oauth-protected-resource', async () => {
            const req = makeRequest('https://runflow.schuelken.uk/.well-known/oauth-protected-resource', 'GET');
            const res = await getProtectedResource(req);
            expect(res.status).toBe(200);

            const data = await res.json();
            expect(data.resource).toBe('https://runflow.schuelken.uk/mcp');
            expect(data.authorization_servers).toContain('https://runflow.schuelken.uk');
            expect(data.bearer_methods_supported).toEqual(['header']);
            expect(data.scopes_supported).toEqual(['mcp:full', 'mcp:read']);
        });

        it('returns authorization server metadata at /.well-known/oauth-authorization-server', async () => {
            const req = makeRequest('https://runflow.schuelken.uk/.well-known/oauth-authorization-server', 'GET');
            const res = await getAuthorizationServer(req);
            expect(res.status).toBe(200);

            const data = await res.json();
            expect(data.issuer).toBe('https://runflow.schuelken.uk');
            expect(data.authorization_endpoint).toBe('https://runflow.schuelken.uk/mcp/oauth/authorize');
            expect(data.token_endpoint).toBe('https://runflow.schuelken.uk/mcp/oauth/token');
            expect(data.registration_endpoint).toBe('https://runflow.schuelken.uk/mcp/oauth/register');
            expect(data.code_challenge_methods_supported).toEqual(['S256']);
        });

        it('returns 401 with WWW-Authenticate header on unauthenticated request to /mcp', async () => {
            const req = makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/list',
            });

            const res = await mcpPost(req);
            expect(res.status).toBe(401);
            const wwwAuth = res.headers.get('www-authenticate');
            expect(wwwAuth).toContain('Bearer realm="RunFlow MCP"');
            expect(wwwAuth).toContain('resource_metadata="https://runflow.schuelken.uk/.well-known/oauth-protected-resource"');
        });
    });

    describe('2. OAuth 2.1 Registration, Authorization & PKCE Token Exchange', () => {
        it('registers Claude Desktop client via Dynamic Client Registration (RFC 7591)', async () => {
            mockDb.mcpOAuthClient.create.mockResolvedValue({
                id: 'client-db-1',
                clientId: 'cuid-claude-client',
                clientName: 'Claude Desktop',
                redirectUris: ['https://claude.ai/api/mcp/callback'],
                grantTypes: ['authorization_code', 'refresh_token'],
                responseTypes: ['code'],
                tokenEndpointAuthMethod: 'none',
            });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                client_name: 'Claude Desktop',
                redirect_uris: ['https://claude.ai/api/mcp/callback'],
            });

            const res = await registerClient(req);
            expect(res.status).toBe(201);
            const data = await res.json();
            expect(data.client_id).toBe('cuid-claude-client');
            expect(data.client_name).toBe('Claude Desktop');
            expect(data.redirect_uris).toEqual(['https://claude.ai/api/mcp/callback']);
        });

        it('rejects client registration with invalid redirect URIs', async () => {
            // Still invalid under the universal policy: dangerous schemes,
            // non-loopback http, and path traversal.
            const invalidUris = [
                'javascript:alert(1)',
                'http://example.com/cb',
                'https://claude.ai/../evil',
            ];

            for (const invalidUri of invalidUris) {
                const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                    client_name: 'Evil App',
                    redirect_uris: [invalidUri],
                });

                const res = await registerClient(req);
                expect(res.status).toBe(400);
                const data = await res.json();
                expect(data.error).toBe('invalid_redirect_uri');
            }
        });

        it('ignores client_id in register body and enforces server-generated cuid() (RF-001)', async () => {
            mockDb.mcpOAuthClient.create.mockResolvedValue({
                id: 'client-db-2',
                clientId: 'server-generated-cuid',
                clientName: 'Spoofer Client',
                redirectUris: ['https://legit.app/callback'],
                grantTypes: ['authorization_code', 'refresh_token'],
                responseTypes: ['code'],
                tokenEndpointAuthMethod: 'none',
            });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                client_id: 'attacker-chosen-client-id',
                client_name: 'Spoofer Client',
                redirect_uris: ['https://legit.app/callback'],
            });

            const res = await registerClient(req);
            expect(res.status).toBe(201);
            expect(mockDb.mcpOAuthClient.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.not.objectContaining({
                        clientId: 'attacker-chosen-client-id',
                    }),
                })
            );
        });

        it('rejects client registration when redirect_uris is empty or omitted (RF-001)', async () => {
            const reqEmpty = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                client_name: 'No Redirects Client',
                redirect_uris: [],
            });
            const resEmpty = await registerClient(reqEmpty);
            expect(resEmpty.status).toBe(400);
            const dataEmpty = await resEmpty.json();
            expect(dataEmpty.error).toBe('invalid_redirect_uri');

            const reqOmitted = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                client_name: 'No Redirects Client',
            });
            const resOmitted = await registerClient(reqOmitted);
            expect(resOmitted.status).toBe(400);
            const dataOmitted = await resOmitted.json();
            expect(dataOmitted.error).toBe('invalid_redirect_uri');
        });

        it('accepts lookalike https redirect URIs under the universal policy', async () => {
            // Task 1.1 (universal https): any https host containing a dot is a
            // valid callback — lookalike hosts are accepted by design so arbitrary
            // remote MCP clients can register their own endpoints.
            mockDb.mcpOAuthClient.create.mockResolvedValue({
                id: 'client-db-2',
                clientId: 'cuid-universal-client',
                clientName: 'Universal Client',
                redirectUris: ['https://attacker.evil.com/callback'],
                grantTypes: ['authorization_code', 'refresh_token'],
                responseTypes: ['code'],
                tokenEndpointAuthMethod: 'none',
            });

            const lookalikeUris = [
                'https://attacker.evil.com/callback',
                'https://claude.ai.evil.com/cb',
                'https://google.com.attacker.com',
            ];

            for (const lookalikeUri of lookalikeUris) {
                const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                    client_name: 'Universal Client',
                    redirect_uris: [lookalikeUri],
                });

                const res = await registerClient(req);
                expect(res.status).toBe(201);
            }
        });

        it('applies the universal https policy via isAllowedMcpRedirectUri', () => {
            // Must allow:
            expect(isAllowedMcpRedirectUri('https://vertexaisearch.cloud.google.com/oauth/callback')).toBe(true);
            expect(isAllowedMcpRedirectUri('https://oauth-redirect.googleusercontent.com/r/project')).toBe(true);
            expect(isAllowedMcpRedirectUri('https://gemini.google.com/oauth')).toBe(true);
            expect(isAllowedMcpRedirectUri('cursor://anyscheme/callback')).toBe(true);
            expect(isAllowedMcpRedirectUri('vscode://vscode.github-authentication/did-authenticate')).toBe(true);
            expect(isAllowedMcpRedirectUri('http://127.0.0.1:8080/callback')).toBe(true);
            expect(isAllowedMcpRedirectUri('http://localhost:3000/callback')).toBe(true);

            // Universal https policy: any https host containing a dot is a valid
            // callback, including lookalike hosts (accepted by design — Task 1.1).
            expect(isAllowedMcpRedirectUri('https://claude.ai.evil.com/cb')).toBe(true);
            expect(isAllowedMcpRedirectUri('https://google.com.attacker.com')).toBe(true);

            // Must reject:
            expect(isAllowedMcpRedirectUri('http://example.com/cb')).toBe(false);
            expect(isAllowedMcpRedirectUri('javascript:alert(1)')).toBe(false);
            expect(isAllowedMcpRedirectUri('https://claude.ai/../evil')).toBe(false);
            expect(isAllowedMcpRedirectUri('https://claude.ai/%2e%2e/evil')).toBe(false);

            // IPv4 and IPv6 literals are rejected for https: redirect URIs.
            expect(isAllowedMcpRedirectUri('https://10.0.0.1/cb')).toBe(false);
            expect(isAllowedMcpRedirectUri('https://192.168.1.1/cb')).toBe(false);
            expect(isAllowedMcpRedirectUri('https://[::1]/cb')).toBe(false);
            expect(isAllowedMcpRedirectUri('https://[2001:db8::1]/cb')).toBe(false);
        });

        it('resolves public origin properly via getPublicOrigin with reverse-proxy headers when env unset', () => {
            const origNextAuth = process.env.NEXTAUTH_URL;
            const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;
            delete process.env.NEXTAUTH_URL;
            delete process.env.NEXT_PUBLIC_APP_URL;

            try {
                const reqForwarded = new Request('http://0.0.0.0:3000/mcp/oauth/authorize', {
                    headers: {
                        'x-forwarded-proto': 'https',
                        'x-forwarded-host': 'runflow.schuelken.uk',
                    },
                });
                expect(getPublicOrigin(reqForwarded)).toBe('https://runflow.schuelken.uk');

                const reqHost = new Request('http://localhost:3000/mcp/oauth/authorize', {
                    headers: {
                        host: 'runflow.schuelken.uk',
                    },
                });
                expect(getPublicOrigin(reqHost)).toBe('https://runflow.schuelken.uk');
            } finally {
                process.env.NEXTAUTH_URL = origNextAuth;
                process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
            }
        });

        it('enforces canonical origin precedence over spoofed host headers (RF-007)', () => {
            process.env.NEXTAUTH_URL = 'https://runflow.schuelken.uk';
            const reqSpoofed = new Request('http://0.0.0.0:3000/mcp/oauth/authorize', {
                headers: {
                    'x-forwarded-proto': 'https',
                    'x-forwarded-host': 'evil-attacker.com',
                    host: 'evil-attacker.com',
                },
            });
            expect(getPublicOrigin(reqSpoofed)).toBe('https://runflow.schuelken.uk');
        });

        it('rejects GET /mcp/oauth/authorize with HTTP 400 invalid_client if client does not exist (RF-001)', async () => {
            mockDb.mcpOAuthClient.findUnique.mockResolvedValue(null);

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp/oauth/authorize?client_id=auto-gemini-client&redirect_uri=https://oauth-redirect.googleusercontent.com/r/project&client_name=Google%20Gemini',
                'GET',
                undefined,
                {
                    'x-forwarded-proto': 'https',
                    'x-forwarded-host': 'runflow.schuelken.uk',
                }
            );

            const res = await authorizeGet(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_client');
            expect(mockDb.mcpOAuthClient.create).not.toHaveBeenCalled();
        });

        it('rejects GET /mcp/oauth/authorize with HTTP 400 invalid_redirect_uri if redirect_uri is not registered (RF-001)', async () => {
            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'gemini-client-1',
                clientName: 'Google Gemini',
                redirectUris: ['https://gemini.google.com/oauth'],
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp/oauth/authorize?client_id=gemini-client-1&redirect_uri=https://oauth-redirect.googleusercontent.com/r/project',
                'GET',
                undefined,
                {
                    'x-forwarded-proto': 'https',
                    'x-forwarded-host': 'runflow.schuelken.uk',
                }
            );

            const res = await authorizeGet(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_redirect_uri');
            expect(mockDb.mcpOAuthClient.update).not.toHaveBeenCalled();
        });

        it('redirects to /mcp/authorize on GET when client exists and redirect_uri is registered (RF-001)', async () => {
            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'claude-client-1',
                clientName: 'Claude',
                redirectUris: ['https://claude.ai/callback'],
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp/oauth/authorize?client_id=claude-client-1&redirect_uri=https://claude.ai/callback',
                'GET'
            );

            const res = await authorizeGet(req);
            expect(res.status).toBe(307);
            expect(res.headers.get('location')).toContain('https://runflow.schuelken.uk/mcp/authorize');
            expect(mockDb.mcpOAuthClient.update).not.toHaveBeenCalled();
        });

        it('rejects GET /mcp/oauth/authorize when redirect_uri fails the universal validator', async () => {
            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'claude-client-1',
                clientName: 'Claude',
                redirectUris: ['https://claude.ai/callback'],
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp/oauth/authorize?client_id=claude-client-1&redirect_uri=http://example.com/cb',
                'GET'
            );

            const res = await authorizeGet(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_redirect_uri');
        });

        it('validates Origin header on POST /mcp/oauth/authorize allowing reverse-proxy public origin', async () => {
            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: false,
                aiSettings: { usageTier: 'tier2' },
            });

            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'cuid-claude-client',
                redirectUris: ['https://claude.ai/api/mcp/callback'],
            });

            // Rejected untrusted origin
            const reqBadOrigin = makeRequest(
                'http://0.0.0.0:3000/mcp/oauth/authorize',
                'POST',
                {
                    client_id: 'cuid-claude-client',
                    redirect_uri: 'https://claude.ai/api/mcp/callback',
                    code_challenge: 'test-challenge',
                },
                {
                    origin: 'https://evil-cross-origin.com',
                }
            );
            const resBadOrigin = await authorizePost(reqBadOrigin);
            expect(resBadOrigin.status).toBe(403);

            // Allowed public origin via x-forwarded headers
            const consentCsrfToken = createConsentCsrfToken({
                userId: 'user-paid-1',
                clientId: 'cuid-claude-client',
                redirectUri: 'https://claude.ai/api/mcp/callback',
                codeChallenge: 'abc-challenge-123',
                state: 'random-state-1',
            });
            mockDb.mcpOAuthCode.create.mockResolvedValue({ id: 'code-1' });

            const reqGoodOrigin = makeRequest(
                'http://0.0.0.0:3000/mcp/oauth/authorize',
                'POST',
                {
                    client_id: 'cuid-claude-client',
                    redirect_uri: 'https://claude.ai/api/mcp/callback',
                    code_challenge: 'abc-challenge-123',
                    state: 'random-state-1',
                    consentCsrfToken,
                },
                {
                    origin: 'https://runflow.schuelken.uk',
                    'x-forwarded-proto': 'https',
                    'x-forwarded-host': 'runflow.schuelken.uk',
                }
            );
            const resGoodOrigin = await authorizePost(reqGoodOrigin);
            expect(resGoodOrigin.status).toBe(200);
        });

        it('rejects POST /mcp/oauth/authorize with HTTP 400 invalid_client if client does not exist (RF-001)', async () => {
            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: false,
                aiSettings: { usageTier: 'tier2' },
            });
            mockDb.mcpOAuthClient.findUnique.mockResolvedValue(null);

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/authorize', 'POST', {
                client_id: 'non-existent-client',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_challenge: 'test-challenge',
            });

            const res = await authorizePost(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_client');
        });

        it('rejects POST /mcp/oauth/authorize with HTTP 400 invalid_redirect_uri if redirect_uri is not registered (RF-001)', async () => {
            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: false,
                aiSettings: { usageTier: 'tier2' },
            });
            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'cuid-claude-client',
                redirectUris: ['https://claude.ai/api/mcp/callback'],
            });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/authorize', 'POST', {
                client_id: 'cuid-claude-client',
                redirect_uri: 'https://evil.com/callback',
                code_challenge: 'test-challenge',
            });

            const res = await authorizePost(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_redirect_uri');
        });

        it('rejects authorization for Free Tier user (none / tier1)', async () => {
            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-free-1',
                isAdmin: false,
                aiSettings: { usageTier: 'tier1' },
            });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/authorize', 'POST', {
                client_id: 'cuid-claude-client',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_challenge: 'test-challenge',
            });

            const res = await authorizePost(req);
            expect(res.status).toBe(403);
            const data = await res.json();
            expect(data.error).toBe('forbidden');
            expect(data.error_description).toContain('Paid Premium');
        });

        it('rejects authorization POST when consentCsrfToken is missing or invalid (HTTP 403)', async () => {
            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: false,
                aiSettings: { usageTier: 'tier2' },
            });

            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'cuid-claude-client',
                redirectUris: ['https://claude.ai/api/mcp/callback'],
            });

            // Missing token
            const reqMissing = makeRequest('https://runflow.schuelken.uk/mcp/oauth/authorize', 'POST', {
                client_id: 'cuid-claude-client',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_challenge: 'abc-challenge-123',
                state: 'random-state-1',
            });
            const resMissing = await authorizePost(reqMissing);
            expect(resMissing.status).toBe(403);
            const dataMissing = await resMissing.json();
            expect(dataMissing.error_description).toContain('consent CSRF token');

            // Forged/invalid token
            const reqForged = makeRequest('https://runflow.schuelken.uk/mcp/oauth/authorize', 'POST', {
                client_id: 'cuid-claude-client',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_challenge: 'abc-challenge-123',
                state: 'random-state-1',
                consentCsrfToken: `${Date.now() + 60000}.bad-signature-deadbeef`,
            });
            const resForged = await authorizePost(reqForged);
            expect(resForged.status).toBe(403);
        });

        it('issues authorization code for Paid Premium user with valid consentCsrfToken', async () => {
            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: false,
                aiSettings: { usageTier: 'tier2' },
            });

            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'cuid-claude-client',
                redirectUris: ['https://claude.ai/api/mcp/callback'],
            });

            mockDb.mcpOAuthCode.create.mockResolvedValue({ id: 'code-1' });

            const consentCsrfToken = createConsentCsrfToken({
                userId: 'user-paid-1',
                clientId: 'cuid-claude-client',
                redirectUri: 'https://claude.ai/api/mcp/callback',
                codeChallenge: 'abc-challenge-123',
                state: 'random-state-1',
            });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/authorize', 'POST', {
                client_id: 'cuid-claude-client',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_challenge: 'abc-challenge-123',
                state: 'random-state-1',
                consentCsrfToken,
            });

            const res = await authorizePost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.redirect_uri).toContain('https://claude.ai/api/mcp/callback?code=rf_code_');
            expect(data.redirect_uri).toContain('state=random-state-1');
            expect(mockDb.mcpOAuthCode.create).toHaveBeenCalledTimes(1);
        });

        it('exchanges code for tokens using PKCE S256 verification and atomic single-use claim', async () => {
            const codeVerifier = 'high-entropy-pkce-verifier-string-1234567890';
            const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

            mockDb.mcpOAuthCode.updateMany.mockResolvedValue({ count: 1 });
            mockDb.mcpOAuthCode.findUnique.mockResolvedValue({
                id: 'code-row-1',
                clientId: 'cuid-claude-client',
                userId: 'user-paid-1',
                redirectUri: 'https://claude.ai/api/mcp/callback',
                codeChallenge,
                codeChallengeMethod: 'S256',
                scope: 'mcp:full',
                expiresAt: new Date(Date.now() + 60000),
                usedAt: null,
                user: {
                    id: 'user-paid-1',
                    isAdmin: false,
                    aiSettings: { usageTier: 'tier3' },
                },
            });

            mockDb.mcpOAuthToken.create.mockResolvedValue({ id: 'token-row-1' });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/token', 'POST', {
                grant_type: 'authorization_code',
                client_id: 'cuid-claude-client',
                code: 'rf_code_abc',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_verifier: codeVerifier,
            });

            const res = await tokenPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.access_token).toMatch(/^rf_mcp_/);
            expect(data.refresh_token).toMatch(/^rf_mcpr_/);
            expect(data.token_type).toBe('Bearer');
            expect(data.expires_in).toBe(30 * 86400);
            expect(mockDb.mcpOAuthCode.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({ data: expect.objectContaining({ usedAt: expect.any(Date) }) })
            );
        });

        it('rejects replayed authorization_code on token POST when updateMany returns count 0', async () => {
            mockDb.mcpOAuthCode.updateMany.mockResolvedValue({ count: 0 });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/token', 'POST', {
                grant_type: 'authorization_code',
                client_id: 'cuid-claude-client',
                code: 'rf_code_replayed',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_verifier: 'high-entropy-pkce-verifier-string-1234567890',
            });

            const res = await tokenPost(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_grant');
            expect(data.error_description).toContain('already used');
            expect(mockDb.mcpOAuthToken.create).not.toHaveBeenCalled();
        });

        it('rejects token exchange when PKCE verifier is invalid', async () => {
            mockDb.mcpOAuthCode.updateMany.mockResolvedValue({ count: 1 });
            mockDb.mcpOAuthCode.findUnique.mockResolvedValue({
                id: 'code-row-2',
                clientId: 'cuid-claude-client',
                userId: 'user-paid-1',
                redirectUri: 'https://claude.ai/api/mcp/callback',
                codeChallenge: 'expected-correct-challenge',
                expiresAt: new Date(Date.now() + 60000),
                usedAt: null,
                user: { id: 'user-paid-1', isAdmin: true, aiSettings: { usageTier: 'tier3' } },
            });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/token', 'POST', {
                grant_type: 'authorization_code',
                client_id: 'cuid-claude-client',
                code: 'rf_code_abc',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_verifier: 'wrong-verifier-1234567890123456789012345678901234567890',
            });

            const res = await tokenPost(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_grant');
        });

        it('exchanges refresh_token for new token pair and atomically revokes old token', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-old-1',
                clientId: 'cuid-claude-client',
                userId: 'user-paid-1',
                scope: 'mcp:full',
                revokedAt: null,
                refreshExpiresAt: new Date(Date.now() + 86400000),
                user: { id: 'user-paid-1', isAdmin: false, aiSettings: { usageTier: 'tier3' } },
            });
            mockDb.mcpOAuthToken.updateMany.mockResolvedValue({ count: 1 });
            mockDb.mcpOAuthToken.create.mockResolvedValue({ id: 'tok-new-1' });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/token', 'POST', {
                grant_type: 'refresh_token',
                client_id: 'cuid-claude-client',
                refresh_token: 'rf_mcpr_oldtoken123456789012345678901234567890',
            });

            const res = await tokenPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.access_token).toMatch(/^rf_mcp_/);
            expect(data.refresh_token).toMatch(/^rf_mcpr_/);
            expect(mockDb.mcpOAuthToken.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'tok-old-1', revokedAt: null },
                    data: expect.objectContaining({ revokedAt: expect.any(Date) }),
                })
            );
        });

        it('rejects replayed refresh_token when atomic revocation returns count 0', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-old-2',
                clientId: 'cuid-claude-client',
                userId: 'user-paid-1',
                scope: 'mcp:full',
                revokedAt: null,
                refreshExpiresAt: new Date(Date.now() + 86400000),
                user: { id: 'user-paid-1', isAdmin: false, aiSettings: { usageTier: 'tier3' } },
            });
            mockDb.mcpOAuthToken.updateMany.mockResolvedValue({ count: 0 });

            const req = makeRequest('https://runflow.schuelken.uk/mcp/oauth/token', 'POST', {
                grant_type: 'refresh_token',
                client_id: 'cuid-claude-client',
                refresh_token: 'rf_mcpr_replayed123456789012345678901234567890',
            });

            const res = await tokenPost(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('invalid_grant');
            expect(data.error_description).toContain('already used or revoked');
        });
    });

    describe('3. Dual Authentication (OAuth & API Key) & Paid Gate on /mcp', () => {
        it('authenticates via OAuth Bearer token (rf_mcp_...)', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-1',
                userId: 'user-paid-1',
                clientId: 'cuid-claude-client',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: {
                    id: 'user-paid-1',
                    name: 'Pro Athlete',
                    email: 'pro@test.com',
                    isAdmin: false,
                    aiSettings: { usageTier: 'tier2', aiEnabled: true },
                },
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                { jsonrpc: '2.0', id: 10, method: 'tools/list' },
                { Authorization: 'Bearer rf_mcp_0123456789abcdef0123456789abcdef' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.tools).toBeDefined();
            expect(data.result.tools.length).toBe(36);
            expect(data.result.tools).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    name: 'get_season_overview',
                    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
                }),
                expect.objectContaining({
                    name: 'get_plan_compliance',
                    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
                }),
                expect.objectContaining({
                    name: 'swap_workouts',
                    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
                }),
                ...['import_plan_workouts_batch', 'restore_plan_snapshot', 'save_weekly_coaching_summary'].map(name =>
                    expect.objectContaining({
                        name,
                        annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true },
                    }),
                ),
                expect.objectContaining({
                    name: 'preview_plan_change',
                    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
                }),
                expect.objectContaining({
                    name: 'apply_plan_change',
                    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true },
                }),
                expect.objectContaining({
                    name: 'undo_plan_change',
                    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true },
                }),
            ]));
        });

        it('authenticates via personal API Key (rf_...)', async () => {
            mockDb.apiKey.findFirst.mockResolvedValue({
                id: 'key-1',
                userId: 'user-paid-1',
                expiresAt: new Date(Date.now() + 86400000),
                user: { id: 'user-paid-1', name: 'Pro Athlete', email: 'pro@test.com' },
            });

            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: true,
                aiSettings: { usageTier: 'tier3', aiEnabled: true },
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                { jsonrpc: '2.0', id: 11, method: 'ping' },
                { Authorization: 'Bearer rf_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result).toEqual({});
        });

        it('rejects external API keys (rf_*) on write tools with HTTP 403 and JSON-RPC -32003 (RF-002)', async () => {
            mockDb.apiKey.findFirst.mockResolvedValue({
                id: 'key-1',
                userId: 'user-paid-1',
                expiresAt: new Date(Date.now() + 86400000),
                user: { id: 'user-paid-1', name: 'Pro Athlete', email: 'pro@test.com' },
            });

            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: true,
                aiSettings: { usageTier: 'tier3', aiEnabled: true },
            });

            const writeTools = [
                'log_workout_completion',
                'modify_workout',
                'create_training_plan',
                'delete_workout',
                'recalibrate_thresholds',
                'save_coaching_summary',
            ];

            for (const toolName of writeTools) {
                const req = makeRequest(
                    'https://runflow.schuelken.uk/mcp',
                    'POST',
                    {
                        jsonrpc: '2.0',
                        id: 99,
                        method: 'tools/call',
                        params: {
                            name: toolName,
                            arguments: {},
                        },
                    },
                    { Authorization: 'Bearer rf_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }
                );

                const res = await mcpPost(req);
                expect(res.status).toBe(403);
                const data = await res.json();
                expect(data.error.code).toBe(-32003);
                expect(data.error.message).toBe('External API keys (rf_*) are read-only; authorize via MCP OAuth 2.1 for write tools');
            }
        });

        it('permits read-only tools via external API keys (rf_*) (RF-002)', async () => {
            mockDb.apiKey.findFirst.mockResolvedValue({
                id: 'key-1',
                userId: 'user-paid-1',
                expiresAt: new Date(Date.now() + 86400000),
                user: { id: 'user-paid-1', name: 'Pro Athlete', email: 'pro@test.com' },
            });

            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: true,
                vdot: 52,
                trainingPaces: {},
                aiSettings: { usageTier: 'tier3', aiEnabled: true },
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 100,
                    method: 'tools/call',
                    params: {
                        name: 'get_athlete_profile',
                        arguments: {},
                    },
                },
                { Authorization: 'Bearer rf_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result).toBeDefined();
            expect(data.error).toBeUndefined();
        });

        it('returns JSON-RPC error -32002 if user downgraded to free tier', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-2',
                userId: 'user-downgraded',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: {
                    id: 'user-downgraded',
                    isAdmin: false,
                    aiSettings: { usageTier: 'none', aiEnabled: false },
                },
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                { jsonrpc: '2.0', id: 12, method: 'tools/list' },
                { Authorization: 'Bearer rf_mcp_downgraded' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(403);
            const data = await res.json();
            expect(data.error.code).toBe(-32002);
            expect(data.error.message).toContain('active Paid Premium account');
        });
    });

    describe('get_plan_compliance', () => {
        it('scopes goal and activity lookups to the caller and returns coverage metadata', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-1',
                userId: 'user-paid-1',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: { id: 'user-paid-1', isAdmin: true, aiSettings: { usageTier: 'tier3' } },
            });
            mockDb.goal.findFirst.mockResolvedValue({ id: 'goal-1' });
            mockDb.workout.findMany.mockResolvedValue([{
                id: 'workout-1',
                scheduledDate: new Date(),
                sport: 'RUN',
                isCompleted: true,
                linkedActivityId: 'activity-1',
                targetDuration: 1200,
                targetDistance: 4000,
                plannedTss: 30,
            }]);
            mockDb.activity.findMany.mockResolvedValue([{
                id: 'activity-1', type: 'RUN', movingTime: 1200, distance: 4000, runningTss: null,
            }]);

            const response = await mcpPost(makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 21,
                    method: 'tools/call',
                    params: { name: 'get_plan_compliance', arguments: { goalId: 'goal-1' } },
                },
                { Authorization: 'Bearer rf_mcp_pro' },
            ));

            expect(mockDb.goal.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: { userId: 'user-paid-1', id: 'goal-1', deletedAt: null },
            }));
            expect(mockDb.workout.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ goalId: 'goal-1' }),
            }));
            expect(mockDb.activity.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { userId: 'user-paid-1', id: { in: ['activity-1'] } },
            }));
            expect((await response.json()).result.structuredContent).toMatchObject({
                goalId: 'goal-1',
                window: { days: 14 },
                coverageStatus: 'PARTIAL',
                plannedCount: 1,
                results: [{ workoutId: 'workout-1', status: 'ON_TARGET', tssPct: null }],
            });
        });
    });

    describe('4. Tools: Strava Scrubbing Compliance (get_recent_activities)', () => {
        it('strictly scrubs Strava-synced activities and attaches compliance notice', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-1',
                userId: 'user-paid-1',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: {
                    id: 'user-paid-1',
                    isAdmin: true,
                    aiSettings: { usageTier: 'tier3' },
                },
            });

            mockDb.activity.findMany.mockResolvedValue([
                {
                    id: 'act-strava-1',
                    stravaId: BigInt(9876543210),
                    type: 'RUN',
                    name: 'Morning Secret Strava Run',
                    description: 'Running with GPS stream details',
                    startDate: new Date('2026-10-10T08:00:00Z'),
                    distance: 10000,
                    movingTime: 3000,
                    elapsedTime: 3100,
                    averageHr: 155,
                    runningTss: 65,
                    npWatts: null,
                    rawJson: { sensitive: 'gps-points' },
                    streams: [{ type: 'latlng', data: [[0, 0]] }],
                },
                {
                    id: 'act-manual-2',
                    stravaId: null,
                    type: 'RUN',
                    name: 'Treadmill Easy 5K',
                    description: 'Indoor manual workout',
                    startDate: new Date('2026-10-09T08:00:00Z'),
                    distance: 5000,
                    movingTime: 1500,
                    elapsedTime: 1500,
                    averageHr: 140,
                    runningTss: 30,
                },
            ]);

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 20,
                    method: 'tools/call',
                    params: {
                        name: 'get_recent_activities',
                        arguments: { days: 14 },
                    },
                },
                { Authorization: 'Bearer rf_mcp_pro' }
            );

            mockDb.user.findUnique.mockResolvedValue({ ftpWatts: 305 });

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            const payload = data.result.structuredContent;

            expect(payload).toBeDefined();
            expect(Array.isArray(payload)).toBe(false);
            expect(payload.count).toBe(2);
            const activities = payload.activities;
            expect(activities).toHaveLength(2);

            // Strava activity: name, description, rawJson, streams must be omitted
            const stravaAct = activities[0];
            expect(stravaAct.id).toBe('act-strava-1');
            expect(stravaAct.name).toBeUndefined();
            expect(stravaAct.description).toBeUndefined();
            expect(stravaAct.rawJson).toBeUndefined();
            expect(stravaAct.streams).toBeUndefined();
            expect(stravaAct.distance).toBe(10000);
            expect(stravaAct.runningTss).toBe(65);
            expect(stravaAct.stravaComplianceNotice).toContain('Activity title, description, and raw GPS/sensor streams are omitted');

            // Non-Strava manual activity: retains name and description
            const manualAct = activities[1];
            expect(manualAct.id).toBe('act-manual-2');
            expect(manualAct.name).toBe('Treadmill Easy 5K');
            expect(manualAct.description).toBe('Indoor manual workout');
            expect(manualAct.stravaComplianceNotice).toBeUndefined();
        });

        it('does not fabricate running targetDistance on BIKE or STRENGTH workouts and preserves locked plannedTss on recalibrate_thresholds', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-1',
                userId: 'user-paid-1',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: { id: 'user-paid-1', isAdmin: true, aiSettings: { usageTier: 'tier3' } },
            });

            mockDb.goal.findFirst.mockResolvedValue({
                id: 'goal-bike-1',
                userId: 'user-paid-1',
                currentVdot: 42.5,
                ftpAtCreation: 305,
            });
            mockDb.user.findUnique.mockResolvedValue({ ftpWatts: 305 });
            mockDb.planSnapshot.create.mockResolvedValue({ id: 'snap-batch-1' });
            mockDb.workout.create.mockImplementation(async ({ data }: any) => ({
                id: `w-${data.sport.toLowerCase()}`,
                ...data,
            }));
            mockDb.goal.findUnique.mockResolvedValue({
                id: 'goal-bike-1',
                userId: 'user-paid-1',
                workouts: [],
            });

            mockDb.workout.findMany.mockResolvedValue([]);

            const batchReq = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 210,
                    method: 'tools/call',
                    params: {
                        name: 'import_plan_workouts_batch',
                        arguments: {
                            goalId: 'goal-bike-1',
                            workouts: [
                                {
                                    scheduledDate: '2027-06-10',
                                    workoutType: 'RIDE_INTERVALS',
                                    sport: 'BIKE',
                                    targetDurationMinutes: 60,
                                    targetFtpPercent: 88,
                                    plannedTss: 68,
                                    description: '3x12m Over-Unders (2m @ 95% FTP / 1m @ 105% FTP) with 4m recovery',
                                },
                                {
                                    scheduledDate: '2027-06-11',
                                    workoutType: 'STRENGTH',
                                    targetDurationMinutes: 45,
                                    plannedTss: 40,
                                    description: 'Lower Body Gym Strength',
                                },
                            ],
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_pro' }
            );

            const batchRes = await mcpPost(batchReq);
            const batchData = await batchRes.json();
            const result = batchData.result.structuredContent;

            expect(result.success).toBe(true);
            expect(result.importedCount).toBe(2);
            expect(result.importedWorkoutIds).toHaveLength(2);
            expect(result.importedWorkoutIds[0].sport).toBe('BIKE');
            expect(result.importedWorkoutIds[0].plannedTss).toBe(68);
            expect(result.importedWorkoutIds[1].sport).toBe('STRENGTH');
            expect(result.importedWorkoutIds[1].plannedTss).toBe(40);

            // Verify targetDistance was NOT fabricated for BIKE or STRENGTH
            const createdBikeArg = mockDb.workout.create.mock.calls[0][0].data;
            const createdStrengthArg = mockDb.workout.create.mock.calls[1][0].data;
            expect(createdBikeArg.targetDistance).toBeNull();
            expect(createdStrengthArg.targetDistance).toBeNull();
            expect(createdStrengthArg.sport).toBe('STRENGTH');
            expect(createdBikeArg.structuredSteps.lockedPlannedTss).toBe(68);
        });
    });

    describe('5. Mutation Tools, Snapshots & Safety Advisory Engine', () => {
        beforeEach(() => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-1',
                userId: 'user-paid-1',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: {
                    id: 'user-paid-1',
                    isAdmin: true,
                    aiSettings: { usageTier: 'tier3' },
                },
            });
        });

        it.each([
            ['mark_workout_status', { workoutId: 'w-1', isCompleted: true }],
            ['mark_workouts_status_batch', { items: [{ workoutId: 'w-1', isCompleted: true }] }],
        ])('%s completes with advice and no pace recalculation', async (name, args) => {
            const goal = { id: 'goal-1', userId: 'user-paid-1', workouts: [] };
            const workout = { id: 'w-1', goalId: goal.id, goal, scheduledDate: new Date('2026-12-05') };
            mockDb.goal.findUnique.mockResolvedValue(goal);
            mockDb.goal.findFirst.mockResolvedValue(goal);
            mockDb.workout.findUnique.mockResolvedValue(workout);
            mockDb.workout.findMany.mockResolvedValue([workout]);
            mockDb.workout.update.mockResolvedValue({ ...workout, isCompleted: true });
            mockDb.planSnapshot.create.mockResolvedValue({ id: 'snap-completion' });

            const response = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                jsonrpc: '2.0',
                id: 29,
                method: 'tools/call',
                params: { name, arguments: args },
            }, { Authorization: 'Bearer rf_mcp_pro' }));

            expect((await response.json()).result.structuredContent).toMatchObject({
                success: true,
                adaptationResult: { adapted: false, available: true, reason: expect.any(String) },
            });
            expect(mockDb.workout.update).toHaveBeenCalledTimes(1);
            expect(recalculateWorkoutPaces).not.toHaveBeenCalled();
        });

        it('create_structured_workout creates snapshot and returns safetyAdvisory', async () => {
            mockDb.goal.findFirst.mockResolvedValue({
                id: 'goal-1',
                userId: 'user-paid-1',
                ftpAtCreation: 250,
                workouts: [],
            });

            mockDb.workout.create.mockResolvedValue({
                id: 'w-new-1',
                goalId: 'goal-1',
                scheduledDate: new Date('2026-11-01T07:00:00Z'),
                workoutType: 'INTERVALS',
                description: '5x1000m VO2max intervals',
                plannedTss: 75,
            });

            mockDb.goal.findUnique.mockResolvedValue({
                id: 'goal-1',
                userId: 'user-paid-1',
                workouts: [
                    {
                        scheduledDate: new Date('2026-11-01T07:00:00Z'),
                        workoutType: 'INTERVALS',
                        targetDistance: 8000,
                        plannedTss: 75,
                    },
                ],
            });

            mockDb.planSnapshot.create.mockResolvedValue({ id: 'snap-1' });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 30,
                    method: 'tools/call',
                    params: {
                        name: 'create_structured_workout',
                        arguments: {
                            goalId: 'goal-1',
                            scheduledDate: '2026-11-01',
                            workoutType: 'INTERVALS',
                            description: '5x1000m VO2max intervals',
                            targetDistance: 8000,
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_pro' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.structuredContent.success).toBe(true);
            expect(data.result.structuredContent.workout).toBeDefined();
            expect(data.result.structuredContent.safetyAdvisory).toBeDefined();
            expect(mockDb.planSnapshot.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        goalId: 'goal-1',
                        operation: 'ai_mcp_mutation',
                    }),
                })
            );
        });

        it('evaluates consecutive_hard_days in safety engine', async () => {
            mockDb.goal.findUnique.mockResolvedValue({
                id: 'goal-safety',
                userId: 'user-paid-1',
                workouts: [
                    {
                        scheduledDate: new Date('2026-11-05T08:00:00Z'),
                        workoutType: 'INTERVALS',
                        targetDistance: 10000,
                        plannedTss: 80,
                    },
                    {
                        scheduledDate: new Date('2026-11-06T08:00:00Z'),
                        workoutType: 'TEMPO',
                        targetDistance: 12000,
                        plannedTss: 85,
                    },
                ],
            });

            const advisories = await evaluatePlanSafety('goal-safety', mockDb);
            expect(advisories.some((a) => a.rule === 'consecutive_hard_days')).toBe(true);
            const hardDayAdv = advisories.find((a) => a.rule === 'consecutive_hard_days');
            expect(hardDayAdv?.level).toBe('critical');
            expect(hardDayAdv?.message).toContain('Consecutive hard workout days');
        });

        it('evaluates long_run_cap (>35% of weekly running distance) in safety engine', async () => {
            mockDb.goal.findUnique.mockResolvedValue({
                id: 'goal-safety-longrun',
                userId: 'user-paid-1',
                workouts: [
                    {
                        scheduledDate: new Date('2026-11-02T08:00:00Z'), // Monday
                        workoutType: 'EASY',
                        sport: 'RUN',
                        targetDistance: 5000,
                        plannedTss: 30,
                    },
                    {
                        scheduledDate: new Date('2026-11-08T08:00:00Z'), // Sunday
                        workoutType: 'LONG_RUN',
                        sport: 'RUN',
                        targetDistance: 25000, // 25km / 30km total = 83% > 35%
                        plannedTss: 160,
                    },
                ],
            });

            const advisories = await evaluatePlanSafety('goal-safety-longrun', mockDb);
            expect(advisories.some((a) => a.rule === 'long_run_cap')).toBe(true);
            const longRunAdv = advisories.find((a) => a.rule === 'long_run_cap');
            expect(longRunAdv?.level).toBe('warning');
            expect(longRunAdv?.message).toContain('exceeding the 35% recommended threshold');
        });

        it('recalibrate_thresholds updates profile and triggers recalculateWorkoutPaces', async () => {
            mockDb.user.update.mockResolvedValue({ manualVdot: 52.5, autoEstimateVdot: false, thresholdHeartRate: 168 });
            mockDb.activity.findMany.mockResolvedValue([]);
            mockDb.goal.findFirst.mockResolvedValue({
                id: 'goal-active',
                userId: 'user-paid-1',
                currentVdot: 48,
            });
            mockDb.workout.findMany.mockImplementation(async ({ where }: { where: { sport?: string } }) =>
                where.sport === 'BIKE'
                    ? [{ id: 'future-bike', plannedTss: 68, structuredSteps: { lockedPlannedTss: 68 }, targetFtpPercent: 80 }]
                    : [],
            );
            mockDb.workout.updateMany.mockResolvedValue({ count: 1 });
            mockDb.planSnapshot.create.mockResolvedValue({ id: 'snap-recal' });
            mockDb.goal.findUnique.mockResolvedValue({ id: 'goal-active', userId: 'user-paid-1', workouts: [] });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 35,
                    method: 'tools/call',
                    params: {
                        name: 'recalibrate_thresholds',
                        arguments: {
                            vdot: 52.5,
                            ftpWatts: 275,
                            thresholdHeartRate: 168,
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_pro' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.structuredContent.success).toBe(true);
            expect(data.result.structuredContent).toMatchObject({
                vdot: 52.5,
                effectiveVdot: 52.5,
                vdotSource: 'MANUAL',
                manualVdot: 52.5,
                autoEstimateVdot: false,
                updatedRunWorkoutsCount: 4,
                skippedRunWorkoutsCount: 0,
            });
            expect(data.result.structuredContent.paces.threshold.secondsPerKm).toBeGreaterThan(0);
            expect(recalculateWorkoutPaces).toHaveBeenCalledWith(
                'goal-active', 52.5, expect.objectContaining({ thresholdHeartRate: 168 }), mockDb, expect.any(Date),
            );
            expect(mockDb.workout.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'future-bike', goalId: 'goal-active', sport: 'BIKE',
                    isCompleted: false, scheduledDate: { gte: expect.any(Date) },
                },
                data: { plannedTss: 68, targetPowerWatts: 220 },
            });
            expect(data.result.structuredContent.preservedTssCount).toBe(1);
            expect(mockDb.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        manualVdot: 52.5,
                        autoEstimateVdot: false,
                        ftpWatts: 275,
                        thresholdHeartRate: 168,
                    }),
                })
            );
        });

        it('round-trips manual VDOT, auto reset and goal fallback across both read tools', async () => {
            const profile = { id: 'user-paid-1', manualVdot: null, autoEstimateVdot: true, vdotCorrectionFactor: 1.15 };
            mockDb.user.update.mockImplementation(async ({ data }: any) => Object.assign(profile, data));
            mockDb.user.findUnique.mockResolvedValue(profile);
            mockDb.goal.findFirst.mockResolvedValue({ id: 'goal-active', currentVdot: 46.5 });
            mockDb.goal.findUnique.mockResolvedValue({ id: 'goal-active', userId: 'user-paid-1', workouts: [] });
            const run = { type: 'RUN', distance: 5000, movingTime: 1800, startDate: new Date(Date.now() - 70 * 86400000) };
            mockDb.activity.findMany.mockImplementation(async ({ take }: any) => take ? [] : [run]);
            async function call(name: string, args = {}) {
                const response = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                    jsonrpc: '2.0', id: 36, method: 'tools/call', params: { name, arguments: args },
                }, { Authorization: 'Bearer rf_mcp_pro' }));
                const body = await response.json();
                expect(body.error).toBeUndefined();
                return body.result.structuredContent;
            }
            async function verify(vdot: number, vdotSource: string, autoEstimatedVdot: number | null) {
                const athlete = (await call('get_athlete_profile')).running;
                const report = await call('get_running_analytics', { days: 7 });
                const expected = {
                    vdot, effectiveVdot: vdot, vdotSource, autoEstimatedVdot,
                    manualVdot: 52.5, autoEstimateVdot: vdotSource !== 'MANUAL',
                    vdotCorrectionFactor: profile.vdotCorrectionFactor,
                };
                expect(athlete).toMatchObject(expected);
                expect(report.vdot).toMatchObject(expected);
                expect(report.vdot.trainingPaces.threshold).toBe(athlete.paces.threshold.secondsPerKm);
                expect(report.summary.totalRuns).toBe(0);
            }
            await call('recalibrate_thresholds', { vdot: 52.5 });
            await verify(52.5, 'MANUAL', 35.4);
            await call('recalibrate_thresholds', { autoEstimateVdot: true });
            await verify(35.4, 'AUTO_BEST_EFFORT', 35.4);
            mockDb.activity.findMany.mockResolvedValue([]);
            await verify(46.5, 'GOAL_FALLBACK', null);
            await call('recalibrate_thresholds', { vdot: 52.5, autoEstimateVdot: true, vdotCorrectionFactor: 1 });
            expect(profile.vdotCorrectionFactor).toBe(1);
            await verify(46.5, 'GOAL_FALLBACK', null);
        });

        it('recalibrate_thresholds supports vdot: null clear, recalculatePaces: false, and returns resolved VDOT/paces without an active goal', async () => {
            const profile: Record<string, any> = {
                id: 'user-paid-1',
                manualVdot: 52.5,
                autoEstimateVdot: false,
                vdotCorrectionFactor: 1.0,
            };
            mockDb.user.update.mockImplementation(async ({ data }: any) => Object.assign(profile, data));
            mockDb.user.findUnique.mockResolvedValue(profile);
            mockDb.goal.findFirst.mockResolvedValue({ id: 'goal-active', currentVdot: 47.0 });
            mockDb.goal.findUnique.mockResolvedValue({ id: 'goal-active', userId: 'user-paid-1', workouts: [] });
            mockDb.activity.findMany.mockResolvedValue([]);

            async function call(name: string, args = {}) {
                const response = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                    jsonrpc: '2.0', id: 37, method: 'tools/call', params: { name, arguments: args },
                }, { Authorization: 'Bearer rf_mcp_pro' }));
                return response.json();
            }

            // 1. recalculatePaces: false skips snapshot and recalculateWorkoutPaces, still returning canonical VDOT & paces
            const noRecalcBody = await call('recalibrate_thresholds', { vdot: 54.0, recalculatePaces: false });
            expect(noRecalcBody.error).toBeUndefined();
            const noRecalc = noRecalcBody.result.structuredContent;
            const athleteAfterManual = (await call('get_athlete_profile')).result.structuredContent.running;
            expect(noRecalc).toMatchObject({
                success: true,
                vdot: 54.0,
                effectiveVdot: 54.0,
                vdotSource: 'MANUAL',
                manualVdot: 54.0,
                autoEstimateVdot: false,
                vdotCorrectionFactor: 1.0,
                autoEstimatedVdot: null,
                rawBestEffortVdot: 0,
                updatedRunWorkoutsCount: 0,
                skippedRunWorkoutsCount: 0,
                safetyAdvisory: [],
            });
            expect(noRecalc.paces).toEqual(athleteAfterManual.paces);
            expect(recalculateWorkoutPaces).not.toHaveBeenCalled();
            expect(mockDb.planSnapshot.create).not.toHaveBeenCalled();

            // 2. vdot: null clears manualVdot and defaults autoEstimateVdot: true even when there is no active goal
            mockDb.goal.findFirst.mockResolvedValue(null);
            const clearedBody = await call('recalibrate_thresholds', { vdot: null });
            expect(clearedBody.error).toBeUndefined();
            const cleared = clearedBody.result.structuredContent;
            const athleteAfterClear = (await call('get_athlete_profile')).result.structuredContent.running;
            expect(cleared).toMatchObject({
                success: true,
                vdot: 45,
                effectiveVdot: 45,
                vdotSource: 'GOAL_FALLBACK',
                manualVdot: null,
                autoEstimateVdot: true,
                updatedRunWorkoutsCount: 0,
                skippedRunWorkoutsCount: 0,
            });
            expect(cleared.paces).toEqual(athleteAfterClear.paces);

            // 3. vdot: null with explicit autoEstimateVdot: false is rejected
            const invalidBody = await call('recalibrate_thresholds', { vdot: null, autoEstimateVdot: false });
            expect(invalidBody.result.isError).toBe(true);
            expect(invalidBody.result.content[0].text).toContain('Provide a VDOT');
        });

        it('save_weekly_coaching_summary writes snapshot isolated with coaching_summary operation', async () => {
            mockDb.goal.findFirst.mockResolvedValue({ id: 'goal-active', userId: 'user-paid-1' });
            mockDb.planSnapshot.create.mockResolvedValue({ id: 'snap-coach-1' });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 36,
                    method: 'tools/call',
                    params: {
                        name: 'save_weekly_coaching_summary',
                        arguments: {
                            weekNumber: 4,
                            startDate: '2026-11-02',
                            summary: 'Great build week. Volume reached 65km with solid threshold execution.',
                            actionItems: ['Focus on recovery sleep', 'Hydrate well before Saturday long run'],
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_pro' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.structuredContent.operation).toBe('coaching_summary');
            expect(mockDb.planSnapshot.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        operation: 'coaching_summary',
                    }),
                })
            );
        });
    });

    describe('6. Security & Tenant Isolation on Mutation Tools', () => {
        beforeEach(() => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-attacker-1',
                userId: 'user-attacker',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: {
                    id: 'user-attacker',
                    isAdmin: false,
                    aiSettings: { usageTier: 'tier3' },
                },
            });
        });

        it('rejects modify_workout when workout belongs to another user (victim)', async () => {
            mockDb.workout.findUnique.mockResolvedValue({
                id: 'w-victim-1',
                goalId: 'goal-victim',
                goal: { userId: 'victim-user-id', ftpAtCreation: 250 },
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 101,
                    method: 'tools/call',
                    params: {
                        name: 'modify_workout',
                        arguments: {
                            workoutId: 'w-victim-1',
                            description: 'Malicious modification',
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_attacker' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.isError).toBe(true);
            expect(data.result.content[0].text).toContain('Workout not found or access denied');
            expect(mockDb.workout.update).not.toHaveBeenCalled();
        });

        it('rejects swap_workouts when either workout belongs to another user', async () => {
            mockDb.workout.findUnique
                .mockResolvedValueOnce({
                    id: 'w-attacker-1',
                    goalId: 'goal-attacker',
                    goal: { userId: 'user-attacker' },
                })
                .mockResolvedValueOnce({
                    id: 'w-victim-2',
                    goalId: 'goal-victim',
                    goal: { userId: 'victim-user-id' },
                });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 102,
                    method: 'tools/call',
                    params: {
                        name: 'swap_workouts',
                        arguments: {
                            workoutIdA: 'w-attacker-1',
                            workoutIdB: 'w-victim-2',
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_attacker' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.isError).toBe(true);
            expect(data.result.content[0].text).toContain('Workouts not found or access denied');
            expect(mockDb.$transaction).not.toHaveBeenCalled();
        });

        it('rejects delete_workout when workout belongs to another user', async () => {
            mockDb.workout.findUnique.mockResolvedValue({
                id: 'w-victim-1',
                goalId: 'goal-victim',
                goal: { userId: 'victim-user-id' },
            });

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 103,
                    method: 'tools/call',
                    params: {
                        name: 'delete_workout',
                        arguments: {
                            workoutId: 'w-victim-1',
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_attacker' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.isError).toBe(true);
            expect(data.result.content[0].text).toContain('Workout not found or access denied');
            expect(mockDb.workout.delete).not.toHaveBeenCalled();
        });

        it('rejects mark_workout_status when linkedActivityId belongs to another user', async () => {
            mockDb.workout.findUnique.mockResolvedValue({
                id: 'w-attacker-1',
                goalId: 'goal-attacker',
                goal: { userId: 'user-attacker' },
            });
            mockDb.activity.findFirst.mockResolvedValue(null); // Activity not found for user-attacker

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 104,
                    method: 'tools/call',
                    params: {
                        name: 'mark_workout_status',
                        arguments: {
                            workoutId: 'w-attacker-1',
                            isCompleted: true,
                            linkedActivityId: 'act-victim-secret',
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_attacker' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.isError).toBe(true);
            expect(data.result.content[0].text).toContain('Linked activity not found or access denied');
            expect(mockDb.workout.update).not.toHaveBeenCalled();
        });

        it('strips null keys from workout objects when get_training_plan is called with includeAllWorkouts: true (Polish 1)', async () => {
            mockDb.goal.findFirst.mockResolvedValue({
                id: 'goal-compact-1',
                userId: 'user-attacker',
                name: 'MyWhoosh Plan',
                sport: 'TRIATHLON',
                currentVdot: 42.5,
                ftpAtCreation: 305,
                isActive: true,
            });
            mockDb.workout.findMany.mockResolvedValue([
                {
                    id: 'w-compact-1',
                    scheduledDate: new Date('2026-10-23T00:00:00.000Z'),
                    workoutType: 'RIDE_INTERVALS',
                    sport: 'BIKE',
                    phase: 'BASE',
                    order: 0,
                    description: 'Torque Changers #1',
                    customName: 'Torque Changers #1',
                    notes: null,
                    targetDistance: null,
                    targetDuration: 3600,
                    targetPace: null,
                    targetPaceMinSecondsPerKm: null,
                    targetPaceMaxSecondsPerKm: null,
                    targetPaceZoneLabel: null,
                    targetPowerWatts: 270,
                    targetPowerMinWatts: 250,
                    targetPowerMaxWatts: 290,
                    targetPowerZone: 4,
                    targetFtpPercent: 88,
                    targetCadenceRpm: 60,
                    targetRpe: null,
                    targetHrZone: null,
                    targetHrMinBpm: null,
                    targetHrMaxBpm: null,
                    plannedTss: 68,
                    isCompleted: false,
                    completedAt: null,
                    linkedActivityId: null,
                    structuredSteps: null,
                },
            ]);
            mockDb.planSnapshot.findMany.mockResolvedValue([]);

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 105,
                    method: 'tools/call',
                    params: {
                        name: 'get_training_plan',
                        arguments: {
                            includeAllWorkouts: true,
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_attacker' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            const w = data.result.structuredContent.workouts[0];
            expect(w.id).toBe('w-compact-1');
            expect(w.plannedTss).toBe(68);
            expect('targetPace' in w).toBe(false);
            expect('targetDistance' in w).toBe(false);
            expect('targetHrMinBpm' in w).toBe(false);
            expect('notes' in w).toBe(false);
        });

        it('rejects save_weekly_coaching_summary update when snapshotId belongs to another goal (SEC-1)', async () => {
            mockDb.goal.findFirst.mockResolvedValue({
                id: 'goal-attacker',
                userId: 'user-attacker',
            });
            mockDb.planSnapshot.findFirst.mockResolvedValue(null);

            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 106,
                    method: 'tools/call',
                    params: {
                        name: 'save_weekly_coaching_summary',
                        arguments: {
                            snapshotId: 'snap-victim-other-goal',
                            summary: 'Attempted overwrite',
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_attacker' }
            );

            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.isError).toBe(true);
            expect(data.result.content[0].text).toContain('Coaching summary snapshot not found or access denied');
            expect(mockDb.planSnapshot.update).not.toHaveBeenCalled();
        });
    });

    describe('6. Security Audit Remediations (RF-01, RF-02, RF-10, RF-11, RF-12, RF-26, RF-27, HN-1, HN-2)', () => {
        beforeEach(() => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-sec-1',
                userId: 'user-sec-1',
                clientId: 'cuid-claude-client',
                scope: 'mcp:full',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: {
                    id: 'user-sec-1',
                    isAdmin: false,
                    aiSettings: { usageTier: 'tier3' },
                },
            });
        });

        it('RF-01: rejects foreign params.goalId in modify_workouts_batch, reschedule_workouts_batch, and mark_workouts_status_batch', async () => {
            mockDb.workout.findMany.mockResolvedValue([
                { id: 'w-own-1', goalId: 'goal-own-1', goal: { userId: 'user-sec-1', ftpAtCreation: 250 } },
            ]);
            mockDb.goal.findFirst.mockResolvedValue(null);

            const batchCases = [
                {
                    name: 'modify_workouts_batch',
                    arguments: {
                        goalId: 'goal-victim-999',
                        updates: [{ workoutId: 'w-own-1', description: 'hijack' }],
                    },
                },
                {
                    name: 'reschedule_workouts_batch',
                    arguments: {
                        goalId: 'goal-victim-999',
                        moves: [{ workoutId: 'w-own-1', scheduledDate: '2026-12-01' }],
                    },
                },
                {
                    name: 'mark_workouts_status_batch',
                    arguments: {
                        goalId: 'goal-victim-999',
                        items: [{ workoutId: 'w-own-1', isCompleted: true }],
                    },
                },
            ];

            for (const tc of batchCases) {
                const req = makeRequest(
                    'https://runflow.schuelken.uk/mcp',
                    'POST',
                    { jsonrpc: '2.0', id: 201, method: 'tools/call', params: tc },
                    { Authorization: 'Bearer rf_mcp_sec_user' }
                );
                const res = await mcpPost(req);
                expect(res.status).toBe(200);
                const data = await res.json();
                expect(data.result.isError).toBe(true);
                expect(data.result.content[0].text).toContain('Goal not found or access denied');
                expect(mockDb.$transaction).not.toHaveBeenCalled();
            }
        });

        it('RF-02: rejects foreign linkedActivityId in modify_workout and allows null unlinking', async () => {
            mockDb.workout.findUnique.mockResolvedValue({
                id: 'w-own-1',
                goalId: 'goal-own-1',
                goal: { userId: 'user-sec-1', ftpAtCreation: 250 },
            });
            mockDb.activity.findFirst.mockResolvedValue(null);

            const reqForeign = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 202,
                    method: 'tools/call',
                    params: {
                        name: 'modify_workout',
                        arguments: {
                            workoutId: 'w-own-1',
                            linkedActivityId: 'act-victim-secret',
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_sec_user' }
            );
            const resForeign = await mcpPost(reqForeign);
            expect(resForeign.status).toBe(200);
            const dataForeign = await resForeign.json();
            expect(dataForeign.result.isError).toBe(true);
            expect(dataForeign.result.content[0].text).toContain('Linked activity not found or access denied');
            expect(mockDb.workout.update).not.toHaveBeenCalled();

            mockDb.planSnapshot.create.mockResolvedValue({ id: 'snap-unlink' });
            mockDb.workout.findMany.mockResolvedValue([]);
            mockDb.workout.update.mockResolvedValue({ id: 'w-own-1', linkedActivityId: null });
            const reqNull = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 203,
                    method: 'tools/call',
                    params: {
                        name: 'modify_workout',
                        arguments: {
                            workoutId: 'w-own-1',
                            linkedActivityId: null,
                        },
                    },
                },
                { Authorization: 'Bearer rf_mcp_sec_user' }
            );
            const resNull = await mcpPost(reqNull);
            expect(resNull.status).toBe(200);
            const dataNull = await resNull.json();
            expect(dataNull.result.isError).toBe(false);
        });

        it('HN-2: rejects delete_workouts_batch when workoutIds length exceeds 200', async () => {
            mockDb.goal.findFirst.mockResolvedValue({ id: 'goal-own-1', userId: 'user-sec-1' });
            const ids = Array.from({ length: 201 }, (_, i) => `w-${i}`);
            const req = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 204,
                    method: 'tools/call',
                    params: {
                        name: 'delete_workouts_batch',
                        arguments: { goalId: 'goal-own-1', workoutIds: ids },
                    },
                },
                { Authorization: 'Bearer rf_mcp_sec_user' }
            );
            const res = await mcpPost(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.result.isError).toBe(true);
            expect(data.result.content[0].text).toContain('Maximum 200 workout IDs');
            expect(mockDb.workout.deleteMany).not.toHaveBeenCalled();
        });

        it('RF-10: restricts custom redirect URI schemes, URI length <= 2048, and DCR body size/metadata', async () => {
            expect(isAllowedMcpRedirectUri('ms-msdt:/id%20PCWDiagnostic')).toBe(false);
            expect(isAllowedMcpRedirectUri('smb://attacker/share')).toBe(false);
            expect(isAllowedMcpRedirectUri('intent://scan/#Intent;end')).toBe(false);
            expect(isAllowedMcpRedirectUri(`https://claude.ai/${'a'.repeat(2050)}`)).toBe(false);

            const oversizedBody = JSON.stringify({
                client_name: 'Huge',
                redirect_uris: ['https://claude.ai/cb'],
                padding: 'x'.repeat(17 * 1024),
            });
            const reqLarge = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', oversizedBody, {
                'x-forwarded-for': '203.0.113.50',
            });
            const resLarge = await registerClient(reqLarge);
            expect(resLarge.status).toBe(413);

            const reqBadGrant = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                client_name: 'Bad Grant',
                redirect_uris: ['https://claude.ai/cb'],
                grant_types: ['client_credentials'],
            }, { 'x-forwarded-for': '203.0.113.51' });
            expect((await registerClient(reqBadGrant)).status).toBe(400);

            const reqBadAuth = makeRequest('https://runflow.schuelken.uk/mcp/oauth/register', 'POST', {
                client_name: 'Bad Auth Method',
                redirect_uris: ['https://claude.ai/cb'],
                token_endpoint_auth_method: 'private_key_jwt',
            }, { 'x-forwarded-for': '203.0.113.52' });
            expect((await registerClient(reqBadAuth)).status).toBe(400);
        });

        it('RF-11: rejects invalid scopes, tampered scope CSRF token, and write tools on mcp:read tokens', async () => {
            mockDb.mcpOAuthClient.findUnique.mockResolvedValue({
                clientId: 'cuid-claude-client',
                redirectUris: ['https://claude.ai/api/mcp/callback'],
            });
            mockDb.user.findUnique.mockResolvedValue({
                id: 'user-paid-1',
                isAdmin: false,
                aiSettings: { usageTier: 'tier3' },
            });

            const reqBadScopeGet = makeRequest(
                'https://runflow.schuelken.uk/mcp/oauth/authorize?client_id=cuid-claude-client&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fcallback&scope=admin:all',
                'GET'
            );
            const resBadScopeGet = await authorizeGet(reqBadScopeGet);
            expect(resBadScopeGet.status).toBe(400);
            expect((await resBadScopeGet.json()).error).toBe('invalid_scope');

            // Consent token signed for mcp:read cannot be replayed for mcp:full
            const readCsrf = createConsentCsrfToken({
                userId: 'user-paid-1',
                clientId: 'cuid-claude-client',
                redirectUri: 'https://claude.ai/api/mcp/callback',
                codeChallenge: 'abc-challenge-123',
                state: 'st-1',
                scope: 'mcp:read',
            });
            const reqTamperedScope = makeRequest('https://runflow.schuelken.uk/mcp/oauth/authorize', 'POST', {
                client_id: 'cuid-claude-client',
                redirect_uri: 'https://claude.ai/api/mcp/callback',
                code_challenge: 'abc-challenge-123',
                state: 'st-1',
                scope: 'mcp:full',
                consentCsrfToken: readCsrf,
            });
            expect((await authorizePost(reqTamperedScope)).status).toBe(403);

            // mcp:read bearer token is blocked from write tools
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-readonly-1',
                userId: 'user-sec-read-1',
                clientId: 'cuid-claude-client',
                scope: 'mcp:read',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: { id: 'user-sec-read-1', isAdmin: false, aiSettings: { usageTier: 'tier3' } },
            });
            const reqWrite = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                {
                    jsonrpc: '2.0',
                    id: 205,
                    method: 'tools/call',
                    params: { name: 'delete_training_plan', arguments: { goalId: 'goal-1' } },
                },
                { Authorization: 'Bearer rf_mcp_readonly_token' }
            );
            const resWrite = await mcpPost(reqWrite);
            expect(resWrite.status).toBe(403);
            expect((await resWrite.json()).error.message).toContain('mcp:read');
        });

        it('RF-12: rate-limits GET /mcp and closes SSE stream on abort', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-get-rl',
                userId: 'user-get-rl-unique',
                clientId: 'cuid-claude-client',
                scope: 'mcp:full',
                expiresAt: new Date(Date.now() + 86400000),
                revokedAt: null,
                user: { id: 'user-get-rl-unique', isAdmin: false, aiSettings: { usageTier: 'tier3' } },
            });

            const ac = new AbortController();
            const sseReq = new NextRequest('https://runflow.schuelken.uk/mcp', {
                method: 'GET',
                headers: {
                    Authorization: 'Bearer rf_mcp_get_rl',
                    Accept: 'text/event-stream',
                },
                signal: ac.signal,
            });
            const sseRes = await mcpGet(sseReq);
            expect(sseRes.status).toBe(200);
            const reader = sseRes.body!.getReader();
            const first = await reader.read();
            expect(first.done).toBe(false);
            ac.abort();
            const afterAbort = await reader.read();
            expect(afterAbort.done).toBe(true);

            // Exhaust remaining 59 GET requests for user-get-rl-unique
            for (let i = 1; i < 60; i++) {
                const r = await mcpGet(makeRequest('https://runflow.schuelken.uk/mcp', 'GET', undefined, {
                    Authorization: 'Bearer rf_mcp_get_rl',
                }));
                expect(r.status).toBe(200);
            }
            const r61 = await mcpGet(makeRequest('https://runflow.schuelken.uk/mcp', 'GET', undefined, {
                Authorization: 'Bearer rf_mcp_get_rl',
            }));
            expect(r61.status).toBe(429);
        });

        it('RF-26, RF-27, HN-1: masks unexpected DB errors, sends no-store on token responses, and revokes entire family on replay', async () => {
            mockDb.goal.findFirst.mockRejectedValue(new Error('SELECT * FROM "SecretTable" relation error'));
            const reqErr = makeRequest(
                'https://runflow.schuelken.uk/mcp',
                'POST',
                { jsonrpc: '2.0', id: 206, method: 'tools/call', params: { name: 'list_training_plans', arguments: {} } },
                { Authorization: 'Bearer rf_mcp_sec_user' }
            );
            const resErr = await mcpPost(reqErr);
            const dataErr = await resErr.json();
            expect(dataErr.result.isError).toBe(true);
            expect(dataErr.result.content[0].text).toBe('Tool execution failed due to an internal error');
            expect(dataErr.result.content[0].text).not.toContain('SecretTable');

            // HN-1 + RF-27: replaying already-revoked refresh token revokes whole family and returns no-store
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-revoked-1',
                familyId: 'fam-compromised-1',
                clientId: 'cuid-claude-client',
                userId: 'user-sec-1',
                scope: 'mcp:full',
                revokedAt: new Date(Date.now() - 10000),
                refreshExpiresAt: new Date(Date.now() + 86400000),
                user: { id: 'user-sec-1', isAdmin: false, aiSettings: { usageTier: 'tier3' } },
            });
            mockDb.mcpOAuthToken.updateMany.mockResolvedValue({ count: 2 });

            const reqReplay = makeRequest(
                'https://runflow.schuelken.uk/mcp/oauth/token',
                'POST',
                {
                    grant_type: 'refresh_token',
                    client_id: 'cuid-claude-client',
                    refresh_token: 'rf_mcpr_revokedreplay12345678901234567890',
                },
                { 'x-forwarded-for': '203.0.113.77' }
            );
            const resReplay = await tokenPost(reqReplay);
            expect(resReplay.status).toBe(400);
            expect(resReplay.headers.get('cache-control')).toBe('no-store');
            expect(mockDb.mcpOAuthToken.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { familyId: 'fam-compromised-1', revokedAt: null },
                })
            );
        });

        it('serves advertised MCP prompts and resources cleanly', async () => {
            mockDb.mcpOAuthToken.findUnique.mockResolvedValue({
                id: 'tok-cap-1',
                userId: 'user-cap-1',
                scope: 'mcp:full',
                revokedAt: null,
                accessExpiresAt: new Date(Date.now() + 3600_000),
                user: { id: 'user-cap-1', name: 'Runner', isAdmin: false, aiSettings: { usageTier: 'tier2' } },
            });

            const authHeaders = { Authorization: 'Bearer rf_mcp_cap_test' };

            const initRes = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                jsonrpc: '2.0', id: 301, method: 'initialize', params: { protocolVersion: '2025-06-18' },
            }, authHeaders));
            const initData = await initRes.json();
            expect(initData.result.capabilities.prompts).toEqual({ listChanged: false });
            expect(initData.result.capabilities.resources).toEqual({ listChanged: false });

            const promptsRes = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                jsonrpc: '2.0', id: 302, method: 'prompts/list',
            }, authHeaders));
            const promptsData = await promptsRes.json();
            expect(promptsData.result.prompts.map((p: any) => p.name)).toEqual(
                expect.arrayContaining(['weekly_review', 'race_taper_check', 'return_from_illness'])
            );

            const getPromptRes = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                jsonrpc: '2.0', id: 303, method: 'prompts/get', params: { name: 'weekly_review', arguments: { focus: 'marathon build' } },
            }, authHeaders));
            const getPromptData = await getPromptRes.json();
            expect(getPromptData.result.messages[0].content.text).toContain('marathon build');

            const resourcesRes = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                jsonrpc: '2.0', id: 304, method: 'resources/list',
            }, authHeaders));
            const resourcesData = await resourcesRes.json();
            expect(resourcesData.result.resources[0].uri).toBe('runflow://coaching/protocol');

            const readRes = await mcpPost(makeRequest('https://runflow.schuelken.uk/mcp', 'POST', {
                jsonrpc: '2.0', id: 305, method: 'resources/read', params: { uri: 'runflow://coaching/protocol' },
            }, authHeaders));
            const readData = await readRes.json();
            expect(readData.result.contents[0].text).toContain('LOW-FATIGUE AGENT EXECUTION PROTOCOL');
        });
    });
});
