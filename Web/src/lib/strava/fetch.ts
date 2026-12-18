/**
 * Strava API Communication Module
 * 
 * Handles all HTTP communication with Strava API including:
 * - Activity fetching (paginated)
 * - Activity streams fetching
 * - Athlete profile fetching
 * - Rate limiting management
 */

import { getRedisClient, type RedisClient } from '@/lib/redis';
import { MINUTE_MS } from '@/lib/constants';
import { logger } from '@/lib/logging/logger';
import { refreshStravaToken } from './oauth';
import { checkRateLimit } from './rateLimit';

const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
export const MAX_PER_PAGE = 200;
const RATE_LIMIT_REQUESTS = 95;
const RATE_LIMIT_WINDOW_MS = 15 * MINUTE_MS;


const RATE_LIMIT_KEY = 'strava:rate_limit:requests';

export class StravaTransientFetchError extends Error {}

async function fetchForSync(url: string, options: RequestInit) {
    try {
        const response = await fetch(url, options);
        if (response.status >= 500 || response.status === 408) {
            throw new StravaTransientFetchError(`Strava temporarily unavailable: ${response.status}`);
        }
        return response;
    } catch (cause) {
        if (cause instanceof StravaTransientFetchError) throw cause;
        throw new StravaTransientFetchError('Strava network failure', { cause });
    }
}

async function readSyncJson(response: Response) {
    try {
        return await response.json();
    } catch (cause) {
        throw new StravaTransientFetchError('Incomplete Strava response', { cause });
    }
}

export interface StravaActivity {
    id: number;
    external_id?: string | null;
    name: string;
    type: string;
    sport_type: string;
    start_date: string;
    timezone: string;
    distance: number;
    moving_time: number;
    elapsed_time: number;
    average_speed: number;
    max_speed: number;
    average_grade_adjusted_speed?: number;
    average_heartrate?: number;
    max_heartrate?: number;
    has_heartrate: boolean;
    total_elevation_gain: number;
    elev_high?: number;
    elev_low?: number;
    description?: string;
    workout_type?: number;
    average_cadence?: number;
    calories?: number;
    average_watts?: number;
    weighted_average_watts?: number;
    device_watts?: boolean;
    max_watts?: number;
    kilojoules?: number;
    start_latlng?: number[] | null;
    map?: { summary_polyline?: string | null } | null;
    gear_id?: string | null;
    gear?: { id: string; name?: string | null; distance?: number | null } | null;
    laps?: Array<{
        lap_index: number;
        start_date?: string;
        elapsed_time: number;
        moving_time: number;
        distance: number;
        average_speed?: number;
        average_heartrate?: number;
        average_watts?: number;
        total_elevation_gain?: number;
    }>;
}

/** Keep GPS imports available for supported outdoor sports and other located activities. */
export function shouldFetchActivityStreams(activity: Pick<StravaActivity, 'type' | 'start_latlng' | 'map'>): boolean {
    return ['Run', 'VirtualRun', 'TrailRun', 'Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide',
        'Handcycle', 'Velomobile', 'Walk', 'Hike', 'Swim'].includes(activity.type)
        || Boolean(activity.map?.summary_polyline)
        || (activity.start_latlng?.length === 2 && activity.start_latlng.every(Number.isFinite));
}

export const rateLimiter = {
    requests: 0,
    windowStart: Date.now(),

    async checkAndWait(): Promise<void> {
        const redis = await getRedisClient();

        if (redis) {
            return this.checkAndWaitRedis(redis);
        }

        const now = Date.now();

        if (now - this.windowStart > RATE_LIMIT_WINDOW_MS) {
            this.requests = 0;
            this.windowStart = now;
        }

        if (this.requests >= RATE_LIMIT_REQUESTS) {
            const waitTime = RATE_LIMIT_WINDOW_MS - (now - this.windowStart) + 1000;
            logger.info('Rate limit reached (In-Memory), waiting', { waitSeconds: waitTime / 1000 });
            await new Promise(resolve => setTimeout(resolve, waitTime));
            this.requests = 0;
            this.windowStart = Date.now();
        }

        this.requests++;
    },

    async checkAndWaitRedis(redis: RedisClient, maxAttempts: number = 10): Promise<void> {
        const windowSeconds = Math.ceil(RATE_LIMIT_WINDOW_MS / 1000);
        let attempts = 0;

        while (attempts < maxAttempts) {
            attempts++;
            const current = await redis.incr(RATE_LIMIT_KEY);

            if (current === 1) {
                await redis.expire(RATE_LIMIT_KEY, windowSeconds);
                return;
            }

            if (current <= RATE_LIMIT_REQUESTS) {
                return;
            }

            const ttl = await redis.ttl(RATE_LIMIT_KEY);

            if (ttl === -1) {
                logger.warn('Rate limit key found without TTL, forcing expiration');
                await redis.expire(RATE_LIMIT_KEY, windowSeconds);
                const waitTime = windowSeconds;
                logger.info('Rate limit reached (Redis, no TTL fixed), waiting', { waitSeconds: waitTime });
                await new Promise(resolve => setTimeout(resolve, (waitTime + 1) * 1000));
                continue;
            }

            if (ttl === -2) {
                continue;
            }

            const waitTime = ttl > 0 ? ttl : windowSeconds;
            logger.info('Rate limit reached (Redis), waiting', { waitSeconds: waitTime });
            await new Promise(resolve => setTimeout(resolve, (waitTime + 1) * 1000));
        }

        throw new Error('Strava rate limit exceeded: max retry attempts reached in Redis rate limiter');
    }
};

