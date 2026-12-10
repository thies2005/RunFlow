'use client';

import { useState, useCallback, useId } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, CheckCircle2, Wrench, RotateCcw, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';

interface GearComponentItem {
    id: string;
    name: string;
    type: string;
    installedDistanceMeters: number;
    maxDistanceMeters: number | null;
    currentDistanceMeters: number;
    wearPct: number | null;
    isRetired: boolean;
    retiredAt: string | null;
}

interface GearItem {
    id: string;
    name: string;
    brand: string | null;
    model: string | null;
    type: 'SHOE' | 'BIKE' | 'OTHER' | string;
    maxDistanceMeters: number | null;
    initialDistanceMeters: number;
    totalDistanceMeters: number;
    wearPct: number | null;
    purchasePrice: number | null;
    costPerKm: number | null;
    isPrimary: boolean;
    isRetired: boolean;
    retiredAt: string | null;
    externalId: string | null;
    activityCount: number;
    components: GearComponentItem[];
}

export function GearManager({ onBack: _onBack }: { onBack?: () => void }) {
    const fieldId = useId();
    const queryClient = useQueryClient();
    const [showRetired, setShowRetired] = useState(false);
    const [showAddForm, setShowAddForm] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

    // Add gear form state
    const [name, setName] = useState('');
    const [brand, setBrand] = useState('');
    const [model, setModel] = useState('');
    const [type, setType] = useState<'SHOE' | 'BIKE' | 'OTHER'>('SHOE');
    const [maxDistanceKm, setMaxDistanceKm] = useState('700');
    const [initialDistanceKm, setInitialDistanceKm] = useState('0');
    const [purchasePrice, setPurchasePrice] = useState('');
    const [isPrimary, setIsPrimary] = useState(false);

    // Add component inline state
    const [addingComponentFor, setAddingComponentFor] = useState<string | null>(null);
    const [compName, setCompName] = useState('');
    const [compType, setCompType] = useState<'CHAIN' | 'TIRES' | 'CASSETTE' | 'BRAKE_PADS' | 'INSOLES' | 'OTHER'>('CHAIN');
    const [compMaxKm, setCompMaxKm] = useState('4000');

    const { data: gearList = [], isLoading: loading } = useQuery<GearItem[]>({
        queryKey: ['gear'],
        queryFn: async () => {
            const res = await fetch('/api/gear');
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || 'Failed to load gear');
            }
            const data = await res.json();
            return data.gear ?? [];
        },
        staleTime: 30_000,
    });

    const loadGear = useCallback(async () => {
        await queryClient.invalidateQueries({ queryKey: ['gear'] });
    }, [queryClient]);

    async function handleCreateGear(e: React.FormEvent) {
        e.preventDefault();
        if (submitting || !name.trim()) return;
        setSubmitting(true);
        try {
            const parsedMaxKm = maxDistanceKm.trim() ? parseFloat(maxDistanceKm) : null;
            const parsedInitialKm = initialDistanceKm.trim() ? parseFloat(initialDistanceKm) : 0;
            const parsedPrice = purchasePrice.trim() ? parseFloat(purchasePrice) : null;

            const res = await fetch('/api/gear', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: name.trim(),
                    brand: brand.trim() || null,
                    model: model.trim() || null,
                    type,
                    maxDistanceMeters: parsedMaxKm && Number.isFinite(parsedMaxKm) ? Math.round(parsedMaxKm * 1000) : null,
                    initialDistanceMeters: Number.isFinite(parsedInitialKm) ? Math.round(parsedInitialKm * 1000) : 0,
                    purchasePrice: parsedPrice != null && Number.isFinite(parsedPrice) ? parsedPrice : null,
                    isPrimary,
                }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || 'Failed to add gear');
            }
            toast.success('Gear added');
            setName('');
            setBrand('');
            setModel('');
            setPurchasePrice('');
            setInitialDistanceKm('0');
            setIsPrimary(false);
            setShowAddForm(false);
            await loadGear();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to add gear');
        } finally {
            setSubmitting(false);
        }
    }

    async function handleToggleRetire(item: GearItem) {
        if (busyId) return;
        setBusyId(item.id);
        try {
            const res = await fetch(`/api/gear/${item.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isRetired: !item.isRetired }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || 'Failed to update gear');
            }
            toast.success(item.isRetired ? 'Gear reactivated' : 'Gear retired');
            await loadGear();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to update gear');
        } finally {
            setBusyId(null);
        }
    }

    async function handleDelete(item: GearItem) {
        if (busyId) return;
        setBusyId(item.id);
        try {
            const res = await fetch(`/api/gear/${item.id}`, { method: 'DELETE' });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || 'Failed to delete gear');
            }
            setConfirmDeleteId(null);
            toast.success('Gear removed');
            await Promise.all([
                loadGear(),
                queryClient.invalidateQueries({ queryKey: ['activities'] }),
            ]);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to delete gear');
        } finally {
            setBusyId(null);
        }
    }

    async function handleAddComponent(gearId: string, currentTotalMeters: number) {
        if (!compName.trim() || busyId) return;
        setBusyId(gearId);
        try {
            const parsedMaxKm = compMaxKm.trim() ? parseFloat(compMaxKm) : null;
            const res = await fetch(`/api/gear/${gearId}/components`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: compName.trim(),
                    type: compType,
                    installedDistanceMeters: currentTotalMeters,
                    maxDistanceMeters: parsedMaxKm != null && Number.isFinite(parsedMaxKm) && parsedMaxKm >= 1 ? Math.round(parsedMaxKm * 1000) : null,
                }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || 'Failed to add component');
            }
            toast.success('Component added');
            setCompName('');
            setAddingComponentFor(null);
            await loadGear();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to add component');
        } finally {
            setBusyId(null);
        }
    }

    const visibleGear = gearList.filter((g) => showRetired || !g.isRetired);

    return (
        <div className="p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
                <div>
                    <h2 className="text-lg font-semibold text-foreground">Gear &amp; Components</h2>
                    <p className="text-xs text-foreground-muted mt-0.5">
                        Track shoe mileage, bike components, cost per km, and automatic Strava gear sync.
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setShowRetired((s) => !s)}
                        className="rounded-md border border-line px-3 py-1.5 text-xs text-foreground-muted hover:text-foreground hover:bg-surface-hover"
                    >
                        {showRetired ? 'Hide retired' : 'Show retired'}
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowAddForm((s) => !s)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-accent-blue px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        Add Gear
                    </button>
                </div>
            </div>

            {showAddForm && (
                <form onSubmit={handleCreateGear} className="rounded-md border border-line bg-background p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label htmlFor={`${fieldId}-name`} className="block text-xs text-foreground-muted mb-1">Name *</label>
                            <input
                                id={`${fieldId}-name`}
                                type="text"
                                required
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Nike Vaporfly 3"
                                className="w-full rounded-md border border-line bg-background-secondary px-3 py-1.5 text-sm text-foreground"
                            />
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-type`} className="block text-xs text-foreground-muted mb-1">Type</label>
                            <select
                                id={`${fieldId}-type`}
                                value={type}
                                onChange={(e) => {
                                    const next = e.target.value as 'SHOE' | 'BIKE' | 'OTHER';
                                    setType(next);
                                    setMaxDistanceKm(next === 'BIKE' ? '20000' : next === 'SHOE' ? '700' : '5000');
                                }}
                                className="w-full rounded-md border border-line bg-background-secondary px-3 py-1.5 text-sm text-foreground"
                            >
                                <option value="SHOE">Running Shoe</option>
                                <option value="BIKE">Bike</option>
                                <option value="OTHER">Other</option>
                            </select>
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-brand`} className="block text-xs text-foreground-muted mb-1">Brand</label>
                            <input
                                id={`${fieldId}-brand`}
                                type="text"
                                value={brand}
                                onChange={(e) => setBrand(e.target.value)}
                                placeholder="e.g. Nike, Canyon"
                                className="w-full rounded-md border border-line bg-background-secondary px-3 py-1.5 text-sm text-foreground"
                            />
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-model`} className="block text-xs text-foreground-muted mb-1">Model</label>
                            <input
                                id={`${fieldId}-model`}
                                type="text"
                                value={model}
                                onChange={(e) => setModel(e.target.value)}
                                placeholder="e.g. Aeroad CF SLX"
                                className="w-full rounded-md border border-line bg-background-secondary px-3 py-1.5 text-sm text-foreground"
                            />
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-max-life`} className="block text-xs text-foreground-muted mb-1">Max Life (km)</label>
                            <input
                                id={`${fieldId}-max-life`}
                                type="number"
                                min="1"
                                step="1"
                                value={maxDistanceKm}
                                onChange={(e) => setMaxDistanceKm(e.target.value)}
                                className="w-full rounded-md border border-line bg-background-secondary px-3 py-1.5 text-sm text-foreground"
                            />
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-initial-dist`} className="block text-xs text-foreground-muted mb-1">Initial Distance (km)</label>
                            <input
                                id={`${fieldId}-initial-dist`}
                                type="number"
                                min="0"
                                step="1"
                                value={initialDistanceKm}
                                onChange={(e) => setInitialDistanceKm(e.target.value)}
                                className="w-full rounded-md border border-line bg-background-secondary px-3 py-1.5 text-sm text-foreground"
                            />
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-cost`} className="block text-xs text-foreground-muted mb-1">Purchase Cost (optional)</label>
                            <input
                                id={`${fieldId}-cost`}
                                type="number"
                                min="0"
                                step="0.01"
                                value={purchasePrice}
                                onChange={(e) => setPurchasePrice(e.target.value)}
                                placeholder="e.g. 220"
                                className="w-full rounded-md border border-line bg-background-secondary px-3 py-1.5 text-sm text-foreground"
                            />
                        </div>
                        <div className="flex items-end pb-1.5">
                            <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={isPrimary}
                                    onChange={(e) => setIsPrimary(e.target.checked)}
                                    className="rounded border-line"
                                />
                                Primary {type.toLowerCase()}
                            </label>
                        </div>
                    </div>
                    <div className="flex justify-end gap-2 pt-2">
                        <button
                            type="button"
                            onClick={() => setShowAddForm(false)}
                            className="rounded-md border border-line px-3 py-1.5 text-xs text-foreground-muted hover:text-foreground"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={submitting}
                            className="rounded-md bg-accent-blue px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                        >
                            {submitting ? 'Saving...' : 'Save Gear'}
                        </button>
                    </div>
                </form>
            )}

            {loading ? (
                <div className="text-sm text-foreground-muted py-8 text-center">Loading gear...</div>
            ) : visibleGear.length === 0 ? (
                <div className="rounded-md border border-dashed border-line p-8 text-center">
                    <p className="text-sm text-foreground-muted">
                        No gear tracked yet. Add your running shoes or bikes, or sync Strava to import them automatically.
                    </p>
                </div>
            ) : (
                <div className="space-y-3">
                    {visibleGear.map((item) => {
                        const totalKm = item.totalDistanceMeters / 1000;
                        const maxKm = item.maxDistanceMeters != null ? Math.round(item.maxDistanceMeters / 1000) : null;
                        const wearPct = item.wearPct ?? 0;
                        const isOverdue = item.wearPct != null && item.wearPct >= 100;
                        const isWarning = item.wearPct != null && item.wearPct >= 85 && item.wearPct < 100;
                        const barColor = isOverdue ? 'bg-rose-500' : isWarning ? 'bg-amber-500 dark:bg-amber-400' : 'bg-emerald-500';
                        const isBusy = busyId === item.id;
                        return (
                            <div
                                key={item.id}
                                className={`rounded-md border p-4 space-y-3 ${item.isRetired ? 'border-line/60 bg-background/50 opacity-70' : 'border-line bg-background'}`}
                            >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-sm font-semibold text-foreground">{item.name}</span>
                                            <span className="rounded bg-background-tertiary border border-line px-1.5 py-0.5 text-[10px] font-medium text-foreground-muted">
                                                {item.type}
                                            </span>
                                            {item.isPrimary && (
                                                <span className="rounded bg-accent-blue/15 text-accent-blue px-1.5 py-0.5 text-[10px] font-medium">
                                                    Primary
                                                </span>
                                            )}
                                            {item.externalId && (
                                                <span className="rounded bg-orange-500/15 text-orange-600 dark:text-orange-400 px-1.5 py-0.5 text-[10px] font-medium">
                                                    Strava
                                                </span>
                                            )}
                                            {item.isRetired && (
                                                <span className="rounded bg-background-tertiary text-foreground-muted px-1.5 py-0.5 text-[10px]">
                                                    Retired
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-xs text-foreground-muted mt-0.5">
                                            {[item.brand, item.model].filter(Boolean).join(' ') || `${item.activityCount} activities logged`}
                                            {item.costPerKm != null && ` · ${item.costPerKm.toFixed(2)}/km`}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        {(item.type === 'BIKE' || item.type === 'SHOE') && !item.isRetired && (
                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => {
                                                    const nextOpen = addingComponentFor === item.id ? null : item.id;
                                                    setAddingComponentFor(nextOpen);
                                                    if (nextOpen) {
                                                        setCompType(item.type === 'SHOE' ? 'INSOLES' : 'CHAIN');
                                                        setCompMaxKm(item.type === 'SHOE' ? '500' : '4000');
                                                    }
                                                }}
                                                className="inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-foreground-muted hover:text-foreground disabled:opacity-50"
                                                title={item.type === 'SHOE' ? 'Add shoe component (insoles)' : 'Add bike component (chain, tires, cassette)'}
                                            >
                                                <Wrench className="w-3 h-3" />
                                                Component
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => handleToggleRetire(item)}
                                            className="inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] text-foreground-muted hover:text-foreground disabled:opacity-50"
                                        >
                                            {item.isRetired ? <RotateCcw className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                                            {item.isRetired ? 'Restore' : 'Retire'}
                                        </button>
                                        {confirmDeleteId === item.id ? (
                                            <span className="inline-flex items-center gap-1">
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => handleDelete(item)}
                                                    className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/25 disabled:opacity-50"
                                                >
                                                    Confirm
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => setConfirmDeleteId(null)}
                                                    className="rounded border border-line px-2 py-1 text-[11px] text-foreground-muted hover:text-foreground"
                                                >
                                                    Cancel
                                                </button>
                                            </span>
                                        ) : (
                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => setConfirmDeleteId(item.id)}
                                                className="rounded border border-line p-1 text-foreground-muted hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50"
                                                aria-label={`Delete ${item.name}`}
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {/* Mileage bar */}
                                <div className="space-y-1">
                                    <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                                        <span className="text-foreground">
                                            {totalKm.toFixed(1)} km
                                            {maxKm ? ` / ${maxKm} km` : ''}
                                        </span>
                                        {item.wearPct != null && (
                                            <span className={`inline-flex items-center gap-1 ${isOverdue ? 'text-rose-600 dark:text-rose-400 font-semibold' : isWarning ? 'text-amber-600 dark:text-amber-400' : 'text-foreground-muted'}`}>
                                                {(isOverdue || isWarning) && <AlertTriangle className="w-3 h-3" />}
                                                {Math.round(wearPct)}% wear
                                            </span>
                                        )}
                                    </div>
                                    {maxKm && (
                                        <div className="h-2 w-full rounded-full bg-background-tertiary overflow-hidden">
                                            <div
                                                className={`h-full rounded-full transition-all ${barColor}`}
                                                style={{ width: `${Math.min(100, Math.max(0, wearPct))}%` }}
                                            />
                                        </div>
                                    )}
                                </div>

                                {/* Components */}
                                {item.components.length > 0 && (
                                    <div className="pt-2 border-t border-line/60 space-y-1.5">
                                        <p className="text-[11px] font-medium text-foreground-muted uppercase tracking-wide">Components</p>
                                        {item.components.map((c) => {
                                            const compKm = c.currentDistanceMeters / 1000;
                                            const compMaxKmVal = c.maxDistanceMeters != null ? Math.round(c.maxDistanceMeters / 1000) : null;
                                            const compWear = c.wearPct ?? 0;
                                            return (
                                                <div key={c.id} className="flex items-center justify-between text-xs">
                                                    <span className="text-foreground">
                                                        {c.name} <span className="text-foreground-muted">({c.type})</span>
                                                    </span>
                                                    <span className={`font-mono tabular-nums ${compWear >= 100 ? 'text-rose-600 dark:text-rose-400' : compWear >= 85 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground-muted'}`}>
                                                        {compKm.toFixed(0)}{compMaxKmVal ? ` / ${compMaxKmVal}` : ''} km
                                                        {c.wearPct != null ? ` (${Math.round(compWear)}%)` : ''}
                                                    </span>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}

                                {addingComponentFor === item.id && (
                                    <div className="pt-2 border-t border-line/60 flex flex-wrap items-center gap-2">
                                        <input
                                            type="text"
                                            value={compName}
                                            onChange={(e) => setCompName(e.target.value)}
                                            aria-label="Component name"
                                            placeholder={item.type === 'SHOE' ? 'Component name (e.g. Superfeet Insoles)' : 'Component name (e.g. Ultegra Chain)'}
                                            className="flex-1 min-w-[160px] rounded border border-line bg-background-secondary px-2 py-1 text-xs text-foreground"
                                        />
                                        <select
                                            value={compType}
                                            onChange={(e) => setCompType(e.target.value as typeof compType)}
                                            aria-label="Component type"
                                            className="rounded border border-line bg-background-secondary px-2 py-1 text-xs text-foreground"
                                        >
                                            <option value="CHAIN">Chain</option>
                                            <option value="TIRES">Tires</option>
                                            <option value="CASSETTE">Cassette</option>
                                            <option value="BRAKE_PADS">Brake Pads</option>
                                            <option value="INSOLES">Insoles</option>
                                            <option value="OTHER">Other</option>
                                        </select>
                                        <input
                                            type="number"
                                            value={compMaxKm}
                                            onChange={(e) => setCompMaxKm(e.target.value)}
                                            aria-label="Component max distance in km"
                                            className="w-24 rounded border border-line bg-background-secondary px-2 py-1 text-xs text-foreground"
                                            placeholder="Max km"
                                        />
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => handleAddComponent(item.id, item.totalDistanceMeters)}
                                            className="rounded bg-accent-blue px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                                        >
                                            {isBusy ? 'Adding...' : 'Add'}
                                        </button>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
