import crypto from 'crypto';
import { LRUCache } from 'lru-cache';
import { getRedisClient } from '@/lib/redis';
import { logger } from '@/lib/logging/logger';

export type MobileStravaPlatform = 'android' | 'flutter';

export interface StoredMobilePkceEntry {
    codeChallenge: string;
    platform: MobileStravaPlatform;
}

export const STRAVA_MOBILE_PKCE_TTL_SECONDS = 10 * 60;
export const STRAVA_MOBILE_PKCE_TTL_MS = STRAVA_MOBILE_PKCE_TTL_SECONDS * 1000;
const STRAVA_MOBILE_PKCE_PREFIX = 'strava_mobile_pkce:';

export const PKCE_CHALLENGE_REGEX = /^[A-Za-z0-9\-_]{43,128}$/;
const MOBILE_STATE_REGEX = /^(android|flutter)_(\d+)_([0-9a-f]{48})$/;

interface MemoryPkceEntry extends StoredMobilePkceEntry {
    expiresAt: number;
}

const memoryPkceStore = new LRUCache<string, MemoryPkceEntry>({
    max: 10_000,
    ttl: STRAVA_MOBILE_PKCE_TTL_MS,
});

export function isValidPkceChallenge(value: unknown): value is string {
    return typeof value === 'string' && PKCE_CHALLENGE_REGEX.test(value);
}

export function isValidMobilePlatform(value: unknown): value is MobileStravaPlatform {
    return value === 'android' || value === 'flutter';
}

/**
 * Generates a server-issued state (`<platform>_<epochMillis>_<48-hex-nonce>`)
 * and stores `strava_mobile_pkce:<nonce>` -> `{ codeChallenge, platform }`
 * in Redis (with an in-memory LRU fallback) for 10 minutes.
 */
export async function storeStravaMobilePkce(
    codeChallenge: string,
    platform: MobileStravaPlatform = 'android',
): Promise<{ nonce: string; state: string; expiresAt: number }> {
    const nonce = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const expiresAt = now + STRAVA_MOBILE_PKCE_TTL_MS;
    const state = `${platform}_${now}_${nonce}`;
    const key = `${STRAVA_MOBILE_PKCE_PREFIX}${nonce}`;
    const payload: StoredMobilePkceEntry = { codeChallenge, platform };

    const redis = await getRedisClient();
    if (redis) {
        try {
            await redis.set(key, JSON.stringify(payload), {
                ex: STRAVA_MOBILE_PKCE_TTL_SECONDS,
                nx: true,
            });
            return { nonce, state, expiresAt };
        } catch (error) {
            logger.warn('Strava mobile PKCE store: Redis set failed, falling back to memory', {
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    memoryPkceStore.set(key, { ...payload, expiresAt });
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
    const nonce = match[3];
    const now = Date.now();

    if (Number.isNaN(timestamp) || (now - timestamp) > STRAVA_MOBILE_PKCE_TTL_MS || timestamp > now + 60_000) {
        return null;
    }

    const key = `${STRAVA_MOBILE_PKCE_PREFIX}${nonce}`;
    const redis = await getRedisClient();

    if (redis) {
        try {
            const raw = await redis.get(key);
            if (raw) {
                // Redis DEL returns 1 to exactly one concurrent consumer.
                const deleted = await redis.del(key);
                if (deleted !== 1) return null;

                const parsed = JSON.parse(raw) as Partial<StoredMobilePkceEntry>;
                if (
                    parsed &&
                    isValidPkceChallenge(parsed.codeChallenge) &&
                    parsed.platform === platform
                ) {
                    return {
                        codeChallenge: parsed.codeChallenge,
                        platform: parsed.platform,
                    };
                }
                return null;
            }
        } catch (error) {
            logger.warn('Strava mobile PKCE store: Redis consume failed, checking memory fallback', {
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    const entry = memoryPkceStore.get(key);
    if (!entry) return null;
    memoryPkceStore.delete(key);

    if (now > entry.expiresAt) return null;
    if (entry.platform !== platform || !isValidPkceChallenge(entry.codeChallenge)) {
        return null;
    }

    return {
        codeChallenge: entry.codeChallenge,
        platform: entry.platform,
    };
}

export function clearStravaMobilePkceStoreForTests(): void {
    memoryPkceStore.clear();
}
