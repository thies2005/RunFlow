/**
 * Email Registration API Endpoint
 * 
 * POST /api/auth/register
 * Creates a new user account with email and password.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { hashPassword, validateEmail, validatePassword } from '@/lib/auth/auth-email';
import { createAuthCode } from '@/lib/auth/tokens';
import { sendWelcomeEmail } from '@/lib/email';
import { AuthCodeType } from '@/generated/prisma/browser';
import { checkRateLimitAsync, getClientIdentifier } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { handleError } from '@/lib/errors/handler';
import { POLICY_VERSIONS } from '@/lib/policyVersion';
import { logger } from '@/lib/logging/logger';
import { getSignupStatus, isSignupAllowed } from '@/lib/auth/signupSettings';

export async function GET() {
    try {
        const status = await getSignupStatus();
        return NextResponse.json({ allowSignups: status.allowSignups });
    } catch (error) {
        return handleError(error);
    }
}

export async function POST(request: NextRequest) {
    try {
        // Rate limiting check
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, { limit: 5, windowSeconds: 3600, prefix: 'register' });

        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many registration attempts. Please try again later.' }, { status: 429 });
        }

        if (!(await isSignupAllowed())) {
            return NextResponse.json(
                { error: 'New account registration is currently disabled.' },
                { status: 403 }
            );
        }

        // p4: bound the anonymous body before parsing (the middleware gates the
        // declared Content-Length; this also covers chunked/lying headers).
        const rawBody = await readBodyWithLimit(request);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }
        const body = JSON.parse(rawBody);
        const { email, password, name } = body;

        // Validate email
        if (!email || typeof email !== 'string' || !validateEmail(email)) {
            return NextResponse.json(
                { error: 'Please enter a valid email address' },
                { status: 400 }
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
            // Match password hashing cost to avoid timing side-channel for email enumeration.
            await hashPassword(password);
            return NextResponse.json({
                success: true,
                message: 'Account created successfully. Please check your email to verify your account.',
            }, { status: 201 });
        }

        // Record only versions explicitly presented and accepted on this signup.
        // Older clients use the authenticated policy prompt instead.
        const policies = Object.entries(POLICY_VERSIONS);
        const accepted = policies.every(([type, version]) => body.acceptedPolicies?.[type] === version);

        // Create user with hashed password
        const passwordHash = await hashPassword(password);
        const user = await prisma.user.create({
            data: {
                email: email.toLowerCase(),
                name: name || null,
                passwordHash,
                authMethod: 'email',
                ...(accepted && {
                    consents: {
                        create: policies.map(([consentType, policyVersion]) => ({
                            consentType, policyVersion, action: 'GRANTED',
                            ipAddress: request.headers.get('x-forwarded-for') || request.headers.get('remote-addr') || 'unknown',
                            userAgent: request.headers.get('user-agent'),
                        })),
                    },
                }),
            },
            select: {
                id: true,
                email: true,
                name: true,
            }
        });

        // Generate and send verification code
        try {
            const code = await createAuthCode(user.email!, AuthCodeType.VERIFY_EMAIL);
            await sendWelcomeEmail(user.email!, code);
        } catch (emailError) {
            // M-03 fix: Log email errors so they're visible in monitoring
            logger.error('[Register] Failed to send welcome email', { error: emailError });
            // We don't fail the request, but the user will need to request a new code later
        }

        return NextResponse.json({
            success: true,
            message: 'Account created successfully. Please check your email to verify your account.',
        }, { status: 201 });

    } catch (error) {
        return handleError(error);
    }
}
