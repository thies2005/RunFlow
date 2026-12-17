import crypto from 'crypto';
import { prisma } from '@/lib/db';

export type MobileStravaPlatform = 'android' | 'flutter';

export interface StoredMobilePkceEntry {
    codeChallenge: string;
    platform: MobileStravaPlatform;
}

export const STRAVA_MOBILE_PKCE_TTL_SECONDS = 10 * 60;
export const STRAVA_MOBILE_PKCE_TTL_MS = STRAVA_MOBILE_PKCE_TTL_SECONDS * 1000;
export const PKCE_CHALLENGE_REGEX = /^[A-Za-z0-9\-_]{43,128}$/;
const MOBILE_STATE_REGEX = /^(android|flutter)_(\d+)_([0-9a-f]{48})$/;

export function isValidPkceChallenge(value: unknown): value is string {
    return typeof value === 'string' && PKCE_CHALLENGE_REGEX.test(value);
}

export function isValidMobilePlatform(value: unknown): value is MobileStravaPlatform {
    return value === 'android' || value === 'flutter';
}

function stateHash(state: string) {
    return crypto.createHash('sha256').update(state).digest('hex');
}

export async function storeStravaMobilePkce(
    codeChallenge: string,
    platform: MobileStravaPlatform = 'android',
): Promise<{ nonce: string; state: string; expiresAt: number }> {
    const nonce = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const expiresAt = now + STRAVA_MOBILE_PKCE_TTL_MS;
    const state = `${platform}_${now}_${nonce}`;
    await prisma.mobileStravaPkce.deleteMany({ where: { expiresAt: { lte: new Date(now) } } });
    await prisma.mobileStravaPkce.create({
        data: { stateHash: stateHash(state), codeChallenge, expiresAt: new Date(expiresAt) },
    });
    return { nonce, state, expiresAt };
}

/**
 * Validates a mobile OAuth `state` and atomically consumes its server-stored
 * PKCE `codeChallenge`. Returns `null` for malformed, stale, unknown, expired,
 * platform-mismatched, or already-consumed states.
 */
export async function consumeStravaMobilePkce(
    state: string | null | undefined,
): Promise<StoredMobilePkceEntry | null> {
    if (!state) return null;

    const match = MOBILE_STATE_REGEX.exec(state);
    if (!match) return null;

    const platform = match[1] as MobileStravaPlatform;
    const timestamp = Number.parseInt(match[2], 10);
    const now = Date.now();
    if (!Number.isSafeInteger(timestamp) || now - timestamp >= STRAVA_MOBILE_PKCE_TTL_MS || timestamp > now + 60_000) {
        return null;
    }

    // One shared, single-use grant across replicas. The hash binds platform and timestamp too.
    const [entry] = await prisma.$queryRaw<{ codeChallenge: string }[]>`
        DELETE FROM "MobileStravaPkce"
        WHERE "stateHash" = ${stateHash(state)} AND "expiresAt" > ${new Date(now)}
        RETURNING "codeChallenge"
    `;
    return isValidPkceChallenge(entry?.codeChallenge) ? { platform, codeChallenge: entry.codeChallenge } : null;
}
