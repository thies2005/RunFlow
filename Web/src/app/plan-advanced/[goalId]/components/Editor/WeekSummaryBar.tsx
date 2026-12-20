'use client';

import { PlanPhase } from './PhaseSelector';
import { PhaseSelector } from './PhaseSelector';
import { Bike, Dumbbell, Footprints, Target, Waves } from 'lucide-react';

interface WeekSummaryBarProps {
    weekIndex: number;
    phase: PlanPhase;
    runDistance: number;
    swimDistance: number;
    bikeDuration: number;
    strengthDuration?: number;
    actualWeekTss?: number;
    plannedTss?: number;
    focusGoal?: string;
    goalId: string;
    onPhaseChange: (phase: PlanPhase) => void;
}

export function WeekSummaryBar({
    weekIndex,
    phase,
    runDistance,
    swimDistance,
    bikeDuration,
    strengthDuration = 0,
    actualWeekTss = 0,
    plannedTss = 0,
    focusGoal,
    goalId,
    onPhaseChange,
}: WeekSummaryBarProps) {
    const hasTss = plannedTss > 0 || actualWeekTss > 0;
    const pct = plannedTss > 0 ? Math.round((actualWeekTss / plannedTss) * 100) : 0;
    const complianceBadgeClass =
        pct >= 85 && pct <= 115
            ? 'bg-positive/15 text-positive border-positive/30'
            : (pct >= 60 && pct < 85) || (pct > 115 && pct <= 135)
            ? 'bg-workout-tempo/15 text-workout-tempo border-workout-tempo/30'
            : 'bg-negative/15 text-negative border-negative/30';

    return (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-glass-border bg-background-secondary">
            <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-semibold text-foreground">Week <span className="font-mono tabular-nums">{weekIndex}</span></span>
                <PhaseSelector
                    currentPhase={phase}
                    goalId={goalId}
                    weekIndex={weekIndex}
                    onPhaseChange={onPhaseChange}
                />
            </div>
            <div className="flex flex-wrap items-center gap-3">
                {runDistance > 0 && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-accent-blue font-medium font-mono tabular-nums">
                        <Footprints className="size-4" aria-hidden="true" /><span className="sr-only">Run</span> {(runDistance / 1000).toFixed(1)}k
                    </span>
                )}
                {swimDistance > 0 && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-accent-blue font-medium font-mono tabular-nums">
                        <Waves className="size-4" aria-hidden="true" /><span className="sr-only">Swim</span> {swimDistance >= 1000 ? `${(swimDistance / 1000).toFixed(1)}k` : `${swimDistance}m`}
                    </span>
                )}
                {bikeDuration > 0 && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-positive font-medium font-mono tabular-nums">
                        <Bike className="size-4" aria-hidden="true" /><span className="sr-only">Bike</span> {Math.round(bikeDuration / 60)}m
                    </span>
                )}
                {strengthDuration > 0 && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-foreground font-medium font-mono tabular-nums">
                        <Dumbbell className="size-4" aria-hidden="true" /><span className="sr-only">Strength</span> {Math.round(strengthDuration / 60)}m
                    </span>
                )}
                {hasTss && (
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-mono font-medium border ${complianceBadgeClass}`}>
                        <span className="sr-only">Completed / planned effort: </span>
                        <span className="whitespace-nowrap">{actualWeekTss} / {plannedTss} TSS ({pct}%)</span>
                    </span>
                )}
                {focusGoal && (
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-positive/10 text-positive text-xs border border-positive/30">
                        <Target className="w-3 h-3" />
                        {focusGoal}
                    </span>
                )}
            </div>
        </div>
    );
}
