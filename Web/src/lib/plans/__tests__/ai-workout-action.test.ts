import {
    aiWorkoutActionSchema,
    splitWorkoutActions,
    WORKOUT_CARD_TOKEN,
} from '../ai-workout-action';

const add = { action: 'add', scheduledDate: '2026-12-15', workoutType: 'TEMPO' };

const fence = (language: string, body: unknown) => `\`\`\`${language}\n${JSON.stringify(body)}\n\`\`\``;

describe('aiWorkoutActionSchema', () => {
    it('accepts a well-formed add and defaults the action to add', () => {
        expect(aiWorkoutActionSchema.parse(add)).toMatchObject({
            action: 'add',
            scheduledDate: '2026-12-15',
            workoutType: 'TEMPO',
        });
        const { action: _action, ...withoutAction } = add;
        expect(aiWorkoutActionSchema.parse(withoutAction).action).toBe('add');
    });

    it('normalizes how models spell enums, dates and numbers', () => {
        expect(aiWorkoutActionSchema.parse({
            ...add,
            action: 'Add',
            workoutType: 'Long Ride',
            phase: 'build',
            scheduledDate: '2026-12-15T00:00:00.000Z',
            targetDistance: '8000',
            targetDuration: 3660.4,
            targetFtpPercent: 88.6,
        })).toMatchObject({
            action: 'add',
            workoutType: 'LONG_RIDE',
            phase: 'BUILD',
            scheduledDate: '2026-12-15',
            targetDistance: 8000,
            // Stored in Int columns.
            targetDuration: 3660,
            targetFtpPercent: 89,
        });
    });

    it('drops an unknown phase instead of discarding the whole workout', () => {
        expect(aiWorkoutActionSchema.parse({ ...add, phase: 'PREP' }).phase).toBeUndefined();
    });

    it('treats empty numeric strings as omitted instead of rejecting the card', () => {
        const parsed = aiWorkoutActionSchema.parse({ ...add, targetDistance: '', targetDuration: '  ' });
        expect(parsed.targetDistance).toBeUndefined();
        expect(parsed.targetDuration).toBeUndefined();
    });

    it.each([
        ['an add without a date', { action: 'add', workoutType: 'EASY' }],
        ['a modification without a workout ID', { action: 'modify', scheduledDate: '2026-12-15' }],
        ['a removal without a workout ID', { action: 'delete' }],
        ['an unknown workout type', { ...add, workoutType: 'RUN' }],
        ['an impossible date', { ...add, scheduledDate: '2026-02-30' }],
        ['year zero', { ...add, scheduledDate: '0000-01-01' }],
        ['a non-numeric duration', { ...add, targetDuration: '60 min' }],
        ['a duration over 24 hours', { ...add, targetDuration: 90000 }],
        ['a workout ID with path characters', { action: 'delete', workoutId: '../workout' }],
        ['a date with malformed trailing garbage', { ...add, scheduledDate: '2026-12-15not-a-date' }],
        ['a no-op modification without editable fields', { action: 'modify', workoutId: 'w-1' }],
    ])('rejects %s', (_case, action) => {
        expect(aiWorkoutActionSchema.safeParse(action).success).toBe(false);
    });

    it('accepts pace bounds, HR zone, and bare-array structuredSteps normalized to v2', () => {
        const parsed = aiWorkoutActionSchema.parse({
            action: 'modify',
            workoutId: 'w-1',
            targetPaceMin: '250',
            targetPaceMax: 265,
            targetHrZone: '4',
            structuredSteps: [
                { kind: 'warmup', duration: { type: 'time', seconds: 600 } },
                { kind: 'work', duration: { type: 'distance', meters: 4000 } },
            ],
        });
        expect(parsed).toMatchObject({
            action: 'modify',
            workoutId: 'w-1',
            targetPaceMin: 250,
            targetPaceMax: 265,
            targetHrZone: 4,
            structuredSteps: {
                version: 2,
                source: 'editor',
                steps: [
                    { kind: 'warmup', duration: { type: 'time', seconds: 600 } },
                    { kind: 'work', duration: { type: 'distance', meters: 4000 } },
                ],
            },
        });
    });
});

describe('splitWorkoutActions', () => {
    const first = { ...add, customName: 'Tempo 1' };
    const second = { ...add, scheduledDate: '2026-12-16', workoutType: 'EASY', customName: 'Tempo 2' };

    it('lifts every valid workout fence in order and leaves a placeholder behind', () => {
        const { cleanText, workouts } = splitWorkoutActions(
            `## Plan\n${fence('workout', first)}\nIn between\n${fence('workout', second)}`,
        );

        expect(workouts.map(workout => workout.customName)).toEqual(['Tempo 1', 'Tempo 2']);
        expect(cleanText).toBe(
            `## Plan\n\n\n${WORKOUT_CARD_TOKEN}0%%\n\n\nIn between\n\n\n${WORKOUT_CARD_TOKEN}1%%\n\n`,
        );
    });

    it('leaves an unreadable workout fence in place as a code block', () => {
        const text = `Plan\n${fence('workout', { action: 'add', workoutType: 'RUN', scheduledDate: '2026-12-15' })}`;

        expect(splitWorkoutActions(text)).toEqual({ cleanText: text, workouts: [] });
    });

    it('lifts a json fence only when it declares a workout action', () => {
        const action = { ...add, action: 'ADD', workoutType: 'Tempo' };
        const other = { name: 'not a workout', scheduledDate: '2026-12-15', workoutType: 'EASY' };
        const { cleanText, workouts } = splitWorkoutActions(
            [fence('json', other), fence('json', action)].join('\n'),
        );

        expect(workouts).toEqual([expect.objectContaining({ action: 'add', workoutType: 'TEMPO' })]);
        expect(cleanText).toContain(fence('json', other));
        expect(cleanText).toContain(`${WORKOUT_CARD_TOKEN}0%%`);
    });

    it('ignores a fence that the model never closed', () => {
        expect(splitWorkoutActions(`\`\`\`workout\n${JSON.stringify(first)}\n`).workouts).toEqual([]);
    });

    it('supports uppercase language tags and inline triple backticks inside notes', () => {
        const withTicks = { ...add, notes: 'Do not use ``` raw fences' };
        const text = `\`\`\`WORKOUT\n${JSON.stringify(withTicks)}\n\`\`\``;
        const { workouts } = splitWorkoutActions(text);
        expect(workouts).toHaveLength(1);
        expect(workouts[0].notes).toBe('Do not use ``` raw fences');
    });
});
