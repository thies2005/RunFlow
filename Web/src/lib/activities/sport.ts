import type { ActivityType } from '@/generated/prisma/client';

/**
 * Shared sport-string normalizer used by file parsers (.FIT/.GPX/.TCX) and
 * external integrations (Intervals.icu) to keep ActivityType mapping consistent.
 */
export function normalizeActivitySport(
    raw: string | null | undefined,
    fallback: { type: ActivityType; sportType: string } = { type: 'RUN', sportType: 'Run' }
): { type: ActivityType; sportType: string } {
    const t = (raw ?? '').trim().toLowerCase();
    if (!t) return fallback;
    if (
        t.includes('virtualride') ||
        t.includes('virtual_ride') ||
        (t.includes('virtual') && (t.includes('ride') || t.includes('cycl') || t.includes('bik'))) ||
        t.includes('indoor cycling')
    ) {
        return { type: 'VIRTUAL_RIDE', sportType: 'VirtualRide' };
    }
    if (t.includes('ride') || t.includes('cycl') || t.includes('bik')) {
        return { type: 'RIDE', sportType: 'Ride' };
    }
    if (t.includes('swim')) {
        return { type: 'SWIM', sportType: 'Swim' };
    }
    if (t.includes('walk')) {
        return { type: 'WALK', sportType: 'Walk' };
    }
    if (t.includes('hik')) {
        return { type: 'HIKE', sportType: 'Hike' };
    }
    if (t.includes('strength') || t.includes('weight') || t.includes('gym') || t.includes('workout') || t.includes('training')) {
        return { type: 'WORKOUT', sportType: 'Workout' };
    }
    if (t.includes('run') || t.includes('jog') || t.includes('trail') || t.includes('treadmill')) {
        return { type: 'RUN', sportType: 'Run' };
    }
    return fallback;
}
