import crypto from 'crypto';
import type { NextRequest } from 'next/server';

const CRON_SECRET = process.env.CRON_SECRET || '';

/**
 * Verifies that a cron request is authorized via the shared CRON_SECRET.
 * Accepts the secret via the Authorization: Bearer header only (never query params).
 */
export function verifyCronSecret(request: NextRequest): boolean {
    if (!CRON_SECRET) return false;

    const authHeader = request.headers.get('authorization');
    if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
        return false;
    }
    const headerSecret = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!headerSecret) {
        return false;
    }

    try {
        const a = Buffer.from(headerSecret);
        const b = Buffer.from(CRON_SECRET);
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
        return false;
    }
}
