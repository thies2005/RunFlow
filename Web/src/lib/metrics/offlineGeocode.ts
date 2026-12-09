/**
 * Offline city-level reverse geocoder and terrain classifier.
 *
 * Uses a statically imported compact city index (no external HTTP calls,
 * no fs.readFileSync issues under Next.js `output: "standalone"`).
 * Only resolves coarse city/region labels ("Cluj-Napoca, RO") to avoid
 * exposing home-neighborhood street addresses to LLM providers.
 */

import citiesData from './data/cities-compact.json';

type CityTuple = [number, number, string];

const CITIES: CityTuple[] = citiesData as CityTuple[];
const EARTH_RADIUS_KM = 6371;
const MAX_MATCH_DISTANCE_KM = 60;

// 1-degree spatial grid built once on module load for O(1) lookup
const spatialGrid = new Map<string, CityTuple[]>();

function gridKey(latBucket: number, lngBucket: number): string {
    return `${latBucket},${lngBucket}`;
}

for (const city of CITIES) {
    const latB = Math.floor(city[0]);
    const lngB = Math.floor(city[1]);
    const key = gridKey(latB, lngB);
    const bucket = spatialGrid.get(key);
    if (bucket) {
        bucket.push(city);
    } else {
        spatialGrid.set(key, [city]);
    }
}

function toRad(deg: number): number {
    return (deg * Math.PI) / 180;
}

export function haversineDistanceKm(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number
): number {
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.min(
        1,
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2)
    );
    return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isValidLatLng(lat: unknown, lng: unknown): lat is number {
    return (
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat >= -90 &&
        lat <= 90 &&
        lng >= -180 &&
        lng <= 180 &&
        !(lat === 0 && lng === 0)
    );
}

/**
 * Resolve a [lat, lng] pair to a coarse city/country label (e.g. "Cluj-Napoca, RO").
 * Returns null if invalid or farther than 60 km from any known city in the index.
 */
export function offlineReverseGeocode(
    coords: [number, number] | null | undefined,
    maxDistanceKm: number = MAX_MATCH_DISTANCE_KM
): string | null {
    if (!coords || coords.length < 2) return null;
    const [lat, lng] = coords;
    if (!isValidLatLng(lat, lng)) return null;

    const latB = Math.floor(lat);
    const lngB = Math.floor(lng);

    let bestCity: string | null = null;
    let bestDist = Infinity;

    const latRadius = Math.max(1, Math.ceil(maxDistanceKm / 111));
    const cosLat = Math.max(Math.cos(toRad(lat)), 0.1);
    const lngRadius = Math.max(1, Math.ceil(maxDistanceKm / (111 * cosLat)));

    for (let dLat = -latRadius; dLat <= latRadius; dLat++) {
        for (let dLng = -lngRadius; dLng <= lngRadius; dLng++) {
            const wrappedLng = ((((lngB + dLng) + 180) % 360) + 360) % 360 - 180;
            const bucket = spatialGrid.get(gridKey(latB + dLat, wrappedLng));
            if (!bucket) continue;
            for (const [cLat, cLng, label] of bucket) {
                const dist = haversineDistanceKm(lat, lng, cLat, cLng);
                if (dist < bestDist) {
                    bestDist = dist;
                    bestCity = label;
                }
            }
        }
    }

    if (bestCity && bestDist <= maxDistanceKm) {
        return bestCity;
    }

    return null;
}

/**
 * Extract the starting [lat, lng] coordinate from raw Strava JSON or activity streams.
 */
export function extractStartLatLng(activity: {
    rawJson?: unknown;
    streams?: unknown;
}): [number, number] | null {
    if (activity.rawJson && typeof activity.rawJson === 'object' && !Array.isArray(activity.rawJson)) {
        const raw = activity.rawJson as Record<string, unknown>;
        const start = raw.start_latlng;
        if (Array.isArray(start) && start.length >= 2 && isValidLatLng(start[0], start[1])) {
            return [start[0], start[1]];
        }
    }

    if (activity.streams && typeof activity.streams === 'object' && !Array.isArray(activity.streams)) {
        const streams = activity.streams as Record<string, unknown>;
        const latlng = streams.latlng;
        if (Array.isArray(latlng) && latlng.length > 0) {
            const first = latlng[0];
            if (Array.isArray(first) && first.length >= 2 && isValidLatLng(first[0], first[1])) {
                return [first[0], first[1]];
            }
        }
    }

    return null;
}

export type TerrainType = 'flat' | 'rolling' | 'hilly' | 'mountainous';

/**
 * Classify terrain steepness from elevation gain (m) and distance (m).
 */
export function classifyTerrain(
    totalElevationM: number | null | undefined,
    distanceM: number | null | undefined
): TerrainType {
    if (!totalElevationM || !distanceM || distanceM <= 0) return 'flat';
    const gainPerKm = totalElevationM / (distanceM / 1000);
    if (gainPerKm < 5) return 'flat';
    if (gainPerKm < 12) return 'rolling';
    if (gainPerKm < 25) return 'hilly';
    return 'mountainous';
}
