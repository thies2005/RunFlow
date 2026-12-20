import { computeWeekEffort } from '../weekEffort';

it('counts recorded effort for linked workouts and planned effort for manual completions', () => {
    const result = computeWeekEffort([
        { workoutType: 'RECOVERY', plannedTss: 25, isCompleted: true, linkedActivity: { runningTss: 32, trimp: 34 } },
        { workoutType: 'INTERVALS', plannedTss: 62, isCompleted: true, linkedActivity: { runningTss: 94 } },
        { workoutType: 'EASY', plannedTss: 45, linkedActivity: { runningTss: 62, movingTime: 2500 } },
        { workoutType: 'STRENGTH', plannedTss: 20, isCompleted: true, targetDuration: 1800 },
        { workoutType: 'REST', plannedTss: 10, isCompleted: true },
        { workoutType: 'TEMPO', plannedTss: 68, targetDuration: 1200 },
        { workoutType: 'LONG_RUN', plannedTss: 105 },
    ]);
    expect(result).toEqual({ plannedTss: 325, actualTss: 208, plannedDurationSec: 3000, actualDurationSec: 4300 });
});
