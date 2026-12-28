import { z } from 'zod';
import { bestEffortVdot, type ActivityForVdot } from './effectiveVdot';

export const trainingVdotFields = {
    manualVdot: true, autoEstimateVdot: true, vdotCorrectionFactor: true,
} as const;

export const trainingVdotPatch = z.object({
    manualVdot: z.number().min(20).max(85).nullable().optional(),
    autoEstimateVdot: z.boolean().optional(),
    vdotCorrectionFactor: z.number().min(0.5).max(1.5).optional(),
});

export type TrainingVdotSettings = z.infer<typeof trainingVdotPatch>;
export const DEFAULT_TRAINING_VDOT = 45;

/** The correction belongs solely to measured efforts. Both overrides and
 * goal snapshots are already training values. HR fitness is independent. */
export function resolveTrainingVdot(
    runs: ActivityForVdot[],
    settings?: TrainingVdotSettings | null,
    currentVdot?: number | null,
    asOf = new Date(),
) {
    const manualVdot = settings?.manualVdot ?? null;
    const autoEstimateVdot = settings?.autoEstimateVdot ?? true;
    const vdotCorrectionFactor = settings?.vdotCorrectionFactor || 1;
    const rawBestEffortVdot = bestEffortVdot(runs, 1, asOf);
    const autoEstimatedVdot = rawBestEffortVdot > 0
        ? Math.round(rawBestEffortVdot * vdotCorrectionFactor * 10) / 10
        : null;
    const manual = !autoEstimateVdot && manualVdot && manualVdot > 0 ? manualVdot : null;
    const fallback = currentVdot && currentVdot > 0 ? currentVdot : DEFAULT_TRAINING_VDOT;
    const vdot = manual ?? autoEstimatedVdot ?? fallback;
    const vdotSource = manual ? 'MANUAL' : autoEstimatedVdot ? 'AUTO_BEST_EFFORT' : 'GOAL_FALLBACK';
    return {
        vdot, effectiveVdot: vdot, vdotSource,
        manualVdot, autoEstimateVdot, vdotCorrectionFactor, autoEstimatedVdot, rawBestEffortVdot,
    };
}
