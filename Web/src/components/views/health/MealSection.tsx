import { Copy, Plus, Loader2 } from 'lucide-react';
import { NutritionLog } from '@/lib/types/health';

interface Props {
    foodLogs: NutritionLog[];
    copyYesterdayMutation: { mutate: (_variables: { mealType: string }) => void; isPending: boolean; variables?: { mealType: string } };
    onOpenHistory: () => void;
    onQuickAddMeal: (_mealType: string) => void;
}

const MEALS: Array<{ key: string; label: string }> = [
    { key: 'BREAKFAST', label: 'Breakfast' },
    { key: 'LUNCH', label: 'Lunch' },
    { key: 'DINNER', label: 'Dinner' },
    { key: 'SNACK', label: 'Snacks' },
];

export function MealSection({ foodLogs, copyYesterdayMutation, onOpenHistory, onQuickAddMeal }: Props) {
    const totalDayKcal = foodLogs.reduce((sum, l) => sum + (l.calories || 0), 0);

    return (
        <section className="glass-card overflow-hidden">
            <div className="px-4 py-3 border-b border-line bg-background-tertiary/60 flex items-center justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                    <h3 className="text-sm font-semibold text-foreground">Today&apos;s meals</h3>
                    <span className="text-xs font-mono tabular-nums text-foreground-muted">
                        {Math.round(totalDayKcal)} kcal
                    </span>
                </div>
                <button
                    type="button"
                    onClick={onOpenHistory}
                    className="text-xs font-medium text-[var(--accent-cobalt)] hover:underline cursor-pointer"
                >
                    Log history
                </button>
            </div>

            <div className="divide-y divide-line">
                {MEALS.map(({ key: mealName, label }) => {
                    const logsForMeal = foodLogs.filter((l: NutritionLog) =>
                        mealName === 'SNACK' ? (l.mealType === 'SNACK' || !l.mealType) : l.mealType === mealName
                    );
                    const totalCals = logsForMeal.reduce((sum: number, log: NutritionLog) => sum + (log.calories || 0), 0);
                    const isPopulated = logsForMeal.length > 0;

                    return (
                        <div key={mealName}>
                            <div className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-surface-hover transition-colors">
                                <button
                                    type="button"
                                    className="flex items-baseline gap-2.5 text-left flex-1 min-w-0 cursor-pointer"
                                    onClick={onOpenHistory}
                                >
                                    <h4 className="text-sm font-semibold text-foreground">{label}</h4>
                                    <span className="text-xs font-mono tabular-nums text-foreground-muted">
                                        {totalCals > 0 ? `${Math.round(totalCals)} kcal` : 'Not logged'}
                                    </span>
                                </button>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    {!isPopulated && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                copyYesterdayMutation.mutate({ mealType: mealName });
                                            }}
                                            disabled={copyYesterdayMutation.isPending}
                                            className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground-secondary hover:text-foreground transition-colors disabled:opacity-50"
                                        >
                                            {copyYesterdayMutation.isPending && copyYesterdayMutation.variables?.mealType === mealName
                                                ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                                : <Copy className="w-3 h-3" aria-hidden="true" />}
                                            Yesterday
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        aria-label={`Add food to ${label.toLowerCase()}`}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onQuickAddMeal(mealName);
                                        }}
                                        className="inline-flex items-center justify-center w-8 h-8 rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors shrink-0"
                                    >
                                        <Plus className="w-4 h-4" aria-hidden="true" />
                                    </button>
                                </div>
                            </div>

                            {isPopulated && (
                                <div className="px-4 pb-3 pt-0.5 space-y-2 border-t border-line/60 bg-background-tertiary/30">
                                    {logsForMeal.map((log: NutritionLog) => (
                                        <button
                                            key={log.id}
                                            type="button"
                                            className="w-full flex justify-between items-center group text-left py-1 cursor-pointer"
                                            onClick={onOpenHistory}
                                        >
                                            <div className="flex-1 min-w-0 pr-4">
                                                <p className="text-xs sm:text-sm font-medium text-foreground-secondary truncate group-hover:text-foreground transition-colors">
                                                    {log.foodItem?.name || 'Unknown Food'}
                                                </p>
                                                <p className="text-[11px] font-mono tabular-nums text-foreground-muted">
                                                    {log.quantity}x{log.foodItem?.servingSize ? ` (${log.foodItem.servingSize})` : ''}
                                                </p>
                                            </div>
                                            <div className="text-right shrink-0 font-mono tabular-nums">
                                                <p className="text-xs sm:text-sm font-semibold text-foreground">{Math.round(log.calories)} kcal</p>
                                                <p className="text-[11px] text-foreground-muted">
                                                    {Math.round(log.protein)}P · {Math.round(log.carbs)}C · {Math.round(log.fats)}F
                                                </p>
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </section>
    );
}
