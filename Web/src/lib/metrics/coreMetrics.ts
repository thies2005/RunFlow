import { AnalyticsService } from '@/lib/services/analytics';
import { resolveTrainingVdot, type TrainingVdotSettings } from './trainingVdot';
import type { ActivityForShape } from './runalyze';

/** Keep the HR-based aerobic trend and the pace-based training zones independent. */
export function computeCoreMetrics(
    runActivities: ActivityForShape[],
    maxHr: number,
    settings: TrainingVdotSettings | null,
    effectiveVo2maxCorrectionFactor: number,
    currentVdot: number | null,
) {
    const { rawVO2max, effectiveVO2max } = AnalyticsService.calculateVO2max(
        runActivities, maxHr, effectiveVo2maxCorrectionFactor
    );
    return {
        training: resolveTrainingVdot(runActivities, settings, currentVdot),
        aerobicVo2max: effectiveVO2max,
        rawVo2max: rawVO2max,
    };
}
