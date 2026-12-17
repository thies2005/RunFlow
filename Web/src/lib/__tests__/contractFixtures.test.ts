/**
 * @jest-environment node
 */
import fs from 'node:fs';
import path from 'node:path';
import { PlanCreateInputSchema } from '@/lib/services/plan-creation';
import { ImportPlanSchema } from '@/lib/plans/import-schema';
import { parseStructuredWorkout } from '@/lib/plans/structured';
import { buildIntervalsEventPayload } from '@/lib/integrations/intervals';

const FIXTURES_DIR = path.resolve(process.cwd(), '..', 'contracts', 'fixtures');

function readFixture<T = unknown>(name: string): T {
    return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8')) as T;
}

describe('Cross-platform Web <-> Android contract fixtures', () => {
    it('validates create-plan-request.json against PlanCreateInputSchema', () => {
        const raw = readFixture<Record<string, unknown>>('create-plan-request.json');
        const parsed = PlanCreateInputSchema.safeParse(raw);
        expect(parsed.success).toBe(true);
        if (parsed.success) {
            expect(parsed.data.baselineVdot).toBe(48.5);
            expect(parsed.data.baselineFtpWatts).toBe(250);
        }
    });

    it('validates import-plan-request.json against ImportPlanSchema', () => {
        const raw = readFixture<Record<string, unknown>>('import-plan-request.json');
        const parsed = ImportPlanSchema.safeParse(raw);
        expect(parsed.success).toBe(true);
        if (parsed.success) {
            expect(parsed.data.currentVdot).toBe(18.9);
            expect(parsed.data.workouts[0].targetDistance).toBeNull();
            expect(parsed.data.workouts[1].targetHrMinBpm).toBe(0);
        }
    });

    it('parses canonical structured-workout-v2.json and preserves repeat blocks', () => {
        const raw = readFixture('structured-workout-v2.json');
        const parsed = parseStructuredWorkout(raw, 'INTERVALS');
        expect(parsed).not.toBeNull();
        expect(parsed?.version).toBe(2);
        expect(parsed?.steps).toHaveLength(3);
        expect(parsed?.steps[1]).toMatchObject({ kind: 'repeat', times: 4 });
    });

    it('recovers structured-workout-legacy-android.json omitted defaults', () => {
        const raw = readFixture('structured-workout-legacy-android.json');
        const parsed = parseStructuredWorkout(raw, 'INTERVALS');
        expect(parsed).not.toBeNull();
        expect(parsed?.version).toBe(2);
        expect(parsed?.steps[0]).toMatchObject({ kind: 'repeat', times: 3 });
    });

    it('produces Intervals.icu event payload matching intervals-event-payload.json contract', () => {
        const expected = readFixture<Record<string, unknown>>('intervals-event-payload.json');
        const actual = buildIntervalsEventPayload({
            id: 'contract-ride-1',
            description: 'Anaerobic Intervals',
            workoutType: 'RIDE',
            sport: 'BIKE',
            scheduledDate: new Date('2027-01-14T10:00:00Z'),
            scheduledDateLocal: new Date('2027-01-14T00:00:00Z'),
            targetDuration: 120,
            structuredSteps: {
                version: 2,
                source: 'builder',
                steps: [
                    {
                        kind: 'work',
                        duration: { type: 'time', seconds: 120 },
                        target: { type: 'power', zoneLabel: 'Anaerobic' },
                    },
                ],
            },
        });
        expect(actual.category).toBe(expected.category);
        expect(actual.start_date_local).toBe(expected.start_date_local);
        expect(actual.type).toBe(expected.type);
        expect(actual.target).toBe(expected.target);
        expect(actual.external_id).toBe(expected.external_id);
        expect(actual.description).toContain('2m Z6');
    });
});
