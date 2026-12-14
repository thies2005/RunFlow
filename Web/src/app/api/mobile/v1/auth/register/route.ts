/**
 * Mobile Registration Endpoint
 * 
 * POST /api/mobile/v1/auth/register
 * Creates a new user account via mobile app and returns JWT tokens.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { hashPassword, validateEmail, validatePassword } from '@/lib/auth/auth-email';
import { createAuthCode } from '@/lib/auth/tokens';
import { sendWelcomeEmail as sendVerificationEmail } from '@/lib/email';
import { AuthCodeType } from '@/generated/prisma/browser';
import { generateTokenPair } from '@/lib/mobile/auth';
import { checkRateLimitAsync, getClientIdentifier, rateLimitHeaders } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { isSignupAllowed } from '@/lib/auth/signupSettings';

const GENERIC_REGISTER_ERROR = 'Registration failed. Please try again or contact support.';

export async function POST(request: NextRequest) {
    try {
        // Rate limiting (5/hour per IP, matching web registration to mitigate account enumeration)
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, {
            limit: 5,
            windowSeconds: 3600,
            prefix: 'mobile-register'
        });

        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many registration attempts. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        if (!(await isSignupAllowed())) {
            return NextResponse.json(
                { error: 'New account registration is currently disabled.' },
                { status: 403, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const rawBody = await readBodyWithLimit(request);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }
        let body: Record<string, unknown>;
        try {
            const parsed = JSON.parse(rawBody);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return NextResponse.json({ error: GENERIC_REGISTER_ERROR }, { status: 400 });
            }
            body = parsed as Record<string, unknown>;
        } catch {
            return NextResponse.json({ error: GENERIC_REGISTER_ERROR }, { status: 400 });
        }
        const { email, password, name } = body;

        // Validate email
        if (!email || typeof email !== 'string' || !validateEmail(email)) {
            return NextResponse.json(
                { error: 'Please enter a valid email address' },
                { status: 400 }
            );
        }

        // Per-email anti-enumeration throttle in addition to IP rate limit
        const emailRateLimit = await checkRateLimitAsync(`email:${email.toLowerCase()}`, {
            limit: 3,
            windowSeconds: 3600,
            prefix: 'mobile-register-email'
        });
        if (!emailRateLimit.allowed) {
            return NextResponse.json(
                { error: 'Too many registration attempts. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(emailRateLimit) }
            );
        }

        // Validate password
        if (!password || typeof password !== 'string') {
            return NextResponse.json(
                { error: 'Password is required' },
                { status: 400 }
            );
        }

        const passwordValidation = validatePassword(password);
        if (!passwordValidation.valid) {
            return NextResponse.json(
                { error: passwordValidation.errors[0] },
                { status: 400 }
            );
        }

        // Check if email already exists
        const existingUser = await prisma.user.findUnique({
            where: { email: email.toLowerCase() }
        });

        if (existingUser) {
            await hashPassword(password);
            return NextResponse.json(
                { error: GENERIC_REGISTER_ERROR },
                { status: 400, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        // Create user with hashed password
        const passwordHash = await hashPassword(password);
        const user = await prisma.user.create({
            data: {
                email: email.toLowerCase(),
                name: typeof name === 'string' && name.trim() ? name.trim() : null,
                passwordHash,
                authMethod: 'email',
            },
            select: {
                id: true,
                email: true,
                name: true,
                image: true,
                tokenVersion: true
            }
        });

        try {
            const verificationCode = await createAuthCode(email.toLowerCase(), AuthCodeType.VERIFY_EMAIL);
            await sendVerificationEmail(email.toLowerCase(), verificationCode);
        } catch (emailErr) {
            console.warn('[Mobile Auth] Failed to send verification email during registration:', emailErr);
        }

        // Generate JWT tokens
        const tokens = await generateTokenPair(user.id, user.tokenVersion);

        return NextResponse.json({
            ...tokens,
            tokenType: 'Bearer',
            user
        }, { status: 201, headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        console.error('[Mobile Auth] Register error:', error);
        return NextResponse.json(
            { error: GENERIC_REGISTER_ERROR },
            { status: 500 }
        );
    }
}
