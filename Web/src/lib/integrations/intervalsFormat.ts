import type { ActivityType } from '@/generated/prisma/browser';
import { parseStructuredWorkout, type StepNode } from '@/lib/plans/structured';
import { normalizeActivitySport } from '@/lib/activities/sport';

// Strict athleteId regex to prevent path traversal or SSRF path injection
export const ATHLETE_ID_RE = /^(0|i\d{1,12}|\d{1,12})$/;

export function validateIntervalsAthleteId(athleteId: string): string {
    const trimmed = athleteId.trim();
    if (!ATHLETE_ID_RE.test(trimmed)) {
        throw new Error('Invalid Intervals.icu athlete ID. Expected format like "i12345" or "0".');
    }
    return trimmed;
}

export function mapIntervalsSport(rawType: string | null | undefined): { type: ActivityType; sportType: string } {
    return normalizeActivitySport(rawType, { type: 'OTHER', sportType: rawType || 'Other' });
}

function formatDurationForIntervals(seconds: number): string {
    const s = Math.max(1, Math.round(seconds));
    if (s < 60) return `${s}s`;
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return rem === 0 ? `${mins}m` : `${mins}m${rem}s`;
}

function formatDistanceForIntervals(meters: number): string {
    const m = Math.max(1, Math.round(meters));
    // Intervals.icu parses bare "m" as MINUTES; meters MUST use "mtr" (or "km").
    if (m < 1000) return `${m}mtr`;
    if (m % 1000 === 0) return `${m / 1000}km`;
    return `${Number((m / 1000).toFixed(2))}km`;
}

function formatPacePerKm(secPerKm: number): string {
    const rounded = Math.max(1, Math.round(secPerKm));
    const mins = Math.floor(rounded / 60);
    const secs = rounded % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Strips duration/distance/repeat/pace tokens (e.g. "6x800m", "400m", "10km", "30s", "5:00")
 * from free-form step labels or workout descriptions so Intervals.icu never misparses a bare
 * "m" inside the label as minutes (which would turn "800m" into an 800-minute workout).
 */
function sanitizeIntervalsLabel(raw: string | null | undefined, fallback: string): string {
    if (!raw) return fallback;
    const cleaned = raw
        .replace(/\b\d+\s*[x×]\s*\d+(?:\.\d+)?\s*(?:km|mtr|meters?|mi|yd|min|sec|hrs?|[hms])?\b/gi, ' ')
        .replace(/\b\d+(?:\.\d+)?\s*(?:km|mtr|meters?|mi|yd|min|sec|hrs?|[hms])\b/gi, ' ')
        .replace(/\b\d{1,2}:\d{2}(?:\/(?:km|mi|100m))?\b/gi, ' ')
        .replace(/[+@]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || fallback;
}

function renderStepsToIntervalsText(steps: StepNode[]): string[] {
    const lines: string[] = [];
    for (const node of steps) {
        if (node.kind === 'repeat') {
            lines.push(`\n${node.times}x`);
            lines.push(...renderStepsToIntervalsText(node.steps));
            if (node.times > 1 && node.setRest) {
                const restDur = node.setRest.type === 'time'
                    ? formatDurationForIntervals(node.setRest.seconds)
                    : node.setRest.type === 'distance'
                        ? formatDistanceForIntervals(node.setRest.meters)
                        : '2m';
                lines.push(`- Recovery ${restDur}`);
            }
            lines.push('');
        } else {
            let dur = '10m';
            if (node.duration.type === 'time') {
                dur = formatDurationForIntervals(node.duration.seconds);
            } else if (node.duration.type === 'distance') {
                dur = formatDistanceForIntervals(node.duration.meters);
            }
            let target = '';
            if (node.target?.type === 'power') {
                if (node.target.ftpPercent != null) {
                    target = ` ${node.target.ftpPercent}%`;
                } else if (node.target.minWatts != null && node.target.maxWatts != null) {
                    target = node.target.minWatts === node.target.maxWatts
                        ? ` ${node.target.minWatts}w`
                        : ` ${node.target.minWatts}-${node.target.maxWatts}w`;
                } else if (node.target.minWatts != null) {
                    target = ` ${node.target.minWatts}w`;
                } else if (node.target.maxWatts != null) {
                    target = ` ${node.target.maxWatts}w`;
                }
            } else if (node.target?.type === 'hr') {
                if (node.target.zone != null) {
                    target = ` Z${node.target.zone} HR`;
                } else if (node.target.minBpm != null && node.target.maxBpm != null) {
                    target = node.target.minBpm === node.target.maxBpm
                        ? ` ${node.target.minBpm}bpm HR`
                        : ` ${node.target.minBpm}-${node.target.maxBpm}bpm HR`;
                } else if (node.target.minBpm != null) {
                    target = ` ${node.target.minBpm}bpm HR`;
                } else if (node.target.maxBpm != null) {
                    target = ` ${node.target.maxBpm}bpm HR`;
                }
            } else if (node.target?.type === 'pace') {
                const unitSuffix = node.target.unit === 'sec_per_100m' ? '/100m' : '/km';
                const minSec = node.target.min;
                const maxSec = node.target.max;
                if (minSec != null && maxSec != null) {
                    const slowerSec = Math.max(minSec, maxSec);
                    const fasterSec = Math.min(minSec, maxSec);
                    const slower = formatPacePerKm(slowerSec);
                    const faster = formatPacePerKm(fasterSec);
                    // Intervals.icu expects pace ranges as slower-faster (low to high intensity)
                    target = slower === faster
                        ? ` ${faster}${unitSuffix} Pace`
                        : ` ${slower}-${faster}${unitSuffix} Pace`;
                } else if (minSec != null) {
                    target = ` ${formatPacePerKm(minSec)}${unitSuffix} Pace`;
                } else if (maxSec != null) {
                    target = ` ${formatPacePerKm(maxSec)}${unitSuffix} Pace`;
                } else if (node.target.zoneLabel) {
                    target = ` ${node.target.zoneLabel} Pace`;
                }
            } else if (node.target?.type === 'rpe' && node.target.value != null) {
                target = ` RPE ${node.target.value}`;
            }
            const label = sanitizeIntervalsLabel(node.label, node.kind);
            lines.push(`- ${label} ${dur}${target}`);
        }
    }
    return lines;
}

export function formatWorkoutForIntervals(workout: {
    description: string;
    workoutType: string;
    sport?: string | null;
    targetDuration?: number | null;
    targetDistance?: number | null;
    structuredSteps?: unknown;
}): string {
    const parsed = workout.structuredSteps
        ? parseStructuredWorkout(workout.structuredSteps, workout.sport || workout.workoutType)
        : null;
    if (parsed && parsed.steps.length > 0) {
        return renderStepsToIntervalsText(parsed.steps).join('\n').trim();
    }
    const label = sanitizeIntervalsLabel(workout.description, workout.workoutType || 'Workout');
    if (workout.targetDuration && workout.targetDuration > 0) {
        const mins = Math.max(1, Math.round(workout.targetDuration / 60));
        return `- ${label} ${mins}m`;
    }
    if (workout.targetDistance && workout.targetDistance > 0) {
        return `- ${label} ${formatDistanceForIntervals(workout.targetDistance)}`;
    }
    return `- ${label} 45m`;
}
