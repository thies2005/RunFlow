import { calculateRaceFuelingPlan } from '../raceFueling';

describe('calculateRaceFuelingPlan', () => {
    it('calculates Marathon high-carb gut-trained plan with heat-adjusted fluids and sodium', () => {
        const plan = calculateRaceFuelingPlan({
            preset: 'MARATHON',
            durationMinutes: 210,
            bodyWeightKg: 70,
            heat: 'WARM',
            gelCarbsGrams: 25,
            gutTrained: true,
        });

        expect(plan.carbsPerHourGrams).toBe(85);
        expect(plan.totalCarbsGrams).toBe(298);
        expect(plan.gelsTotal).toBeGreaterThanOrEqual(11);
        expect(plan.fluidPerHourMl).toBeGreaterThanOrEqual(600);
        expect(plan.sodiumPerHourMg).toBeGreaterThanOrEqual(550);
        expect(plan.notes.some((n) => /dual-source/i.test(n))).toBe(true);
    });

    it('keeps 10K fueling minimal', () => {
        const plan = calculateRaceFuelingPlan({
            preset: 'TEN_K',
            durationMinutes: 40,
            bodyWeightKg: 65,
            heat: 'COOL',
        });

        expect(plan.carbsPerHourGrams).toBe(0);
        expect(plan.gelsTotal).toBe(0);
    });

    it('falls back to MODERATE when heat is a prototype key like toString', () => {
        const plan = calculateRaceFuelingPlan({
            preset: 'HALF_MARATHON',
            durationMinutes: 100,
            bodyWeightKg: 70,
            heat: 'toString' as unknown as 'MODERATE',
        });

        expect(Number.isFinite(plan.fluidPerHourMl)).toBe(true);
        expect(Number.isFinite(plan.sodiumPerHourMg)).toBe(true);
    });
});
