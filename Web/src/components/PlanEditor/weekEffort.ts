import { estimateWorkoutTssWithFallback, type WorkoutForPlannedTss } from '@/lib/metrics/plannedTss';
import type { Workout } from './WorkoutDetailPanel';

type Session = Partial<Workout> & Pick<Workout, 'workoutType'>;

export function plannedEffort(workout: Session) {
    if (workout.workoutType === 'REST') return 0;
    return estimateWorkoutTssWithFallback(workout as WorkoutForPlannedTss);
}

// The timeline, block and individual week must use the same completion rules.
export function computeWeekEffort(workouts: Session[]) {
    let plannedTss = 0;
    let actualTss = 0;
    let plannedDurationSec = 0;
    let actualDurationSec = 0;

    for (const workout of workouts) {
        if (workout.workoutType === 'REST') continue;
        const planned = plannedEffort(workout);
        const duration = workout.targetDuration || 0;
        plannedTss += planned;
        plannedDurationSec += duration;

        const activity = workout.linkedActivity;
        if (workout.isCompleted || activity) {
            const load = activity?.bikeTss || activity?.runningTss || activity?.trimp || 0;
            actualTss += load > 0 ? Math.round(load) : planned;
            actualDurationSec += activity?.movingTime > 0 ? activity.movingTime : duration;
        }
    }

    return { plannedTss, actualTss, plannedDurationSec, actualDurationSec };
}
