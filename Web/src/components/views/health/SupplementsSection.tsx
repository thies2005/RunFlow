import { BarChart3, Check, Plus } from 'lucide-react';
import { SupplementItem } from '@/components/health/SupplementItem';
import type { Supplement, SupplementStack, SupplementLog } from '@/lib/types/health';

type StackWithSupplements = SupplementStack & { supplements: Supplement[] };

interface Props {
    supplements: Supplement[];
    stacks: StackWithSupplements[];
    morningStandalone: Supplement[];
    noonStandalone: Supplement[];
    eveningStandalone: Supplement[];
    isLoading: boolean;
    getSupplementLog: (_supplementId: string) => SupplementLog | undefined;
    onOpenAnalytics: () => void;
    onAddStack: () => void;
    onAddSupplement: () => void;
    onEditStack: (_stack: StackWithSupplements) => void;
    onEditSupplement: (_supplement: Supplement) => void;
    onToggleStack: (_stackId: string, _taken: boolean) => void;
    onToggleSupplement: (_supplementId: string, _taken: boolean) => void;
    onShowStats: (_config: { targetId: string; targetType: 'supplement' | 'stack'; targetName: string }) => void;
    pendingSupplementId?: string | null;
    pendingStackId?: string | null;
}

export function SupplementsSection({
    supplements,
    stacks,
    morningStandalone,
    noonStandalone,
    eveningStandalone,
    isLoading,
    getSupplementLog,
    onOpenAnalytics,
    onAddStack,
    onAddSupplement,
    onEditStack,
    onEditSupplement,
    onToggleStack,
    onToggleSupplement,
    onShowStats,
    pendingSupplementId,
    pendingStackId,
}: Props) {
    const renderSupplementItem = (supp: Supplement) => {
        const log = getSupplementLog(supp.id);
        const isTaken = log?.taken || false;

        return (
            <SupplementItem
                key={supp.id}
                supplement={supp}
                isTaken={isTaken}
                variant="standalone"
                isPending={pendingSupplementId === supp.id}
                onEdit={onEditSupplement}
                onToggle={(id, taken) => onToggleSupplement(id, taken)}
                onShowStats={(id, name) => onShowStats({ targetId: id, targetType: 'supplement', targetName: name })}
            />
        );
    };

    const renderStack = (stack: StackWithSupplements) => {
        const activeSupplements = (stack.supplements || []).filter((supp: Supplement) => {
            if (supp.isActive === false) return false;
            return true;
        });
        const hasSupplements = activeSupplements.length > 0;
        const allTaken = hasSupplements && activeSupplements.every((supp: Supplement) => getSupplementLog(supp.id)?.taken);

        return (
            <div key={stack.id} className="mb-4 bg-background-tertiary border border-line rounded-md overflow-hidden group">
                <div className="flex items-center justify-between p-3 bg-background-tertiary border-b border-line hover:bg-glass-bg-hover transition-colors">
                    <button type="button" className="flex-1 text-left" onClick={() => onEditStack(stack)}>
                        <h4 className="text-sm font-semibold text-foreground group-hover:text-accent-blue transition-colors flex items-center gap-1.5">
                            {stack.name} {stack.timeOfDay && <span className="text-[10px] font-semibold text-foreground-muted bg-glass-bg px-1.5 py-0.5 rounded ml-1">{stack.timeOfDay}</span>}
                        </h4>
                        <p className="text-[10px] font-mono text-foreground-muted mt-0.5">{stack.supplements?.length || 0} items</p>
                    </button>

                    {hasSupplements && (
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                aria-label={`View ${stack.name} stats`}
                                onClick={() => onShowStats({ targetId: stack.id, targetType: 'stack', targetName: stack.name })}
                                className="w-6 h-6 rounded flex items-center justify-center opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity bg-glass-bg hover:bg-background-tertiary"
                            >
                                <BarChart3 className="w-3 h-3 text-foreground-muted" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                aria-label={`${allTaken ? 'Untake' : 'Take'} ${stack.name}`}
                                onClick={() => onToggleStack(stack.id, !allTaken)}
                                disabled={pendingStackId === stack.id}
                                className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors border ${allTaken ? 'bg-positive border-positive text-white' : 'bg-transparent border-line-strong text-foreground-muted hover:border-foreground-muted'} disabled:opacity-50`}
                            >
                                {allTaken ? <Check className="w-4 h-4" aria-hidden="true" /> : <div className="w-2.5 h-2.5 rounded-full bg-background-secondary" />}
                            </button>
                        </div>
                    )}
                </div>

                {hasSupplements && (
                    <div className="p-2 space-y-1">
                        {activeSupplements.map((supp: Supplement) => {
                            const log = getSupplementLog(supp.id);
                            const isTaken = log?.taken || false;

                            return (
                                <SupplementItem
                                    key={supp.id}
                                    supplement={supp}
                                    isTaken={isTaken}
                                    variant="stack-item"
                                    isPending={pendingSupplementId === supp.id}
                                    onEdit={onEditSupplement}
                                    onToggle={(id, taken) => onToggleSupplement(id, taken)}
                                />
                            );
                        })}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="glass-card p-4 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-line">
                <h3 className="font-semibold text-foreground text-sm">Daily supplements</h3>
                <div className="flex flex-wrap items-center gap-1.5">
                    <button
                        type="button"
                        onClick={onOpenAnalytics}
                        className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors"
                    >
                        <BarChart3 className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" aria-hidden="true" /> Analytics
                    </button>
                    <button
                        type="button"
                        onClick={onAddStack}
                        className="inline-flex items-center gap-1 h-8 px-2.5 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors"
                    >
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Stack
                    </button>
                    <button
                        type="button"
                        onClick={onAddSupplement}
                        className="inline-flex items-center gap-1 h-8 px-2.5 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors"
                    >
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Supplement
                    </button>
                </div>
            </div>

            {isLoading ? (
                <p className="text-xs text-foreground-muted">Loading supplements...</p>
            ) : supplements.length === 0 && stacks.length === 0 ? (
                <div className="grid grid-cols-2 gap-2.5 mt-1">
                    <button type="button" onClick={onAddSupplement} className="text-center py-5 px-3 border border-dashed border-line hover:border-line-strong hover:bg-background-tertiary rounded-md transition-colors group flex flex-col items-center justify-center gap-1.5">
                        <Plus className="w-4 h-4 text-foreground-muted group-hover:text-foreground transition-colors" aria-hidden="true" />
                        <p className="text-xs text-foreground-muted font-medium group-hover:text-foreground transition-colors">Add supplement</p>
                    </button>
                    <button type="button" onClick={onAddStack} className="text-center py-5 px-3 border border-dashed border-line hover:border-[var(--accent-cobalt)]/50 hover:bg-[var(--accent-cobalt-soft)] rounded-md transition-colors group flex flex-col items-center justify-center gap-1.5">
                        <Plus className="w-4 h-4 text-[var(--accent-cobalt)]" aria-hidden="true" />
                        <p className="text-xs text-foreground-muted font-medium group-hover:text-[var(--accent-cobalt)] transition-colors">Create stack</p>
                    </button>
                </div>
            ) : (
                <div className="space-y-4">
                    {stacks.slice().sort((a: StackWithSupplements, b: StackWithSupplements) => {
                        const order: Record<string, number> = { MORNING: 1, NOON: 2, EVENING: 3 };
                        const valA = order[a.timeOfDay ?? ''] || 4;
                        const valB = order[b.timeOfDay ?? ''] || 4;
                        return valA - valB;
                    }).map(renderStack)}

                    {morningStandalone.length > 0 && <div><h4 className="text-[10px] font-semibold text-foreground-muted mb-2 px-1">Morning Standalones</h4>{morningStandalone.map(renderSupplementItem)}</div>}
                    {noonStandalone.length > 0 && <div><h4 className="text-[10px] font-semibold text-foreground-muted mb-2 mt-4 px-1">Noon Standalones</h4>{noonStandalone.map(renderSupplementItem)}</div>}
                    {eveningStandalone.length > 0 && <div><h4 className="text-[10px] font-semibold text-foreground-muted mb-2 mt-4 px-1">Evening Standalones</h4>{eveningStandalone.map(renderSupplementItem)}</div>}
                </div>
            )}
        </div>
    );
}
