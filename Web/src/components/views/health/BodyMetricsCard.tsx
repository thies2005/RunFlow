import { Activity, ActivitySquare, Droplets, Minus, Plus } from 'lucide-react';
import { formatUtcDayKey } from '@/lib/health/dates';

interface Props {
    showSteps: boolean;
    dailyHealth: { steps?: number; weight?: number | null; activeCalories?: number | null; isWeightCarriedForward?: boolean; weightMeasurementDate?: string; waterIntake?: number } | null;
    targetData: { dailyCalories: number; waterGoalMl?: number; waterTrackingEnabled?: boolean } | null;
    waterMutationPending: boolean;
    onOpenTrend: (_metric: 'steps' | 'weight') => void;
    onAdjustWater: (_amount: number) => void;
}

export function BodyMetricsCard({
    showSteps,
    dailyHealth,
    targetData,
    waterMutationPending,
    onOpenTrend,
    onAdjustWater,
}: Props) {
    const weightLabel = dailyHealth?.isWeightCarriedForward && dailyHealth?.weightMeasurementDate
        ? `Latest from ${formatUtcDayKey(dailyHealth.weightMeasurementDate, { month: 'short', day: 'numeric' })}`
        : 'Logged today';

    const waterGoal = targetData?.waterGoalMl || 2500;
    const waterCurrent = dailyHealth?.waterIntake || 0;
    const waterPct = Math.min(100, Math.round((waterCurrent / waterGoal) * 100));

    return (
        <div className="glass-card divide-y divide-line overflow-hidden">
            <div className={`grid ${showSteps ? 'grid-cols-2 divide-x divide-line' : 'grid-cols-1'}`}>
                {showSteps && (
                    <button
                        type="button"
                        onClick={() => onOpenTrend('steps')}
                        className="p-4 text-left hover:bg-surface-hover transition-colors cursor-pointer"
                    >
                        <div className="flex items-center gap-1.5 text-xs text-foreground-muted mb-1.5">
                            <ActivitySquare className="w-3.5 h-3.5 text-positive" aria-hidden="true" />
                            <span>Steps</span>
                        </div>
                        <div className="text-xl font-semibold font-mono tabular-nums text-foreground">
                            {(dailyHealth?.steps || 0).toLocaleString()}
                        </div>
                        <p className="text-xs text-foreground-muted mt-1">Daily movement</p>
                    </button>
                )}
                <div className="p-4 text-left">
                    {dailyHealth?.weight == null ? (
                        <>
                            <div className="flex items-center gap-1.5 text-xs text-foreground-muted">
                                <Activity className="w-3.5 h-3.5 text-accent-blue" aria-hidden="true" />
                                <span>Weight</span>
                            </div>
                            <p className="text-xs text-foreground-muted mt-1">No weight logged</p>
                            <button type="button" onClick={() => onOpenTrend('weight')} className="btn-secondary text-xs mt-2">
                                + Log weight
                            </button>
                        </>
                    ) : (
                        <button
                            type="button"
                            onClick={() => onOpenTrend('weight')}
                            className="block w-full text-left rounded-md hover:bg-surface-hover transition-colors"
                        >
                            <span className="flex items-center gap-1.5 text-xs text-foreground-muted mb-1.5">
                                <Activity className="w-3.5 h-3.5 text-accent-blue" aria-hidden="true" />
                                <span>Weight</span>
                            </span>
                            <span className="flex items-baseline gap-1">
                                <span className="text-xl font-semibold font-mono tabular-nums text-foreground">
                                    {dailyHealth.weight.toFixed(1)}
                                </span>
                                <span className="text-xs text-foreground-muted font-mono">kg</span>
                            </span>
                            <span className="block text-xs text-foreground-muted mt-1">{weightLabel}</span>
                        </button>
                    )}
                </div>
            </div>

            {targetData?.waterTrackingEnabled && (
                <div className="p-4">
                    <div className="flex items-center justify-between mb-2">
                        <h4 className="text-xs font-medium text-foreground-muted flex items-center gap-1.5">
                            <Droplets className="w-3.5 h-3.5 text-accent-blue" aria-hidden="true" />
                            Hydration
                        </h4>
                        <span className="text-xs font-semibold font-mono tabular-nums text-foreground">
                            {(waterCurrent / 1000).toFixed(1)}L <span className="text-foreground-muted font-normal">/ {(waterGoal / 1000).toFixed(1)}L</span>
                        </span>
                    </div>
                    <div className="h-1.5 w-full bg-background-tertiary rounded-[2px] mb-3 overflow-hidden">
                        <div
                            className="h-full rounded-[2px] bg-accent-blue transition-all"
                            style={{ width: `${waterPct}%` }}
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => onAdjustWater(-250)}
                            disabled={waterMutationPending || waterCurrent <= 0}
                            aria-label="Remove one glass of water"
                            className="btn-secondary w-9 h-9 p-0 inline-flex items-center justify-center disabled:opacity-35"
                        >
                            <Minus className="w-3.5 h-3.5 text-foreground" aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            onClick={() => onAdjustWater(250)}
                            disabled={waterMutationPending}
                            className="btn-secondary flex-1 py-2 px-3 text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                        >
                            <Plus className="w-3.5 h-3.5 text-accent-blue" aria-hidden="true" />
                            {waterMutationPending ? 'Updating...' : 'Add 250 ml'}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
