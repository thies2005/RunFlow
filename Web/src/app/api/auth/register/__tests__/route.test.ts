/**
 * @jest-environment node
 */

import { POLICY_VERSIONS } from '@/lib/policyVersion';
import { GET, POST } from '../route';
import { NextRequest } from 'next/server';

jest.mock('@/lib/db', () => ({
    prisma: {
        user: {
            findUnique: jest.fn(),
            create: jest.fn(),
        },
        globalAiSettings: {
            findUnique: jest.fn(),
        },
    },
}));

jest.mock('@/lib/auth/auth-email', () => ({
    hashPassword: jest.fn(),
    validateEmail: jest.fn(),
    validatePassword: jest.fn(),
}));

jest.mock('@/lib/auth/tokens', () => ({
    createAuthCode: jest.fn(),
}));

jest.mock('@/lib/email', () => ({
    sendWelcomeEmail: jest.fn(),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
    getClientIdentifier: jest.fn(),
}));

jest.mock('@/lib/errors/handler', () => ({
    handleError: jest.fn(),
}));

jest.mock('@/lib/logging/logger', () => ({
    logger: {
        error: jest.fn(),
    },
}));

import { prisma } from '@/lib/db';
import { hashPassword, validateEmail, validatePassword } from '@/lib/auth/auth-email';
import { createAuthCode } from '@/lib/auth/tokens';
import { sendWelcomeEmail } from '@/lib/email';
import { checkRateLimitAsync, getClientIdentifier } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';
import { logger } from '@/lib/logging/logger';

describe('POST /api/auth/register', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env = { ...originalEnv };
        delete process.env.ALLOW_SIGNUPS;
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({ allowSignups: true });
        (getClientIdentifier as jest.Mock).mockReturnValue('test-client');
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (hashPassword as jest.Mock).mockResolvedValue('hashed-password');
        (validateEmail as jest.Mock).mockReturnValue(true);
        (validatePassword as jest.Mock).mockReturnValue({ valid: true });
        (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
        (prisma.user.create as jest.Mock).mockResolvedValue({
            id: 'user-1',
            email: 'test@example.com',
            name: 'Test User',
        });
        (createAuthCode as jest.Mock).mockResolvedValue('123456');
        (sendWelcomeEmail as jest.Mock).mockResolvedValue(undefined);
    });

    it('should handle successful request', async () => {
        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'ValidPassword123!',
                name: 'Test User',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(201);
        expect(data).toEqual({
            success: true,
            message: 'Account created successfully. Please check your email to verify your account.',
        });
        expect(data).not.toHaveProperty('user');
    });

    it.each([POLICY_VERSIONS, undefined, { ...POLICY_VERSIONS, TERMS: 'old' }])(
        'records grants with the new account only for an explicitly accepted current set (%j)', async acceptedPolicies => {
            await POST(new NextRequest('http://localhost/api/auth/register', {
                method: 'POST',
                headers: { 'x-forwarded-for': '127.0.0.1' },
                body: JSON.stringify({ email: 'new@example.org', password: 'valid', acceptedPolicies }),
            }));
            const data = (prisma.user.create as jest.Mock).mock.calls[0][0].data;
            if (acceptedPolicies !== POLICY_VERSIONS) {
                expect(data.consents).toBeUndefined();
                return;
            }
            expect(data.consents.create).toEqual(Object.entries(POLICY_VERSIONS).map(([consentType, policyVersion]) =>
                expect.objectContaining({ consentType, policyVersion, action: 'GRANTED', ipAddress: '127.0.0.1' })));
        });

    it('should require email', async () => {
        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                password: 'ValidPassword123!',
                name: 'Test User',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data).toHaveProperty('error');
    });

    it('should require password', async () => {
        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                name: 'Test User',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data).toHaveProperty('error');
    });

    it('should validate email format', async () => {
        (validateEmail as jest.Mock).mockReturnValue(false);

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'invalid-email',
                password: 'ValidPassword123!',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data).toHaveProperty('error');
    });

    it('should validate password strength', async () => {
        (validatePassword as jest.Mock).mockReturnValue({
            valid: false,
            errors: ['Password is too weak'],
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'weak',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data).toHaveProperty('error');
    });

    it('should return 201 if email already exists', async () => {
        (prisma.user.findUnique as jest.Mock).mockResolvedValue({
            id: 'existing-user',
            email: 'test@example.com',
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'ValidPassword123!',
            }),
        });

        const response = await POST(mockRequest);

        expect(response.status).toBe(201);
    });

    it('should enforce rate limiting', async () => {
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: false });

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'ValidPassword123!',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(429);
        expect(data).toHaveProperty('error');
    });

    it('should handle errors gracefully', async () => {
        (prisma.user.create as jest.Mock).mockRejectedValue(new Error('Database error'));
        (handleError as jest.Mock).mockReturnValue(new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 }));

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'ValidPassword123!',
            }),
        });

        const response = await POST(mockRequest);

        expect(handleError).toHaveBeenCalled();
    });

    it('should log error when welcome email fails but still succeed', async () => {
        const emailError = new Error('Email service down');
        (sendWelcomeEmail as jest.Mock).mockRejectedValue(emailError);

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'ValidPassword123!',
                name: 'Test User',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        // Request should still succeed
        expect(response.status).toBe(201);
        expect(data).toHaveProperty('success', true);

        // Error should be logged
        expect(logger.error).toHaveBeenCalledWith(
            '[Register] Failed to send welcome email',
            { error: emailError }
        );
    });

    it('should return 403 when ALLOW_SIGNUPS=false in env even if admin allows signups', async () => {
        process.env.ALLOW_SIGNUPS = 'false';
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({ allowSignups: true });

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'ValidPassword123!',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(403);
        expect(data.error).toContain('disabled');
        expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('should return 403 when ALLOW_SIGNUPS=true and admin allowSignups is false', async () => {
        process.env.ALLOW_SIGNUPS = 'true';
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({ allowSignups: false });

        const mockRequest = new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'test@example.com',
                password: 'ValidPassword123!',
            }),
        });

        const response = await POST(mockRequest);
        const data = await response.json();

        expect(response.status).toBe(403);
        expect(data.error).toContain('disabled');
        expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('GET /api/auth/register returns effective allowSignups status', async () => {
        process.env.ALLOW_SIGNUPS = 'yes';
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({ allowSignups: true });
        let response = await GET();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ allowSignups: true });

        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({ allowSignups: false });
        response = await GET();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ allowSignups: false });

        process.env.ALLOW_SIGNUPS = 'no';
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({ allowSignups: true });
        response = await GET();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ allowSignups: false });
    });

    it('RF-28: returns identical payload and hashes password on existing email to prevent enumeration', async () => {
        (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce(null).mockResolvedValueOnce({
            id: 'existing-user',
            email: 'dup@example.com',
        });

        const makeReq = () => new NextRequest('http://localhost:3000/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'dup@example.com',
                password: 'ValidPassword123!',
            }),
        });

        const resNew = await POST(makeReq());
        const resExisting = await POST(makeReq());

        expect(resNew.status).toBe(201);
        expect(resExisting.status).toBe(201);
        expect(await resExisting.json()).toEqual(await resNew.json());
        expect(hashPassword).toHaveBeenCalledTimes(2);
    });

    afterAll(() => {
        process.env = originalEnv;
    });
});
