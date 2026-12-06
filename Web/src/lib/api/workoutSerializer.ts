import { inferSport } from '@/lib/plans/descriptions';

const INTENSITY_NOTE_PREFIX = '[auto] intensity:';

export function extractIntensityZone(notes?: string | null): string | null {
    if (!notes) return null;
    if (!notes.startsWith(INTENSITY_NOTE_PREFIX)) return null;
    return notes.slice(INTENSITY_NOTE_PREFIX.length).trim() || null;
}

type WorkoutRow = {
    customName?: string | null;
    notes?: string | null;
    workoutType: string;
    scheduledDateLocal?: Date | null;
};

export function dateLabel(date: Date) {
    return date.toISOString().slice(0, 10);
}

export function enrichWorkoutForResponse<T extends WorkoutRow>(workout: T) {
    return {
        ...workout,
        scheduledDateLocal: workout.scheduledDateLocal ? dateLabel(workout.scheduledDateLocal) : null,
        displayDesc: workout.customName ?? null,
        intensityZone: extractIntensityZone(workout.notes),
        sport: inferSport(workout.workoutType),
    };
}

export function serializeWorkoutDates<T extends {
    scheduledDate: Date;
    scheduledDateLocal?: Date | null;
    createdAt: Date;
    updatedAt: Date;
    completedAt: Date | null;
}>(workout: T) {
    return {
        ...workout,
        scheduledDate: workout.scheduledDate.toISOString(),
        scheduledDateLocal: workout.scheduledDateLocal ? dateLabel(workout.scheduledDateLocal) : null,
        createdAt: workout.createdAt.toISOString(),
        updatedAt: workout.updatedAt.toISOString(),
        completedAt: workout.completedAt?.toISOString() ?? null,
    };
}
