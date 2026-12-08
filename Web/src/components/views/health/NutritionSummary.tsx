'use client';

import { ChevronRight, Utensils, Target, MessageSquare } from 'lucide-react';
import { MacroRing } from './shared';
import type { NutritionTarget } from '@/lib/types/health';
import { useCoachDrawer } from '@/components/providers/CoachDrawerProvider';

interface Props {
    targetData: NutritionTarget;
    effectiveTarget: number;
    totalCalories: number;
    exerciseBudget: number;
    exerciseCalories: number;
    exerciseFactor: number;
    totalProtein: number;
    totalCarbs: number;
    totalFats: number;
    targetProtein: number;
    targetCarbs: number;
    targetFats: number;
    todayWorkout?: { title: string; durationMin?: number | null; distanceKm?: number | null } | null;
    onOpenGoals: () => void;
    onOpenAnalytics: () => void;
    onOpenMealSuggestion: () => void;
}

export function NutritionSummary({
    targetData,
    effectiveTarget,
    totalCalories,
    exerciseBudget,
    exerciseCalories,
    exerciseFactor,
    totalProtein,
    totalCarbs,
    totalFats,
    targetProtein,
    targetCarbs,
    targetFats,
    todayWorkout = null,
    onOpenGoals,
    onOpenAnalytics,
    onOpenMealSuggestion,
}: Props) {
    const { openCoach } = useCoachDrawer();
    const remaining = effectiveTarget - totalCalories;
    const pct = Math.min(100, Math.round((totalCalories / (effectiveTarget || 1)) * 100));

    const workoutDetail = todayWorkout
        ? todayWorkout.durationMin != null
            ? ` (${todayWorkout.durationMin}m)`
            : todayWorkout.distanceKm != null
            ? ` (${todayWorkout.distanceKm} km)`
            : ''
        : '';
    const isLongSession = todayWorkout
        ? (todayWorkout.durationMin != null && todayWorkout.durationMin >= 60) ||
          (todayWorkout.durationMin == null && todayWorkout.distanceKm != null && todayWorkout.distanceKm >= 12)
        : false;
    const fuelingGuidance = !todayWorkout
        ? 'Rest / Easy day · Target 4–5 g/kg carbs'
        : !isLongSession
        ? `${todayWorkout.title}${workoutDetail} · Target 5–6 g/kg carbs`
        : `${todayWorkout.title}${workoutDetail} · Target 6–9 g/kg carbs · Pre 40–60g · Intra 45–60g/hr · Post carbs + 25g protein`;

    return (
        <div className="flex flex-col gap-3">
            <div className="rounded-md border border-line bg-background-secondary px-3.5 py-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className="font-semibold text-foreground shrink-0">Today&apos;s training fueling:</span>
                <span className="text-foreground-muted">{fuelingGuidance}</span>
            </div>
            {targetData?.isDefault ? (
                <div className="glass-card border-l-[3px] border-l-[var(--accent-cobalt)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                        <Target className="w-5 h-5 text-[var(--accent-cobalt)] shrink-0 mt-0.5" aria-hidden="true" />
                        <div className="min-w-0">
                            <h3 className="text-sm font-semibold text-foreground">Configure fueling targets</h3>
                            <p className="text-xs text-foreground-muted mt-1 leading-relaxed">
                                Set your daily calorie and macro targets so RunFlow can track training-day fueling and adherence.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onOpenGoals}
                        className="btn-primary px-4 py-2 text-xs sm:text-sm shrink-0 whitespace-nowrap"
                    >
                        Set targets
                    </button>
                </div>
            ) : (
                <button
                    type="button"
                    onClick={onOpenAnalytics}
                    className="w-full text-left glass-card glass-card-hover p-5 transition-colors"
                >
                    <div className="flex justify-between items-start gap-3 mb-3">
                        <div>
                            <h3 className="text-xs font-medium text-foreground-muted mb-1">
                                {remaining < 0 ? 'Calories over target' : 'Calories remaining'}
                            </h3>
                            <div className="flex items-baseline gap-2 flex-wrap">
                                <p className="text-2xl sm:text-3xl font-semibold font-mono tabular-nums text-foreground">
                                    {Math.abs(Math.round(remaining))}
                                </p>
                                <span className="text-xs text-foreground-muted font-mono">kcal</span>
                                {exerciseBudget > 0 && (
                                    <span className="text-xs font-medium font-mono tabular-nums text-positive">
                                        +{exerciseBudget} active
                                    </span>
                                )}
                            </div>
                        </div>
                        <span className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-foreground-muted">
                            {pct}%
                            <ChevronRight className="w-4 h-4" aria-hidden="true" />
                        </span>
                    </div>

                    <div className="h-1.5 w-full bg-background-tertiary rounded-[2px] mb-3 overflow-hidden">
                        <div
                            className={`h-full rounded-[2px] transition-all ${remaining < 0 ? 'bg-negative' : 'bg-[var(--accent-cobalt)]'}`}
                            style={{ width: `${pct}%` }}
                        />
                    </div>

                    {exerciseCalories > 0 ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-foreground-muted mb-4 pt-2 border-t border-line font-mono tabular-nums">
                            <div className="flex items-center gap-3">
                                <span>{Math.round(totalCalories)} eaten</span>
                                <span className="text-positive">-{Math.round(exerciseCalories)} burned</span>
                                <span>x{exerciseFactor}</span>
                            </div>
                            <span className="text-foreground font-medium">{Math.round(totalCalories - exerciseBudget)} net</span>
                        </div>
                    ) : (
                        <div className="text-xs text-foreground-muted mb-4 font-mono tabular-nums">
                            {Math.round(totalCalories)} / {Math.round(effectiveTarget)} kcal logged
                        </div>
                    )}

                    <div className="flex justify-around sm:justify-between pt-3 border-t border-line">
                        <MacroRing value={totalProtein} target={targetProtein} color="var(--negative)" label="Protein" />
                        <MacroRing value={totalCarbs} target={targetCarbs} color="var(--accent-blue)" label="Carbs" />
                        <MacroRing value={totalFats} target={targetFats} color="var(--workout-tempo)" label="Fats" />
                    </div>
                </button>
            )}

            {/* Unified fueling assistant strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                    type="button"
                    onClick={onOpenMealSuggestion}
                    className="glass-card glass-card-hover px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                >
                    <div className="flex items-center gap-2.5 min-w-0">
                        <Utensils className="w-4 h-4 text-[var(--accent-cobalt)] shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-semibold text-foreground truncate">Meal suggestions</p>
                            <p className="text-xs text-foreground-muted truncate">Match remaining macros</p>
                        </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-foreground-muted shrink-0" aria-hidden="true" />
                </button>

                <button
                    type="button"
                    onClick={() =>
                        openCoach({
                            title: 'Fueling & macros',
                            contextType: 'nutrition',
                            prompt: `Today I have eaten ${Math.round(totalCalories)} of ${Math.round(effectiveTarget)} kcal (P: ${Math.round(totalProtein)}/${Math.round(targetProtein)}g, C: ${Math.round(totalCarbs)}/${Math.round(targetCarbs)}g, F: ${Math.round(totalFats)}/${Math.round(targetFats)}g). How should I fuel the rest of the day around my training?`,
                            autoSend: true,
                        })
                    }
                    className="glass-card glass-card-hover px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                >
                    <div className="flex items-center gap-2.5 min-w-0">
                        <MessageSquare className="w-4 h-4 text-[var(--accent-cobalt)] shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-semibold text-foreground truncate">Ask Coach</p>
                            <p className="text-xs text-foreground-muted truncate">Review today&apos;s fueling</p>
                        </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-foreground-muted shrink-0" aria-hidden="true" />
                </button>
            </div>
        </div>
    );
}
