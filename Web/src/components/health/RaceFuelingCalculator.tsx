'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { Flame, Droplets, Zap, Clock } from 'lucide-react';
import {
    calculateRaceFuelingPlan,
    type HeatCondition,
    type RaceFuelingPreset,
} from '@/lib/metrics/raceFueling';

const PRESET_DEFAULTS: Record<RaceFuelingPreset, { label: string; minutes: number }> = {
    TEN_K: { label: '10K', minutes: 45 },
    HALF_MARATHON: { label: 'Half Marathon', minutes: 100 },
    MARATHON: { label: 'Marathon', minutes: 210 },
    HALF_IRONMAN: { label: '70.3 Triathlon', minutes: 300 },
    IRONMAN: { label: '140.6 Triathlon', minutes: 630 },
    CUSTOM: { label: 'Custom', minutes: 120 },
};

function parseClamped(raw: string, fallback: number, min: number, max: number): number {
    if (raw.trim() === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

export function RaceFuelingCalculator({ defaultWeightKg = 70 }: { defaultWeightKg?: number }) {
    const durationId = useId();
    const weightId = useId();
    const heatId = useId();
    const gelId = useId();

    const [preset, setPreset] = useState<RaceFuelingPreset>('HALF_MARATHON');
    const [durationDraft, setDurationDraft] = useState<string>(String(PRESET_DEFAULTS.HALF_MARATHON.minutes));
    const [weightDraft, setWeightDraft] = useState<string>(String(Math.round(defaultWeightKg)));
    const [weightTouched, setWeightTouched] = useState(false);
    const [heat, setHeat] = useState<HeatCondition>('MODERATE');
    const [gelDraft, setGelDraft] = useState<string>('25');
    const [gutTrained, setGutTrained] = useState<boolean>(false);

    useEffect(() => {
        if (!weightTouched && Number.isFinite(defaultWeightKg) && defaultWeightKg > 0) {
            setWeightDraft(String(Math.round(defaultWeightKg)));
        }
    }, [defaultWeightKg, weightTouched]);

    const durationMinutes = parseClamped(durationDraft, PRESET_DEFAULTS.HALF_MARATHON.minutes, 20, 1200);
    const bodyWeightKg = parseClamped(weightDraft, 70, 35, 150);
    const gelCarbsGrams = parseClamped(gelDraft, 25, 15, 50);

    const plan = useMemo(
        () =>
            calculateRaceFuelingPlan({
                preset,
                durationMinutes,
                bodyWeightKg,
                heat,
                gelCarbsGrams,
                gutTrained,
            }),
        [preset, durationMinutes, bodyWeightKg, heat, gelCarbsGrams, gutTrained]
    );

    return (
        <div className="rounded-xl border border-line bg-background-secondary p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h3 className="text-sm font-semibold text-foreground">Race Fueling Calculator</h3>
                    <p className="text-xs text-foreground-muted">
                        Hourly carbs, gel timing, fluids, and sodium tailored to race duration and heat.
                    </p>
                </div>
                <div className="flex flex-wrap gap-1" role="group" aria-label="Race distance presets">
                    {(Object.keys(PRESET_DEFAULTS) as RaceFuelingPreset[]).map((key) => (
                        <button
                            key={key}
                            type="button"
                            aria-pressed={preset === key}
                            onClick={() => {
                                setPreset(key);
                                if (key !== 'CUSTOM') setDurationDraft(String(PRESET_DEFAULTS[key].minutes));
                            }}
                            className={`rounded px-2 py-1 text-[11px] font-medium border transition-colors ${
                                preset === key
                                    ? 'border-accent-blue bg-accent-blue text-white'
                                    : 'border-line bg-background text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            {PRESET_DEFAULTS[key].label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                    <label htmlFor={durationId} className="block text-[11px] text-foreground-muted mb-1">
                        Est. Finish (min)
                    </label>
                    <input
                        id={durationId}
                        type="number"
                        min={20}
                        max={1200}
                        value={durationDraft}
                        onChange={(e) => {
                            setPreset('CUSTOM');
                            setDurationDraft(e.target.value);
                        }}
                        onBlur={() => setDurationDraft(String(parseClamped(durationDraft, PRESET_DEFAULTS.HALF_MARATHON.minutes, 20, 1200)))}
                        className="w-full rounded border border-line bg-background px-2.5 py-1.5 text-foreground font-mono"
                    />
                </div>
                <div>
                    <label htmlFor={weightId} className="block text-[11px] text-foreground-muted mb-1">
                        Body Weight (kg)
                    </label>
                    <input
                        id={weightId}
                        type="number"
                        min={35}
                        max={150}
                        value={weightDraft}
                        onChange={(e) => {
                            setWeightTouched(true);
                            setWeightDraft(e.target.value);
                        }}
                        onBlur={() => setWeightDraft(String(parseClamped(weightDraft, 70, 35, 150)))}
                        className="w-full rounded border border-line bg-background px-2.5 py-1.5 text-foreground font-mono"
                    />
                </div>
                <div>
                    <label htmlFor={heatId} className="block text-[11px] text-foreground-muted mb-1">
                        Conditions
                    </label>
                    <select
                        id={heatId}
                        value={heat}
                        onChange={(e) => setHeat(e.target.value as HeatCondition)}
                        className="w-full rounded border border-line bg-background px-2.5 py-1.5 text-foreground"
                    >
                        <option value="COOL">Cool (&lt;12°C)</option>
                        <option value="MODERATE">Moderate (12–20°C)</option>
                        <option value="WARM">Warm (20–27°C)</option>
                        <option value="HOT">Hot (&gt;27°C)</option>
                    </select>
                </div>
                <div>
                    <label htmlFor={gelId} className="block text-[11px] text-foreground-muted mb-1">
                        Gel Size (g carbs)
                    </label>
                    <input
                        id={gelId}
                        type="number"
                        min={15}
                        max={50}
                        value={gelDraft}
                        onChange={(e) => setGelDraft(e.target.value)}
                        onBlur={() => setGelDraft(String(parseClamped(gelDraft, 25, 15, 50)))}
                        className="w-full rounded border border-line bg-background px-2.5 py-1.5 text-foreground font-mono"
                    />
                </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-foreground-muted cursor-pointer">
                <input
                    type="checkbox"
                    checked={gutTrained}
                    onChange={(e) => setGutTrained(e.target.checked)}
                    className="rounded border-line"
                />
                Gut-trained athlete (high-carb 65–85 g/hr dual-source mix)
            </label>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono tabular-nums">
                <div className="rounded-lg border border-line bg-background p-3">
                    <div className="flex items-center gap-1 text-[11px] text-foreground-muted font-sans">
                        <Flame className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                        Carbs / hr
                    </div>
                    <div className="text-lg font-bold text-foreground mt-0.5">{plan.carbsPerHourGrams} g</div>
                    <div className="text-[11px] text-foreground-muted">{plan.totalCarbsGrams} g total</div>
                </div>
                <div className="rounded-lg border border-line bg-background p-3">
                    <div className="flex items-center gap-1 text-[11px] text-foreground-muted font-sans">
                        <Clock className="w-3.5 h-3.5 text-accent-blue" />
                        Gel Schedule
                    </div>
                    <div className="text-lg font-bold text-foreground mt-0.5">
                        {plan.gelsTotal > 0 ? `${plan.gelsTotal} ${plan.gelsTotal === 1 ? 'gel' : 'gels'}` : 'Optional'}
                    </div>
                    <div className="text-[11px] text-foreground-muted">
                        {plan.gelIntervalMinutes > 0
                            ? `Every ~${plan.gelIntervalMinutes} min${plan.drinkMixCarbsPerHourGrams > 0 ? ` + ${plan.drinkMixCarbsPerHourGrams}g/h drink` : ''}`
                            : 'Mouth rinse'}
                    </div>
                </div>
                <div className="rounded-lg border border-line bg-background p-3">
                    <div className="flex items-center gap-1 text-[11px] text-foreground-muted font-sans">
                        <Droplets className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400" />
                        Fluids / hr
                    </div>
                    <div className="text-lg font-bold text-foreground mt-0.5">{plan.fluidPerHourMl} ml</div>
                    <div className="text-[11px] text-foreground-muted">{(plan.totalFluidMl / 1000).toFixed(1)} L total</div>
                </div>
                <div className="rounded-lg border border-line bg-background p-3">
                    <div className="flex items-center gap-1 text-[11px] text-foreground-muted font-sans">
                        <Zap className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        Sodium / hr
                    </div>
                    <div className="text-lg font-bold text-foreground mt-0.5">{plan.sodiumPerHourMg} mg</div>
                    <div className="text-[11px] text-foreground-muted">{plan.totalSodiumMg} mg total</div>
                </div>
            </div>

            <div className="rounded-lg bg-background-tertiary/70 border border-line/70 p-3 text-xs text-foreground-muted space-y-1">
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-foreground">
                    <span>Carb-load (48h): <strong className="font-mono">{plan.preRaceCarbLoadGramsPerDay} g/day</strong></span>
                    <span>Race breakfast: <strong className="font-mono">{plan.preRaceBreakfastCarbsGrams} g carbs</strong></span>
                    <span>Caffeine: <strong className="font-mono">{plan.caffeineRangeMg.min}–{plan.caffeineRangeMg.max} mg</strong></span>
                </div>
                {plan.notes.map((note, idx) => (
                    <p key={idx} className="text-[11px] text-foreground-muted">• {note}</p>
                ))}
            </div>
        </div>
    );
}
