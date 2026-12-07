import { analyzeSeason, type SeasonGoal } from '../season';

function race(id: string, raceDate: string, overrides: Partial<SeasonGoal> = {}): SeasonGoal {
    return { id, name: id, raceDate, raceType: 'MARATHON', isActive: false, ...overrides };
}

describe('analyzeSeason', () => {
    it('classifies the active parent, secondary races and tune-ups, honoring explicit priorities', () => {
        const { events, summary } = analyzeSeason([
            race('Primary', '2026-03-01', { isActive: true, priority: 'PRIMARY' }),
            race('Secondary', '2026-04-15', { parentGoalId: 'Primary', raceType: 'HALF_MARATHON' }),
            race('Short', '2026-05-15', { parentGoalId: 'Primary', raceType: 'TEN_K' }),
            race('Tune-up', '2026-06-15', { priority: 'TUNE_UP' }),
            race('Explicit', '2026-07-15', { isActive: true, priority: 'B' }),
        ]);

        expect(events.map(event => event.priority)).toEqual(['A', 'B', 'C', 'C', 'B']);
        expect(events[1]).toMatchObject({ taperDays: 14, recoveryDays: 10 });
        expect(events[2]).toMatchObject({ taperDays: 7, recoveryDays: 5 });
        expect(summary.aRaceCount).toBe(1);
    });

    it('flags a second marathon during recovery from the first', () => {
        const season = analyzeSeason([
            race('First', '2026-04-01', { isActive: true }),
            race('Second', '2026-04-22'),
        ]);

        expect(season.events[0]).toMatchObject({ taperDays: 21, recoveryDays: 21, recoveryEndDate: '2026-04-22' });
        expect(season.conflicts).toContainEqual(expect.objectContaining({
            type: 'RECOVERY_OVERLAP', severity: 'critical', goalIds: ['First', 'Second'],
        }));
    });

    it('flags a B race inside the taper for an A race', () => {
        const season = analyzeSeason([
            race('Main marathon', '2026-04-26', { priority: 'A' }),
            race('Spring 10K', '2026-04-12', { raceType: 'TEN_K', priority: 'B' }),
        ]);

        expect(season.conflicts).toEqual([expect.objectContaining({
            type: 'TAPER_OVERLAP', severity: 'critical', goalIds: ['Spring 10K', 'Main marathon'],
            message: 'Spring 10K (B) falls within the taper for Main marathon (A).',
        })]);
    });

    it('reports same-day races using the stored calendar date', () => {
        const season = analyzeSeason([
            race('Second', '2026-04-27T01:00:00Z', { raceDateLocal: '2026-04-26' }),
            race('First', '2026-04-26'),
        ]);

        expect(season.conflicts).toEqual([expect.objectContaining({
            type: 'SAME_DAY_RACES', severity: 'critical', goalIds: ['First', 'Second'],
        })]);
    });

    it('sorts a well-spaced season and finds the next race as of the given day', () => {
        const season = analyzeSeason([
            race('Fall', '2026-10-25'),
            race('Spring', '2026-04-26'),
            race('Undated', '', { raceDate: null }),
        ], { asOf: '2026-10-24' });

        expect(season.events.map(event => event.id)).toEqual(['Spring', 'Fall']);
        expect(season.conflicts).toEqual([]);
        expect(season.summary).toMatchObject({
            totalRaces: 2, conflictCount: 0, nextRace: { id: 'Fall', daysUntil: 1 },
        });
    });

    it('returns an empty season for an empty goal list', () => {
        expect(analyzeSeason([])).toEqual({
            events: [], conflicts: [],
            summary: { totalRaces: 0, aRaceCount: 0, conflictCount: 0, nextRace: null },
        });
    });
});
