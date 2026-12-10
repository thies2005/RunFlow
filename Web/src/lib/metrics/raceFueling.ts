/**
 * Race & Long-Session Fueling Calculator
 *
 * Computes hourly carbohydrate, fluid, and sodium targets based on race duration,
 * body weight, ambient heat, gut-training status, and sweat rate.
 */

export type HeatCondition = 'COOL' | 'MODERATE' | 'WARM' | 'HOT';
export type RaceFuelingPreset = 'TEN_K' | 'HALF_MARATHON' | 'MARATHON' | 'HALF_IRONMAN' | 'IRONMAN' | 'CUSTOM';
export type RacePreset = RaceFuelingPreset;

export interface RaceFuelingInput {
    preset?: RacePreset;
    durationMinutes: number;
    bodyWeightKg: number;
    heat: HeatCondition;
    gutTrained?: boolean;
    sweatRateLPerHr?: number | null;
    gelCarbsGrams?: number;
}

export interface RaceFuelingPlan {
    durationHours: number;
    carbsPerHourGrams: number;
    totalCarbsGrams: number;
    gelsTotal: number;
    gelIntervalMinutes: number;
    drinkMixCarbsPerHourGrams: number;
    fluidPerHourMl: number;
    totalFluidMl: number;
    sodiumPerHourMg: number;
    totalSodiumMg: number;
    carbLoadGramsPerDay48h: number;
    preRaceCarbLoadGramsPerDay: number;
    preRaceBreakfastCarbsGrams: number;
    caffeineRangeMg: { min: number; max: number };
    notes: string[];
}

const HEAT_FLUID_MULTIPLIER: Record<HeatCondition, number> = {
    COOL: 0.85,
    MODERATE: 1.0,
    WARM: 1.25,
    HOT: 1.45,
};

const HEAT_SODIUM_MG_PER_L: Record<HeatCondition, number> = {
    COOL: 550,
    MODERATE: 700,
    WARM: 875,
    HOT: 1050,
};

