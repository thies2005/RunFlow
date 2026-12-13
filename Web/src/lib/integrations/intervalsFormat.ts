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
                const lo = node.target.min != null ? formatPacePerKm(node.target.min) : null;
                const hi = node.target.max != null ? formatPacePerKm(node.target.max) : null;
                if (lo != null && hi != null) {
                    target = lo === hi
                        ? ` ${lo}${unitSuffix} Pace`
                        : ` ${lo}-${hi}${unitSuffix} Pace`;
                } else if (lo != null) {
                    target = ` ${lo}${unitSuffix} Pace`;
                } else if (hi != null) {
                    target = ` ${hi}${unitSuffix} Pace`;
                } else if (node.target.zoneLabel) {
                    target = ` ${node.target.zoneLabel} Pace`;
                }
            } else if (node.target?.type === 'rpe' && node.target.value != null) {
                target = ` RPE ${node.target.value}`;
            }
            lines.push(`- ${node.label || node.kind} ${dur}${target}`);
        }
    }
    return lines;
}

export function formatWorkoutForIntervals(workout: {
    description: string;
    workoutType: string;
    sport?: string | null;
    targetDuration?: number | null;
    structuredSteps?: unknown;
}): string {
    const parsed = workout.structuredSteps
        ? parseStructuredWorkout(workout.structuredSteps, workout.sport || workout.workoutType)
        : null;
    if (parsed && parsed.steps.length > 0) {
        return renderStepsToIntervalsText(parsed.steps).join('\n').trim();
    }
    const mins = workout.targetDuration ? Math.max(10, Math.round(workout.targetDuration / 60)) : 45;
    return `- ${workout.description || workout.workoutType} ${mins}m`;
}
