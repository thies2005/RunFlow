import type { ActivityType } from '@/generated/prisma/browser';
import {
    parseStructuredWorkout,
    resolveWorkoutSport,
    type Duration,
    type StepNode,
    type StructuredStep,
} from '@/lib/plans/structured';
import { normalizeActivitySport } from '@/lib/activities/sport';
import type { TrainingPaces } from '@/lib/metrics/vdot';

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

export type IntervalsTargetMode = 'pace' | 'hr' | 'power' | 'notes';

export interface FormatIntervalsOptions {
    trainingPaces?: TrainingPaces | null;
}

const WALK_RE = /\bwalk(?:ing)?\b/i;
const WALK_PACE_RANGE = '12:00-9:30/km Pace';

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

function formatPaceMMSS(sec: number): string {
    const rounded = Math.max(1, Math.round(sec));
    const mins = Math.floor(rounded / 60);
    const secs = rounded % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatPaceRange(secA: number, secB: number, isSwim: boolean): string {
    const slowerSec = Math.max(Math.round(secA), Math.round(secB));
    const fasterSec = Math.min(Math.round(secA), Math.round(secB));
    const slower = formatPaceMMSS(slowerSec);
    const faster = formatPaceMMSS(fasterSec);
    if (isSwim) {
        // Swim pace ranges require /100m on BOTH bounds for Intervals.icu parser reliability
        return slower === faster
            ? `${faster}/100m Pace`
            : `${slower}/100m-${faster}/100m Pace`;
    }
    return slower === faster
        ? `${faster}/km Pace`
        : `${slower}-${faster}/km Pace`;
}

function formatDurationToken(duration: Duration): string {
    if (duration.type === 'time') return formatDurationForIntervals(duration.seconds);
    if (duration.type === 'distance') return formatDistanceForIntervals(duration.meters);
    // Garmin honors open lap press; Huawei falls back to the 10m duration
    return 'press lap 10m';
}

function isWalkStep(step: StructuredStep): boolean {
    const combined = `${step.label ?? ''} ${step.note ?? ''}`;
    return WALK_RE.test(combined);
}

function defaultStepLabel(kind: StructuredStep['kind']): string {
    switch (kind) {
        case 'warmup':
            return 'Warmup';
        case 'work':
            return 'Work';
        case 'recovery':
            return 'Recovery';
        case 'cooldown':
            return 'Cooldown';
        case 'steady':
            return 'Steady';
        case 'transition':
            return 'Transition';
    }
}

/**
 * Strips any token Intervals.icu's plain-text workout parser treats as a target,
 * duration, distance, cadence, ramp, or directive (e.g. "Z2", "6x800m", "400m",
 * "5'", "30\"", "90 rpm", "100 w", "70%", "LTHR", "free", "maxeffort") so cue text
 * can never hijack a step's parsed duration or target.
 */
export function sanitizeIntervalsLabel(raw: string | null | undefined, fallback: string): string {
    if (!raw) return fallback;
    const cleaned = raw
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/<!>/g, ' ')
        .replace(/\b\d+\^/g, ' ')
        .replace(/^[\s\-#*•]+/, '')
        .replace(/\b\d+\s*[x×]\s*$/i, '')
        // Smoothing & step directives first so "hr=10s" / "intensity=rest" aren't left half-stripped
        .replace(/\b(?:hr|power|pace)=\d+s\b/gi, ' ')
        .replace(/\bintensity=[a-z]+\b/gi, ' ')
        .replace(/\bpress\s+lap\b/gi, ' ')
        // Repeat expressions like 6x800m, 4x5mins, 8x(400m/100m)
        .replace(/\b\d+\s*[x×]\s*(?=\()/gi, ' ')
        .replace(/\b\d+\s*[x×]\s*\d+(?:\.\d+)?\s*(?:km|mtr|meters?|mi|yds?|y|mins?|secs?|hrs?|[hms])?\b/gi, ' ')
        // Compound durations like 1h2m30s, 1m30s, 1m30, 5'30", 5', 30"
        .replace(/\b\d+h\d+m(?:\d+s)?\b/gi, ' ')
        .replace(/\b\d+m\d+s?\b/gi, ' ')
        .replace(/\b\d+'\d*"?/g, ' ')
        .replace(/\b\d+"/g, ' ')
        // Bare durations/distances like 400m, 5-min, 5 min, 10km, 200 meters, 4.5mi, 100yd
        .replace(/\b\d+(?:\.\d+)?[-\s]*(?:km|mtr|meters?|mi|yds?|y|mins?|secs?|hrs?|[hms])\b/gi, ' ')
        // Pace ranges or single paces like 5:30-5:00/km, 5:00/100m
        .replace(/\b\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?(?:\/(?:km|mi|100m|100y|500m|400m|250m))?\b/gi, ' ')
        .replace(/\/(?:km|mi|100m|100y|500m|400m|250m)\b/gi, ' ')
        // Zone markers like Z2, Z1-Z2, Z3-4
        .replace(/\bZ[1-7](?:\s*[-–]\s*Z?[1-7])?\b/gi, ' ')
        // Daniels single-letter pace labels when followed by "pace"
        .replace(/\b[EMTIR]\s+pace\b/gi, ' ')
        // Power / HR / cadence / percentage tokens (including ranges like 70-80%, 140-155 bpm, 200-220w, 85-95 rpm)
        .replace(/\b(?:\d+(?:\.\d+)?\s*[-–]\s*)?\d+(?:\.\d+)?\s*(?:%|(?:watts?|w|rpm|bpm)\b)/gi, ' ')
        // Remaining parser keywords (and bare FTP left over after stripping % FTP)
        .replace(/\b(?:LTHR|MMP|FTP|maxeffort|free|ramp)\b/gi, ' ')
        .replace(/[+@]/g, ' ')
        .replace(/\(\s*\)/g, ' ')
        .replace(/\s*[-–/]+\s*$/g, '')
        .replace(/^\s*[-–/]+\s*/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || fallback;
}

function rpeToHrZone(rpe: number): number {
    if (rpe <= 3) return 1;
    if (rpe <= 5) return 2;
    if (rpe <= 7) return 3;
    if (rpe <= 8) return 4;
    return 5;
}

function collectAllSteps(nodes: StepNode[]): StructuredStep[] {
    const out: StructuredStep[] = [];
    for (const n of nodes) {
        if (n.kind === 'repeat') {
            out.push(...collectAllSteps(n.steps));
        } else {
            out.push(n);
        }
    }
    return out;
}

function hasExplicitPaceTarget(step: StructuredStep): boolean {
    if (step.target?.type !== 'pace') return false;
    return (
        step.target.min != null ||
        step.target.max != null ||
        Boolean(step.target.zoneLabel && step.target.zoneLabel.trim().length > 0)
    );
}

function powerZoneLabel(label?: string): string | undefined {
    const upper = label?.trim().toUpperCase();
    if (!upper) return;
    const percent = upper.match(/(\d+(?:\.\d+)?)\s*%/);
    if (percent) return `${percent[1]}%`;
    const zone = upper.match(/Z[1-7]/);
    if (zone) return zone[0];
    if (upper.includes('RECOVERY')) return 'Z1';
    if (upper.includes('ANAEROBIC')) return 'Z6';
    if (/ENDURANCE|AEROBIC/.test(upper)) return 'Z2';
    if (upper.includes('TEMPO')) return 'Z3';
    if (/THRESHOLD|FTP/.test(upper)) return 'Z4';
    if (upper.includes('VO2')) return 'Z5';
    if (/SPRINT|NEUROMUSCULAR/.test(upper)) return 'Z7';
}

function hasExplicitPowerTarget(step: StructuredStep): boolean {
    if (step.target?.type !== 'power') return false;
    return (
        step.target.ftpPercent != null ||
        step.target.minWatts != null ||
        step.target.maxWatts != null ||
        powerZoneLabel(step.target.zoneLabel) !== undefined
    );
}

/**
 * Resolves a single target mode for the entire workout so Huawei, COROS, Wahoo,
 * and Garmin watches never receive mixed HR + Pace or Power + Pace targets.
 */
export function resolveWorkoutTargetMode(
    steps: StepNode[],
    resolvedSport: 'RUN' | 'BIKE' | 'SWIM' | 'STRENGTH'
): IntervalsTargetMode {
    if (resolvedSport === 'STRENGTH') return 'notes';
    const all = collectAllSteps(steps);
    const main = all.filter((s) => s.kind === 'work' || s.kind === 'steady');
    const pool = main.length > 0 ? main : all;

    if (resolvedSport === 'BIKE') {
        if (pool.some(hasExplicitPowerTarget) || all.some(hasExplicitPowerTarget)) {
            return 'power';
        }
        return 'hr';
    }
    if (resolvedSport === 'SWIM') {
        if (pool.some(hasExplicitPaceTarget) || all.some(hasExplicitPaceTarget)) {
            return 'pace';
        }
        return 'hr';
    }
    // RUN / WALK / HIKE
    if (pool.some(hasExplicitPaceTarget)) return 'pace';
    // If main steps had no explicit target at all, check remaining steps for pace
    const mainHasAnyTarget = pool.some(
        (s) => (s.target != null && s.target.type !== 'free') || s.hrZone != null
    );
    if (!mainHasAnyTarget && all.some(hasExplicitPaceTarget)) return 'pace';
    return 'hr';
}

function findSlowestWorkPaceSec(steps: StepNode[]): number | null {
    const all = collectAllSteps(steps);
    let slowest: number | null = null;
    for (const s of all) {
        if ((s.kind === 'work' || s.kind === 'steady') && s.target?.type === 'pace' && s.target.unit !== 'sec_per_100m') {
            const candidate = s.target.max ?? s.target.min ?? null;
            if (candidate != null && candidate > 0) {
                slowest = slowest == null ? candidate : Math.max(slowest, candidate);
            }
        }
    }
    return slowest;
}

/**
 * Resolves a Daniels letter (E/M/T/I/R) or zone label (Z1-Z6) into either
 * the athlete's real Analytics TrainingPaces range (preferred) or a valid
 * Intervals.icu `Z# Pace` fallback when no athlete TrainingPaces are available.
 */
function resolvePaceZoneLabel(
    rawLabel: string,
    isSwim: boolean,
    trainingPaces?: TrainingPaces | null
): string {
    const key = rawLabel.trim().toUpperCase().replace(/\s+PACE$/i, '');
    if (!isSwim && trainingPaces && trainingPaces.easy.max > 0 && trainingPaces.easy.min > 0) {
        switch (key) {
            case 'Z1':
            case 'RECOVERY':
            case 'REC': {
                const easySlow = trainingPaces.easy.max;
                return formatPaceRange(Math.round(easySlow * 1.12), easySlow, false);
            }
            case 'E':
            case 'Z2':
            case 'EASY':
                return formatPaceRange(trainingPaces.easy.max, trainingPaces.easy.min, false);
            case 'M':
            case 'Z3':
            case 'MARATHON':
                return formatPaceRange(trainingPaces.marathon + 5, trainingPaces.marathon - 5, false);
            case 'T':
            case 'Z4':
            case 'THRESHOLD':
            case 'TEMPO':
                return formatPaceRange(trainingPaces.threshold + 5, trainingPaces.threshold - 5, false);
            case 'I':
            case 'Z5':
            case 'INTERVAL':
            case 'VO2':
                return formatPaceRange(trainingPaces.interval + 5, trainingPaces.interval - 5, false);
            case 'R':
            case 'Z6':
            case 'REPETITION':
            case 'REP':
                return formatPaceRange(trainingPaces.repetition + 5, trainingPaces.repetition - 5, false);
        }
    }
    switch (key) {
        case 'RECOVERY':
        case 'REC':
            return 'Z1 Pace';
        case 'E':
        case 'EASY':
            return 'Z2 Pace';
        case 'M':
        case 'MARATHON':
            return 'Z3 Pace';
        case 'T':
        case 'THRESHOLD':
        case 'TEMPO':
            return 'Z4 Pace';
        case 'I':
        case 'INTERVAL':
        case 'VO2':
            return 'Z5 Pace';
        case 'R':
        case 'REPETITION':
        case 'REP':
            return 'Z6 Pace';
        default:
            if (/^Z[1-6]$/.test(key)) return `${key} Pace`;
            return 'Z2 Pace';
    }
}

function resolveAnalyticsJogRecoveryPace(
    trainingPaces: TrainingPaces | null | undefined,
    slowestWorkPaceSec: number | null,
    isSwim: boolean
): string {
    if (isSwim) return 'Z1 Pace';
    if (trainingPaces && trainingPaces.easy.max > 0) {
        const easySlow = trainingPaces.easy.max;
        const recSlow = Math.round(easySlow * 1.12);
        return formatPaceRange(recSlow, easySlow, false);
    }
    if (slowestWorkPaceSec != null && slowestWorkPaceSec > 0) {
        const fast = Math.min(780, Math.max(360, Math.round(slowestWorkPaceSec * 1.25)));
        const slow = Math.min(780, Math.max(fast + 15, Math.round(slowestWorkPaceSec * 1.55)));
        return formatPaceRange(slow, fast, false);
    }
    return 'Z1 Pace';
}

function resolveAnalyticsEasyPace(
    trainingPaces: TrainingPaces | null | undefined,
    slowestWorkPaceSec: number | null,
    isSwim: boolean
): string {
    if (isSwim) return 'Z2 Pace';
    if (trainingPaces && trainingPaces.easy.max > 0 && trainingPaces.easy.min > 0) {
        return formatPaceRange(trainingPaces.easy.max, trainingPaces.easy.min, false);
    }
    if (slowestWorkPaceSec != null && slowestWorkPaceSec > 0) {
        const fast = Math.min(780, Math.max(360, Math.round(slowestWorkPaceSec * 1.2)));
        const slow = Math.min(780, Math.max(fast + 15, Math.round(slowestWorkPaceSec * 1.38)));
        return formatPaceRange(slow, fast, false);
    }
    return 'Z2 Pace';
}

function coerceTargetForMode(
    step: StructuredStep,
    mode: IntervalsTargetMode,
    isSwim: boolean,
    trainingPaces: TrainingPaces | null | undefined,
    slowestWorkPaceSec: number | null
): string {
    if (mode === 'power') {
        if (step.target?.type === 'power') {
            if (step.target.ftpPercent != null) return `${step.target.ftpPercent}%`;
            if (step.target.minWatts != null && step.target.maxWatts != null) {
                return step.target.minWatts === step.target.maxWatts
                    ? `${step.target.minWatts}w`
                    : `${Math.min(step.target.minWatts, step.target.maxWatts)}-${Math.max(step.target.minWatts, step.target.maxWatts)}w`;
            }
            if (step.target.minWatts != null) return `${step.target.minWatts}w`;
            if (step.target.maxWatts != null) return `${step.target.maxWatts}w`;
            const zone = powerZoneLabel(step.target.zoneLabel);
            if (zone) return zone;
        }
        if (step.kind === 'recovery' || step.kind === 'transition') return '50%';
        if (step.kind === 'warmup' || step.kind === 'cooldown') return '55%';
        return '65%';
    }

    if (mode === 'hr') {
        if (step.target?.type === 'hr') {
            if (step.target.minBpm != null && step.target.maxBpm != null) {
                const lo = Math.min(step.target.minBpm, step.target.maxBpm);
                const hi = Math.max(step.target.minBpm, step.target.maxBpm);
                return lo === hi ? `${lo}bpm HR` : `${lo}-${hi}bpm HR`;
            }
            if (step.target.minBpm != null) return `${step.target.minBpm}bpm HR`;
            if (step.target.maxBpm != null) return `${step.target.maxBpm}bpm HR`;
            if (step.target.zone != null) return `Z${step.target.zone} HR`;
        }
        if (step.hrZone != null) return `Z${step.hrZone} HR`;
        if (step.target?.type === 'rpe' && step.target.value != null) {
            return `Z${rpeToHrZone(step.target.value)} HR`;
        }
        if (step.kind === 'warmup' || step.kind === 'cooldown' || step.kind === 'recovery' || step.kind === 'transition' || isWalkStep(step)) {
            return 'Z1 HR';
        }
        return 'Z2 HR';
    }

    // mode === 'pace'
    if (step.target?.type === 'pace') {
        const stepIsSwim = isSwim || step.target.unit === 'sec_per_100m';
        const minSec = step.target.min;
        const maxSec = step.target.max;
        if (minSec != null && maxSec != null) {
            return formatPaceRange(minSec, maxSec, stepIsSwim);
        }
        if (minSec != null) return formatPaceRange(minSec, minSec, stepIsSwim);
        if (maxSec != null) return formatPaceRange(maxSec, maxSec, stepIsSwim);
        if (step.target.zoneLabel) {
            return resolvePaceZoneLabel(step.target.zoneLabel, stepIsSwim, trainingPaces);
        }
    }

    // Coerce non-pace step in a Pace-locked run
    if (!isSwim && isWalkStep(step)) {
        return WALK_PACE_RANGE;
    }
    if (step.kind === 'recovery' || step.kind === 'transition') {
        return resolveAnalyticsJogRecoveryPace(trainingPaces, slowestWorkPaceSec, isSwim);
    }
    if (step.kind === 'warmup' || step.kind === 'cooldown') {
        return resolveAnalyticsEasyPace(trainingPaces, slowestWorkPaceSec, isSwim);
    }
    // Work / steady step with HR or RPE hint in a Pace-locked run -> map to Analytics pace zone
    const zoneHint =
        step.target?.type === 'hr' && step.target.zone != null
            ? step.target.zone
            : step.hrZone ?? (step.target?.type === 'rpe' ? rpeToHrZone(step.target.value) : null);
    if (zoneHint != null) {
        return resolvePaceZoneLabel(`Z${Math.min(6, Math.max(1, zoneHint))}`, isSwim, trainingPaces);
    }
    return resolveAnalyticsEasyPace(trainingPaces, slowestWorkPaceSec, isSwim);
}

function makeSetRestStep(duration: Duration): StructuredStep {
    return {
        kind: 'recovery',
        label: 'Recovery',
        duration,
    };
}

function containsNestedRepeat(nodes: StepNode[]): boolean {
    return nodes.some((n) => n.kind === 'repeat');
}

/**
 * Normalizes repeat groups for Intervals.icu + Huawei compatibility:
 * - Flattens nested repeats (Intervals.icu does not support nested repeat blocks)
 *   while preserving innermost 2+ step repeat blocks and inserting setRest between sets.
 * - Unrolls 1-step repeat blocks and times <= 1 repeats (Huawei ignores repeat counts on 1-step blocks).
 */
function normalizeRepeatNodes(nodes: StepNode[], depth = 0): StepNode[] {
    if (depth > 4) return [];
    const out: StepNode[] = [];
    for (const node of nodes) {
        if (node.kind !== 'repeat') {
            out.push(node);
            continue;
        }
        const times = Math.max(1, Math.min(100, Math.round(node.times)));
        const normalizedChildren = normalizeRepeatNodes(node.steps, depth + 1);
        if (normalizedChildren.length === 0) continue;

        // If children contain a repeat (nested repeat), unroll this outer repeat
        if (containsNestedRepeat(normalizedChildren)) {
            for (let i = 0; i < times; i++) {
                out.push(...normalizedChildren);
                if (i < times - 1 && node.setRest) {
                    out.push(makeSetRestStep(node.setRest));
                }
            }
            continue;
        }

        // Single-rep or single-step repeat -> unroll into flat steps (Huawei drops 1-step repeat counts)
        if (times <= 1 || normalizedChildren.length <= 1) {
            for (let i = 0; i < times; i++) {
                out.push(...normalizedChildren);
                if (i < times - 1 && node.setRest) {
                    out.push(makeSetRestStep(node.setRest));
                }
            }
            continue;
        }

        // Clean 2+ step repeat with times >= 2
        if (node.setRest) {
            // Repeat only sets followed by rest. Huawei drops 1x blocks.
            const steps = [...normalizedChildren, makeSetRestStep(node.setRest)];
            if (times === 2) out.push(...steps);
            else out.push({ kind: 'repeat', times: times - 1, steps, label: node.label });
            out.push(...normalizedChildren);
        } else {
            out.push({
                kind: 'repeat',
                times,
                steps: normalizedChildren,
                label: node.label,
            });
        }
    }
    return out;
}

function formatStrengthStepLine(s: StructuredStep): string {
    const label = (s.label || defaultStepLabel(s.kind)).replace(/[\r\n]+/g, ' ').trim();
    const dur =
        s.duration.type === 'time'
            ? formatDurationForIntervals(s.duration.seconds)
            : s.duration.type === 'distance'
              ? formatDistanceForIntervals(s.duration.meters)
              : 'lap';
    const note = s.note ? ` (${s.note.replace(/[\r\n]+/g, ' ').trim()})` : '';
    return `${label} ${dur}${note}`;
}

function formatStrengthNodes(nodes: StepNode[], indent = '', depth = 0): string[] {
    if (depth > 4) return [];
    const lines: string[] = [];
    for (const node of nodes) {
        if (node.kind === 'repeat') {
            const times = Math.max(1, Math.min(100, Math.round(node.times)));
            const childLines = formatStrengthNodes(node.steps, `${indent}  `, depth + 1);
            if (childLines.length === 0) continue;
            if (times > 1) {
                const restSuffix = node.setRest
                    ? ` (rest ${formatStrengthStepLine(makeSetRestStep(node.setRest))})`
                    : '';
                lines.push(`${indent}${times}x:${restSuffix}`);
                lines.push(...childLines);
            } else {
                lines.push(...formatStrengthNodes(node.steps, indent, depth + 1));
            }
        } else {
            lines.push(`${indent}${formatStrengthStepLine(node)}`);
        }
    }
    return lines;
}

function formatStrengthNotes(steps: StepNode[], fallbackDescription: string): string {
    const lines = formatStrengthNodes(steps);
    if (lines.length === 0) return fallbackDescription.trim();
    return lines.join('\n').trim();
}

function renderSingleStep(
    step: StructuredStep,
    mode: IntervalsTargetMode,
    isSwim: boolean,
    trainingPaces: TrainingPaces | null | undefined,
    slowestWorkPaceSec: number | null
): string {
    let label = sanitizeIntervalsLabel(step.label, defaultStepLabel(step.kind));
    if (step.target?.type === 'rpe' && step.target.value != null && !/\bRPE\s+\d/i.test(label)) {
        label = `${label} RPE ${formatNumForRpe(step.target.value)}`;
    }
    const dur = formatDurationToken(step.duration);
    const target = coerceTargetForMode(step, mode, isSwim, trainingPaces, slowestWorkPaceSec);
    const isRestStep = step.kind === 'recovery' || step.kind === 'transition';
    const restSuffix = isRestStep ? ' intensity=rest' : '';
    return `- ${label} ${dur} ${target}${restSuffix}`;
}

function formatNumForRpe(value: number): string {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function renderStepsToIntervalsText(
    steps: StepNode[],
    resolvedSport: 'RUN' | 'BIKE' | 'SWIM' | 'STRENGTH',
    trainingPaces?: TrainingPaces | null,
    fallbackDescription = ''
): string {
    const mode = resolveWorkoutTargetMode(steps, resolvedSport);
    if (mode === 'notes') {
        return formatStrengthNotes(steps, fallbackDescription);
    }

    const isSwim = resolvedSport === 'SWIM';
    const slowestWorkPaceSec = mode === 'pace' && !isSwim ? findSlowestWorkPaceSec(steps) : null;
    const normalized = normalizeRepeatNodes(steps);

    const blocks: string[] = [];
    let currentFlat: string[] = [];

    const flushFlat = () => {
        if (currentFlat.length > 0) {
            blocks.push(currentFlat.join('\n'));
            currentFlat = [];
        }
    };

    for (const node of normalized) {
        if (node.kind === 'repeat') {
            flushFlat();
            const childLines = (node.steps as StructuredStep[]).map((s) =>
                renderSingleStep(s, mode, isSwim, trainingPaces, slowestWorkPaceSec)
            );
            blocks.push(`${node.times}x\n${childLines.join('\n')}`);
        } else {
            currentFlat.push(renderSingleStep(node, mode, isSwim, trainingPaces, slowestWorkPaceSec));
        }
    }
    flushFlat();

    return blocks.join('\n\n').trim();
}

export type IntervalsEventTarget = 'PACE' | 'HR' | 'POWER';

export interface ExportWorkout {
    workoutType: string;
    sport?: string | null;
    structuredSteps?: unknown;
    targetDuration?: number | null;
    targetDistance?: number | null;
    targetPace?: number | null;
    targetPaceMinSecondsPerKm?: number | null;
    targetPaceMaxSecondsPerKm?: number | null;
    targetPaceZoneLabel?: string | null;
    targetHrZone?: number | null;
    targetHrZoneLabel?: string | null;
    targetHrMinBpm?: number | null;
    targetHrMaxBpm?: number | null;
    targetPowerWatts?: number | null;
    targetPowerMinWatts?: number | null;
    targetPowerMaxWatts?: number | null;
    targetPowerZone?: number | null;
    targetFtpPercent?: number | null;
    targetCadenceRpm?: number | null;
    targetRpe?: number | null;
}

function positive(value?: number | null) {
    return value != null && Number.isFinite(value) && value > 0 ? value : undefined;
}

function scalarTarget(w: ExportWorkout, sport: string, paces?: TrainingPaces | null):
    { mode?: IntervalsEventTarget; text: string } {
    if (sport === 'BIKE') {
        const ftp = positive(w.targetFtpPercent);
        if (ftp) return { mode: 'POWER', text: `${ftp}%` };
        const watts = [w.targetPowerMinWatts, w.targetPowerMaxWatts].map(positive).filter(v => v !== undefined);
        const low = watts.length ? Math.min(...watts) : positive(w.targetPowerWatts);
        const high = watts.length ? Math.max(...watts) : low;
        if (low) return { mode: 'POWER', text: low === high ? `${low}w` : `${low}-${high}w` };
        const zone = positive(w.targetPowerZone);
        if (zone && zone <= 7 && Number.isInteger(zone)) return { mode: 'POWER', text: `Z${zone}` };
    } else {
        const min = positive(w.targetPaceMinSecondsPerKm);
        const max = positive(w.targetPaceMaxSecondsPerKm);
        const pace = min ?? max ?? positive(w.targetPace);
        if (pace) return { mode: 'PACE', text: formatPaceRange(pace, max ?? pace, sport === 'SWIM') };
        const label = w.targetPaceZoneLabel?.trim().toUpperCase().replace(/\s+PACE$/, '');
        if (label && /^(Z[1-6]|[EMTIR]|RECOVERY|REC|EASY|MARATHON|THRESHOLD|TEMPO|INTERVAL|VO2|REPETITION|REP)$/.test(label)) {
            return { mode: 'PACE', text: resolvePaceZoneLabel(label, sport === 'SWIM', paces) };
        }
    }
    const bpm = [w.targetHrMinBpm, w.targetHrMaxBpm].map(positive).filter(v => v !== undefined);
    if (bpm.length) {
        const low = Math.min(...bpm), high = Math.max(...bpm);
        return { mode: 'HR', text: low === high ? `${low}bpm HR` : `${low}-${high}bpm HR` };
    }
    const zone = positive(w.targetHrZone) ?? Number(w.targetHrZoneLabel?.match(/^Z([1-6])\b/i)?.[1]);
    if (zone && zone <= 6 && Number.isInteger(zone)) return { mode: 'HR', text: `Z${zone} HR` };
    const rpe = positive(w.targetRpe);
    if (rpe && rpe <= 10) return { mode: 'HR', text: `Z${rpeToHrZone(rpe)} HR` };
    return { text: '' };
}

function exportSteps(raw: unknown, sport: ReturnType<typeof resolveWorkoutSport>) {
    const steps = parseStructuredWorkout(raw, sport)?.steps ?? [];
    const leaves = collectAllSteps(steps);
    // Legacy parsers synthesize lap presses for entries without timing.
    const legacy = Array.isArray(raw) || (raw && typeof raw === 'object' && 'version' in raw && raw.version === 1);
    if (!leaves.length || (legacy && leaves.some(s => s.duration.type === 'lap_press'))) return [];
    return steps;
}

export function resolveIntervalsEventTarget(workout: ExportWorkout): IntervalsEventTarget | undefined {
    const sport = resolveWorkoutSport(workout.workoutType, workout.sport);
    if (sport === 'STRENGTH') return undefined;
    const steps = exportSteps(workout.structuredSteps, sport);
    if (steps.length) return resolveWorkoutTargetMode(steps, sport).toUpperCase() as IntervalsEventTarget;
    if (positive(workout.targetDuration) || positive(workout.targetDistance)) return scalarTarget(workout, sport).mode;
}

export function formatWorkoutForIntervals(
    workout: ExportWorkout & { description: string; customName?: string | null },
    options?: FormatIntervalsOptions
): string {
    const sport = resolveWorkoutSport(workout.workoutType, workout.sport);
    const steps = exportSteps(workout.structuredSteps, sport);
    const description = workout.description || workout.customName || workout.workoutType;
    if (steps.length) return renderStepsToIntervalsText(steps, sport, options?.trainingPaces, description);
    if (sport === 'STRENGTH') return (description || 'Strength').trim();

    const label = sanitizeIntervalsLabel(workout.description || workout.customName, workout.workoutType || 'Workout').slice(0, 80);
    const seconds = positive(workout.targetDuration);
    const meters = positive(workout.targetDistance);
    const duration = seconds ? formatDurationForIntervals(seconds) : meters ? formatDistanceForIntervals(meters) : '';
    const target = scalarTarget(workout, sport, options?.trainingPaces);
    const cadence = sport === 'BIKE' && positive(workout.targetCadenceRpm);
    const rpe = positive(workout.targetRpe);
    return [duration && '-', label, rpe && rpe <= 10 && `RPE ${rpe}`, duration, target.text, cadence && `${cadence}rpm`]
        .filter(Boolean).join(' ');
}