function finiteOrDefault(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function calculateRaceFuelingPlan(input: RaceFuelingInput): RaceFuelingPlan {
    const rawDuration = finiteOrDefault(input.durationMinutes, 90);
    const rawWeight = finiteOrDefault(input.bodyWeightKg, 70);
    const rawGelCarbs = finiteOrDefault(input.gelCarbsGrams, 25);

    const durationMinutes = Math.max(20, Math.min(1800, rawDuration));
    const exactHours = durationMinutes / 60;
    const durationHours = Math.round(exactHours * 100) / 100;
    const weightKg = Math.max(35, Math.min(160, rawWeight));
    const gelCarbs = Math.max(15, Math.min(60, rawGelCarbs));
    const heat: HeatCondition =
        typeof input.heat === 'string' && Object.hasOwn(HEAT_FLUID_MULTIPLIER, input.heat)
            ? input.heat
            : 'MODERATE';

    // 1. Evidence-based carbohydrate intake (g/hr)
    let carbsPerHour: number;
    if (durationMinutes < 45) {
        carbsPerHour = 0;
    } else if (durationMinutes < 75) {
        carbsPerHour = 30;
    } else if (durationMinutes < 150) {
        carbsPerHour = input.gutTrained ? 65 : 55;
    } else {
        carbsPerHour = input.gutTrained ? 85 : 65;
    }

    const totalCarbsGrams = Math.round(carbsPerHour * exactHours);
    let gelsTotal = carbsPerHour > 0 ? Math.max(1, Math.round(totalCarbsGrams / gelCarbs)) : 0;
    let gelIntervalMinutes = gelsTotal > 0 ? Math.round(durationMinutes / (gelsTotal + 0.5)) : 0;
    let drinkMixCarbsPerHourGrams = 0;

    // Prevent impossible gel schedules (<15 min interval) by shifting excess carbs to drink mix
    if (gelsTotal > 0 && gelIntervalMinutes < 15) {
        gelIntervalMinutes = 15;
        const maxPracticalGels = Math.max(1, Math.floor(durationMinutes / 15) - 1);
        if (gelsTotal > maxPracticalGels) {
            const gelCarbsTotal = maxPracticalGels * gelCarbs;
            const remainingCarbs = Math.max(0, totalCarbsGrams - gelCarbsTotal);
            gelsTotal = maxPracticalGels;
            drinkMixCarbsPerHourGrams = Math.round(remainingCarbs / exactHours);
        }
    }

    // 2. Fluid & Sodium (prevent >100% sweat replacement for low sweat rates)
    const customSweat =
        typeof input.sweatRateLPerHr === 'number' && Number.isFinite(input.sweatRateLPerHr) && input.sweatRateLPerHr > 0
            ? Math.max(0.3, Math.min(3.0, input.sweatRateLPerHr))
            : null;
    const baseSweatLPerHr = customSweat ?? 0.75 * (weightKg / 70) * HEAT_FLUID_MULTIPLIER[heat];

    // Target ~75–85% of sweat loss, capped at GI absorption limit (1000 ml/hr) and safe lower floor (250 ml/hr)
    const maxSafeFluid = Math.min(1000, Math.round((baseSweatLPerHr * 1000 * 0.85) / 25) * 25);
    const rawFluidPerHr = Math.round((baseSweatLPerHr * 1000 * 0.8) / 25) * 25;
    const fluidPerHourMl = Math.max(Math.min(250, maxSafeFluid), Math.min(maxSafeFluid, rawFluidPerHr));
    const totalFluidMl = Math.round(fluidPerHourMl * exactHours);

    // Replace ~65% of sweat sodium losses directly from sweat rate (decoupled from 1000 ml/hr GI cap)
    const rawSodiumPerHr = Math.round((baseSweatLPerHr * HEAT_SODIUM_MG_PER_L[heat] * 0.70) / 25) * 25;
    const sodiumPerHourMg = Math.max(300, Math.min(1200, rawSodiumPerHr));
    const totalSodiumMg = Math.round(sodiumPerHourMg * exactHours);

    // 3. 48-hour carb-loading target (8-10 g/kg/day for races >= 90 min)
    const carbLoadGramsPerDay48h = durationMinutes >= 90 ? Math.round(weightKg * 9) : Math.round(weightKg * 5);

    // 4. Caffeine guideline (3-5 mg/kg, capped at 400 mg safe daily limit)
    const caffeineMin = Math.min(300, Math.round(weightKg * 3));
    const caffeineMax = Math.min(400, Math.round(weightKg * 5));
    const caffeineRangeMg = {
        min: Math.min(caffeineMin, caffeineMax),
        max: caffeineMax,
    };

    const notes: string[] = [];
    if (carbsPerHour >= 75) {
        notes.push('Use a dual-source 2:1 or 1:0.8 glucose:fructose blend to absorb >60 g/hr without GI distress.');
    }
    if (drinkMixCarbsPerHourGrams > 0) {
        notes.push(`Split intake: ~${gelsTotal} gels (every ${gelIntervalMinutes} min) plus ~${drinkMixCarbsPerHourGrams} g/hr in liquid drink mix.`);
    }
    if (heat === 'WARM' || heat === 'HOT') {
        notes.push('Pre-load with 500 ml electrolyte drink 2h before start; avoid plain water only to prevent hyponatremia.');
    }
    if (durationMinutes >= 90) {
        notes.push(`Start 48h carb-load (~${carbLoadGramsPerDay48h} g/day) with low-fiber carbs.`);
    } else if (durationMinutes >= 75) {
        notes.push('Take 1 gel at 25–30 min and another around 55–60 min with a few sips of water.');
    } else {
        notes.push('Under 75 minutes, a small carb mouth rinse or single gel at halfway is sufficient.');
    }

    return {
        durationHours,
        carbsPerHourGrams: carbsPerHour,
        totalCarbsGrams,
        gelsTotal,
        gelIntervalMinutes,
        drinkMixCarbsPerHourGrams,
        fluidPerHourMl,
        totalFluidMl,
        sodiumPerHourMg,
        totalSodiumMg,
        carbLoadGramsPerDay48h,
        preRaceCarbLoadGramsPerDay: carbLoadGramsPerDay48h,
        preRaceBreakfastCarbsGrams: Math.min(200, Math.max(80, Math.round(weightKg * 2))),
        caffeineRangeMg,
        notes,
    };
}