export async function fetchStravaActivities(
    accessToken: string,
    page: number = 1,
    after?: number,
    before?: number,
): Promise<StravaActivity[]> {
    await rateLimiter.checkAndWait();

    const params = new URLSearchParams({
        page: page.toString(),
        per_page: MAX_PER_PAGE.toString(),
    });

    if (before) params.append('before', String(before));
    if (after) {
        params.append('after', after.toString());
    }

    const response = await fetchForSync(
        `${STRAVA_API_BASE}/athlete/activities?${params}`,
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
        }
    );

    checkRateLimit(response);
    if (!response.ok) {
        throw new Error(`Strava API error: ${response.status} ${await response.text()}`);
    }

    return readSyncJson(response);
}

export class StravaActivityUnavailableError extends Error {}

export async function fetchSingleActivity(accessToken: string, activityId: number): Promise<StravaActivity> {
    await rateLimiter.checkAndWait();

    const response = await fetch(
        `${STRAVA_API_BASE}/activities/${activityId}`,
        {
            headers: { Authorization: `Bearer ${accessToken}` },
        }
    );

    checkRateLimit(response);
    if (response.status === 404 || response.status === 410) {
        throw new StravaActivityUnavailableError('Strava activity is unavailable');
    }
    if (!response.ok) {
        throw new Error(`Strava API error: ${response.status} ${await response.text()}`);
    }

    return response.json();
}

export async function fetchActivityStreams(
    accessToken: string,
    activityId: number,
    retryTransientFailure = false,
): Promise<{ time: number[]; heartrate?: number[]; velocity_smooth?: number[]; altitude?: number[]; cadence?: number[]; watts?: number[]; latlng?: [number, number][] } | null> {
    await rateLimiter.checkAndWait();

    const response = await (retryTransientFailure ? fetchForSync : fetch)(
        `${STRAVA_API_BASE}/activities/${activityId}/streams?keys=time,heartrate,velocity_smooth,altitude,cadence,watts,latlng&key_by_type=true`,
        {
            headers: { Authorization: `Bearer ${accessToken}` },
        }
    );

    if (retryTransientFailure) checkRateLimit(response);
    if (response.status === 429) {
        logger.warn('Strava rate limit exceeded for streams', { activityId });
        return null;
    }

    if (!response.ok) return null;

    const streams = retryTransientFailure ? await readSyncJson(response) : await response.json();
    if (!streams.time) return null;

    return {
        time: streams.time.data,
        heartrate: streams.heartrate?.data,
        velocity_smooth: streams.velocity_smooth?.data,
        altitude: streams.altitude?.data,
        cadence: streams.cadence?.data,
        watts: streams.watts?.data,
        latlng: streams.latlng?.data,
    };
}

export async function fetchAthleteProfile(accessToken: string) {
    await rateLimiter.checkAndWait();
    const response = await fetch(`${STRAVA_API_BASE}/athlete`, {
        headers: { Authorization: `Bearer ${accessToken}` },
    });

    checkRateLimit(response);
    if (!response.ok) {
        logger.warn('Failed to fetch athlete profile', { status: response.status });
        return null;
    }

    return response.json();
}

/**
 * Strava Athlete Profile Response
 */
export interface StravaAthleteProfile {
    id: number;
    username?: string;
    firstname?: string;
    lastname?: string;
    city?: string;
    state?: string;
    country?: string;
    sex?: string;
    weight?: number; // kg
    profile_medium?: string;
    profile?: string;
}

/**
 * Get the current athlete's weight from Strava
 * Returns weight in kg, or null if not set
 */
export async function getStravaAthleteWeight(userId: string): Promise<number | null> {
    try {
        const accessToken = await refreshStravaToken(userId);
        if (!accessToken) return null;
        const athlete: StravaAthleteProfile | null = await fetchAthleteProfile(accessToken);
        return athlete?.weight ?? null;
    } catch (err) {
        logger.warn('Failed to fetch Strava athlete weight', {
            userId,
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}
