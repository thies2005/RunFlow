export type RaceFuelingPreset =
    | 'TEN_K'
    | 'HALF_MARATHON'
    | 'MARATHON'
    | 'HALF_IRONMAN'
    | 'IRONMAN'
    | 'CUSTOM';

export type HeatCondition = 'COOL' | 'MODERATE' | 'WARM' | 'HOT';

export interface RaceFuelingInput {
    preset: RaceFuelingPreset;
    durationMinutes: number;
    bodyWeightKg: number;
    heat: HeatCondition;
    sweatRateLPerHr?: number; // default derived from heat & body weight
    gelCarbsGrams?: number; // default 25g (e.g. 22-40g)
    gutTrained?: boolean; // unlocks 80-90g/hr for >2.5h races
}

export interface RaceFuelingPlan {
    durationHours: number;
    carbsPerHourGrams: number;
    totalCarbsGrams: number;
    gelsTotal: number;
    gelIntervalMinutes: number;
    fluidPerHourMl: number;
    totalFluidMl: number;
    sodiumPerHourMg: number;
    totalSodiumMg: number;
    preRaceCarbLoadGramsPerDay: number; // 24-48h before race for >=90m events
    preRaceBreakfastCarbsGrams: number;
    caffeineRangeMg: { min: number; max: number };
    notes: string[];
}

const HEAT_FLUID_MULTIPLIER: Record<HeatCondition, number> = {
    COOL: 0.85,
    MODERATE: 1.0,
    WARM: 1.2,
    HOT: 1.4,
};

const HEAT_SODIUM_MG_PER_L: Record<HeatCondition, number> = {
    COOL: 600,
    MODERATE: 750,
    WARM: 900,
    HOT: 1050,
};

export function calculateRaceFuelingPlan(input: RaceFuelingInput): RaceFuelingPlan {
    const durationMinutes = Math.max(20, Math.min(1800, input.durationMinutes));
    const durationHours = Math.round((durationMinutes / 60) * 100) / 100;
    const weightKg = Math.max(35, Math.min(160, input.bodyWeightKg || 70));
    const gelCarbs = Math.max(15, Math.min(60, input.gelCarbsGrams || 25));

    // Evidence-based ACSM / Jeukendrup exogenous carbohydrate oxidation targets
    let carbsPerHour = 0;
    if (durationMinutes < 45) {
        carbsPerHour = 0;
    } else if (durationMinutes < 75) {
        carbsPerHour = 30;
    } else if (durationMinutes < 150) {
        carbsPerHour = input.gutTrained ? 65 : 55;
    } else {
        carbsPerHour = input.gutTrained ? 85 : 65;
    }

    const totalCarbsGrams = Math.round(carbsPerHour * durationHours);
    const gelsTotal = carbsPerHour > 0 ? Math.max(1, Math.round(totalCarbsGrams / gelCarbs)) : 0;
    const gelIntervalMinutes = gelsTotal > 0 ? Math.max(15, Math.round(durationMinutes / (gelsTotal + 0.5))) : 0;

    // Fluid target: replace ~70-80% of sweat losses, clamped to safe gastric emptying (400-1000 ml/hr)
    const baseSweatLPerHr = input.sweatRateLPerHr && input.sweatRateLPerHr > 0
        ? input.sweatRateLPerHr
        : Math.round((0.75 * (weightKg / 70) * HEAT_FLUID_MULTIPLIER[input.heat]) * 100) / 100;

    const fluidPerHourMl = Math.round(
        Math.max(400, Math.min(1000, baseSweatLPerHr * 1000 * 0.78)) / 25
    ) * 25;
    const totalFluidMl = Math.round(fluidPerHourMl * durationHours);

    // Sodium target scaled by sweat volume & heat
    const sodiumPerHourMg = Math.round(
        Math.max(300, Math.min(1200, (fluidPerHourMl / 1000) * HEAT_SODIUM_MG_PER_L[input.heat])) / 25
    ) * 25;
    const totalSodiumMg = Math.round(sodiumPerHourMg * durationHours);

    // Pre-race glycogen loading (only needed for >=90 min events)
    const preRaceCarbLoadGramsPerDay = durationMinutes >= 90 ? Math.round(weightKg * 8) : Math.round(weightKg * 5);
    const preRaceBreakfastCarbsGrams = Math.round(weightKg * (durationMinutes >= 90 ? 2.5 : 1.5));

    // Caffeine ergonomic range: 3-5 mg/kg
    const caffeineRangeMg = {
        min: Math.round(weightKg * 3),
        max: Math.round(weightKg * 5),
    };

    const notes: string[] = [];
    if (carbsPerHour >= 70) {
        notes.push('Use a dual-source glucose:fructose mix (1:0.8 or 2:1) to exceed 60 g/hr without GI distress.');
    }
    if (input.heat === 'WARM' || input.heat === 'HOT') {
        notes.push('Pre-cool and start hydrating early; never exceed ~1 L/hr to avoid hyponatremia.');
    }
    if (durationMinutes >= 90) {
        notes.push(`Start your first gel around ${Math.min(30, gelIntervalMinutes)} min before glycogen stores dip.`);
    } else {
        notes.push('Under 75 minutes, a small carb mouth rinse or single gel at halfway is sufficient.');
    }

    return {
        durationHours,
        carbsPerHourGrams: carbsPerHour,
        totalCarbsGrams,
        gelsTotal,
        gelIntervalMinutes,
        fluidPerHourMl,
        totalFluidMl,
        sodiumPerHourMg,
        totalSodiumMg,
        preRaceCarbLoadGramsPerDay,
        preRaceBreakfastCarbsGrams,
        caffeineRangeMg,
        notes,
    };
}
