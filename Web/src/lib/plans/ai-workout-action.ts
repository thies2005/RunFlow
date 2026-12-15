import { z } from 'zod';
import { PlanPhase, WorkoutType } from '@/generated/prisma/enums';
import { structuredWorkoutV2Schema } from './structured';

/** The server rejects larger batches, so "Apply All" splits at this size. */
export const MAX_AI_WORKOUT_ACTIONS = 100;

const PHASES = new Set<string>([...Object.values(PlanPhase), 'OFF']);
const ISO_DATE_OR_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

const MODIFY_FIELDS = [
    'scheduledDate',
    'workoutType',
    'customName',
    'description',
    'phase',
    'targetDistance',
    'targetDuration',
    'targetFtpPercent',
    'targetPaceMin',
    'targetPaceMax',
    'targetHrZone',
    'structuredSteps',
    'notes',
] as const;

/**
 * Accepts either a full StructuredWorkoutV2 object or a bare array of StepNode
 * items (wrapping the array into version 2 editor format). Returns null for null
 * and undefined if invalid so a malformed step block doesn't break the card.
 */
export function normalizeStructuredStepsInput(value: unknown): unknown {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) {
        return { version: 2, source: 'editor', steps: value };
    }
    if (typeof value === 'object') {
        const obj = value as Record<string, unknown>;
        if (Array.isArray(obj.steps) && obj.version === undefined) {
            return { version: 2, source: 'editor', ...obj };
        }
        return obj;
    }
    return undefined;
}

/**
 * Models drift in how they spell enums and dates ("Tempo", "LONG RIDE",
 * "2026-12-15T00:00:00Z"). Normalize what can be normalized and drop an
 * unusable phase instead of discarding the whole workout.
 */
function normalizeWorkoutAction(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const item = { ...(value as Record<string, unknown>) };
    if (typeof item.action === 'string') item.action = item.action.trim().toLowerCase();
    for (const field of ['workoutType', 'phase']) {
        if (typeof item[field] === 'string') {
            item[field] = (item[field] as string).trim().toUpperCase().replace(/[\s-]+/g, '_');
        }
    }
    if (typeof item.phase === 'string' && !PHASES.has(item.phase)) delete item.phase;
    if (typeof item.scheduledDate === 'string') {
        const trimmed = item.scheduledDate.trim();
        const match = trimmed.match(ISO_DATE_OR_TIMESTAMP);
        item.scheduledDate = match ? match[1] : trimmed;
    }
    for (const field of [
        'targetDistance',
        'targetDuration',
        'targetFtpPercent',
        'targetPaceMin',
        'targetPaceMax',
        'targetHrZone',
    ]) {
        if (typeof item[field] === 'string') {
            const trimmed = (item[field] as string).trim();
            item[field] = trimmed === '' ? undefined : Number(trimmed);
        }
    }
    if (item.structuredSteps !== undefined) {
        const normalized = normalizeStructuredStepsInput(item.structuredSteps);
        if (normalized === null) {
            item.structuredSteps = null;
        } else if (normalized !== undefined) {
            const parsedSteps = structuredWorkoutV2Schema.safeParse(normalized);
            item.structuredSteps = parsedSteps.success ? parsedSteps.data : undefined;
        } else {
            delete item.structuredSteps;
        }
    }
    return item;
}

export const aiWorkoutActionSchema = z.preprocess(
    normalizeWorkoutAction,
    z.object({
        action: z.enum(['add', 'modify', 'delete']).default('add'),
        workoutId: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
        scheduledDate: z.iso.date().refine(date => !date.startsWith('0000-')).optional(),
        workoutType: z.enum(WorkoutType).optional(),
        customName: z.string().trim().max(160).nullable().optional(),
        description: z.string().trim().max(1000).nullable().optional(),
        // targetDuration, targetFtpPercent, and targetHrZone are Int columns.
        targetDistance: z.number().min(0).max(300000).nullable().optional(),
        targetDuration: z.number().min(0).max(86400).transform(Math.round).nullable().optional(),
        targetFtpPercent: z.number().min(20).max(250).transform(Math.round).nullable().optional(),
        targetPaceMin: z.number().min(60).max(1800).nullable().optional(),
        targetPaceMax: z.number().min(60).max(1800).nullable().optional(),
        targetHrZone: z.number().min(1).max(6).transform(Math.round).nullable().optional(),
        structuredSteps: structuredWorkoutV2Schema.nullable().optional(),
        phase: z.enum({ ...PlanPhase, OFF: 'OFF' }).optional(),
        notes: z.string().trim().max(1000).nullable().optional(),
    }).refine(
        item => item.action === 'add' ? Boolean(item.scheduledDate) : Boolean(item.workoutId),
        'Adds require a date and edits or removals require a workout ID.',
    ).refine(
        item => item.action !== 'modify' || MODIFY_FIELDS.some(field => item[field] !== undefined),
        'Modifications require at least one field to change.',
    ),
);

export type AiWorkoutAction = z.infer<typeof aiWorkoutActionSchema>;

/** Placeholder that `splitWorkoutActions` leaves in the prose for each workout card. */
export const WORKOUT_CARD_TOKEN = '%%WORKOUT_CARD_';

/**
 * Lifts the workout actions out of a model reply. Valid ```workout fences
 * (and ```json fences that hold a workout action) become placeholders that
 * the caller renders as cards; everything else is returned untouched so it
 * still shows as a code block.
 */
export function splitWorkoutActions(text: string): { cleanText: string; workouts: AiWorkoutAction[] } {
    const workouts: AiWorkoutAction[] = [];
    const cleanText = text.replace(
        /^```(workout|json)[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gmi,
        (fence, language: string, body: string) => {
            let raw: unknown;
            try {
                raw = JSON.parse(body.trim());
            } catch {
                return fence;
            }
            const parsed = aiWorkoutActionSchema.safeParse(raw);
            if (!parsed.success) return fence;
            const declaresAction = raw !== null && typeof raw === 'object' && 'action' in raw;
            if (language.toLowerCase() !== 'workout' && !declaresAction) return fence;
            workouts.push(parsed.data);
            return `\n\n${WORKOUT_CARD_TOKEN}${workouts.length - 1}%%\n\n`;
        },
    );
    return { cleanText, workouts };
}
