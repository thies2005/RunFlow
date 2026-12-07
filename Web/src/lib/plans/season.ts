import { parseUtcDayKey, shiftUtcDayKey, toUtcDayKey } from '@/lib/health/dates';

type RacePriority = 'A' | 'B' | 'C';

export interface SeasonGoal {
    id: string;
    name: string;
    raceType: string | null;
    sport?: string | null;
    raceDate: Date | string | null;
    raceDateLocal?: Date | string | null;
    planStartDate?: Date | string | null;
    isActive: boolean;
    parentGoalId?: string | null;
    priority?: RacePriority | 'PRIMARY' | 'SECONDARY' | 'TUNE_UP' | 'MILESTONE' | null;
    targetTime?: number | null;
    weeklyMileageGoal?: number | null;
    workoutCount?: number | null;
}

type SeasonConflict = {
    type: 'RECOVERY_OVERLAP' | 'TAPER_OVERLAP' | 'SAME_DAY_RACES';
    severity: 'warning' | 'critical';
    goalIds: [string, string];
    message: string;
};

const DAY_MS = 86_400_000;
const longRaces = new Set([
    'MARATHON', 'FULL_IRONMAN', 'ULTRA', 'FIFTY_K', 'FIFTY_MILE', 'HUNDRED_K',
    'HUNDRED_MILE', 'TWELVE_HOUR', 'TWENTY_FOUR_HOUR', 'BACKYARD_ULTRA',
]);
const mediumRaces = new Set(['HALF_MARATHON', 'HALF_IRONMAN', 'OLYMPIC_TRI']);
const shortRaces = new Set(['FIVE_K', 'TEN_K', '5K', '10K', 'SPRINT_TRI', 'SPRINT']);

function racePriority(goal: SeasonGoal, shortRace: boolean): RacePriority {
    switch (goal.priority) {
        case 'A':
        case 'B':
        case 'C':
            return goal.priority;
        case 'SECONDARY':
            return 'B';
        case 'TUNE_UP':
        case 'MILESTONE':
            return 'C';
        default:
            // PRIMARY is the database default, including for inactive plans.
            if (goal.isActive && !goal.parentGoalId) return 'A';
            return shortRace ? 'C' : 'B';
    }
}

function dayKey(value: Date | string | null | undefined): string | null {
    if (!value || !Number.isFinite(new Date(value).getTime())) return null;
    const day = toUtcDayKey(value);
    return toUtcDayKey(parseUtcDayKey(day)) === day ? day : null;
}

/** Pass an as-of date to resolve countdowns and skip past races in nextRace. */
export function analyzeSeason(goals: readonly SeasonGoal[], { asOf }: { asOf?: Date | string } = {}) {
    const today = dayKey(asOf);
    const events = goals.flatMap(goal => {
        const raceDate = dayKey(goal.raceDateLocal) ?? dayKey(goal.raceDate);
        if (!raceDate) return [];

        const raceType = goal.raceType?.trim().toUpperCase().replace(/[\s-]+/g, '_') ?? '';
        const shortRace = shortRaces.has(raceType);
        const priority = racePriority(goal, shortRace);
        const [taperDays, recoveryDays] = longRaces.has(raceType) ? [21, 21]
            : mediumRaces.has(raceType) ? [14, 10]
            : shortRace ? [7, 5]
            : [10, 7];

        return [{
            id: goal.id,
            name: goal.name,
            raceType: goal.raceType,
            sport: goal.sport,
            raceDate,
            priority,
            daysUntil: today ? (parseUtcDayKey(raceDate).getTime() - parseUtcDayKey(today).getTime()) / DAY_MS : null,
            taperDays,
            taperStartDate: shiftUtcDayKey(raceDate, -taperDays),
            recoveryDays,
            recoveryEndDate: shiftUtcDayKey(raceDate, recoveryDays),
        }];
    }).sort((a, b) => a.raceDate.localeCompare(b.raceDate) || a.id.localeCompare(b.id));

    const conflicts: SeasonConflict[] = [];
    for (const [index, later] of events.entries()) {
        for (const earlier of events.slice(0, index)) {
            const goalIds: [string, string] = [earlier.id, later.id];
            const severity = earlier.priority === 'A' || later.priority === 'A' ? 'critical' : 'warning';
            if (earlier.raceDate === later.raceDate) {
                conflicts.push({
                    type: 'SAME_DAY_RACES', severity: 'critical', goalIds,
                    message: `${earlier.name} and ${later.name} are both scheduled for ${later.raceDate}.`,
                });
                continue;
            }

            if (later.raceDate <= earlier.recoveryEndDate) {
                conflicts.push({
                    type: 'RECOVERY_OVERLAP', severity, goalIds,
                    message: `${later.name} falls within the ${earlier.recoveryDays}-day recovery window after ${earlier.name}.`,
                });
            }

            if (later.taperStartDate <= earlier.raceDate) {
                conflicts.push({
                    type: 'TAPER_OVERLAP', severity, goalIds,
                    message: `${earlier.name} (${earlier.priority}) falls within the taper for ${later.name} (${later.priority}).`,
                });
            } else if (later.taperStartDate <= earlier.recoveryEndDate && later.raceDate > earlier.recoveryEndDate) {
                conflicts.push({
                    type: 'TAPER_OVERLAP', severity, goalIds,
                    message: `Recovery from ${earlier.name} (${earlier.priority}) overlaps the taper window for ${later.name} (${later.priority}).`,
                });
            }
        }
    }

    return {
        events,
        conflicts,
        summary: {
            totalRaces: events.length,
            aRaceCount: events.filter(event => event.priority === 'A').length,
            conflictCount: conflicts.length,
            nextRace: events.find(event => !today || event.raceDate >= today) ?? null,
        },
    };
}

export type SeasonOverview = ReturnType<typeof analyzeSeason>;
