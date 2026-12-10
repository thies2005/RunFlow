'use client';

import { useContext, useEffect, useId, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { toast } from 'sonner';

const FEEL_OPTIONS = [
    { value: 'GREAT', label: 'Great' },
    { value: 'GOOD', label: 'Good' },
    { value: 'OK', label: 'OK' },
    { value: 'TIRED', label: 'Tired' },
    { value: 'DRAINED', label: 'Drained' },
] as const;

interface GearOption {
    id: string;
    name: string;
    type: string;
    isRetired?: boolean;
    retiredAt: string | null;
}

interface ActivityPostWorkoutBarProps {
    activityId: string;
    initialRpe?: number | null;
    initialFeel?: string | null;
    initialGearId?: string | null;
    hasInitialActivity?: boolean;
}

export function ActivityPostWorkoutBar({
    activityId,
    initialRpe,
    initialFeel,
    initialGearId,
    hasInitialActivity = false,
}: ActivityPostWorkoutBarProps) {
    const queryClient = useContext(QueryClientContext);
    const gearSelectId = useId();
    const [rpe, setRpe] = useState<number | null>(initialRpe ?? null);
    const [feel, setFeel] = useState<string | null>(initialFeel ?? null);
    const [gearId, setGearId] = useState<string>(initialGearId ?? '');
    const [gearOptions, setGearOptions] = useState<GearOption[]>([]);
    const [saving, setSaving] = useState(false);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
        setRpe(initialRpe ?? null);
        setFeel(initialFeel ?? null);
        setGearId(initialGearId ?? '');
    }, [activityId, initialRpe, initialFeel, initialGearId]);

    useEffect(() => {
        let cancelled = false;
        const fetchGear = async (): Promise<GearOption[]> => {
            const r = await fetch('/api/gear');
            if (!r.ok) return [];
            const gearData = await r.json();
            return Array.isArray(gearData?.gear) ? gearData.gear : [];
        };
        const promise = queryClient
            ? queryClient.fetchQuery({ queryKey: ['gear'], queryFn: fetchGear, staleTime: 30_000 })
            : fetchGear();
        promise
            .then((items) => {
                if (!cancelled && Array.isArray(items)) {
                    setGearOptions(items);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [queryClient]);

    useEffect(() => {
        if (hasInitialActivity) {
            setLoaded(true);
            return;
        }
        let cancelled = false;
        setLoaded(false);
        fetch(`/api/activities/${activityId}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((actData) => {
                if (cancelled) return;
                if (actData) {
                    setRpe(typeof actData.actualRpe === 'number' ? actData.actualRpe : null);
                    setFeel(typeof actData.feel === 'string' ? actData.feel : null);
                    setGearId(typeof actData.gearId === 'string' ? actData.gearId : '');
                }
                setLoaded(true);
            })
            .catch(() => {
                if (!cancelled) setLoaded(true);
            });
        return () => {
            cancelled = true;
        };
    }, [activityId, hasInitialActivity]);

    async function patchActivity(
        payload: { actualRpe?: number | null; feel?: string | null; gearId?: string | null },
        revert: () => void
    ) {
        setSaving(true);
        try {
            const res = await fetch(`/api/activities/${activityId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw new Error(errData.error || 'Failed to save');
            }
            toast.success('Activity updated');
            if (queryClient) {
                await Promise.all([
                    queryClient.invalidateQueries({ queryKey: ['activities'] }),
                    queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
                    queryClient.invalidateQueries({ queryKey: ['dashboard-data'] }),
                    queryClient.invalidateQueries({ queryKey: ['calendar-fitness-history'] }),
                    queryClient.invalidateQueries({ queryKey: ['gear'] }),
                ]);
            }
        } catch (err) {
            revert();
            toast.error(err instanceof Error ? err.message : 'Could not save activity details');
        } finally {
            setSaving(false);
        }
    }

    if (!loaded) return null;

    const selectableGear = gearOptions.filter(
        (g) => (!g.isRetired && !g.retiredAt) || g.id === gearId
    );

    return (
        <div className="mb-6 rounded-md border border-line bg-background-tertiary p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted">
                    Session Feel, RPE &amp; Gear
                </h4>
                {saving && <span className="text-[11px] text-foreground-muted">Saving...</span>}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* RPE */}
                <div role="group" aria-label="Rate of Perceived Exertion">
                    <span className="block text-[11px] text-foreground-muted mb-1">
                        RPE {rpe != null ? `(${rpe}/10)` : ''}
                    </span>
                    <div className="flex flex-wrap gap-1">
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => (
                            <button
                                key={val}
                                type="button"
                                disabled={saving}
                                aria-pressed={rpe === val}
                                aria-label={`RPE ${val} out of 10`}
                                onClick={() => {
                                    const prev = rpe;
                                    const next = rpe === val ? null : val;
                                    setRpe(next);
                                    void patchActivity({ actualRpe: next }, () => setRpe(prev));
                                }}
                                className={`h-6 w-6 rounded text-[11px] font-mono border transition-colors ${
                                    rpe === val
                                        ? 'border-accent-blue bg-accent-blue text-white font-semibold'
                                        : 'border-line bg-background text-foreground-muted hover:text-foreground'
                                }`}
                            >
                                {val}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Feel */}
                <div role="group" aria-label="Session feel">
                    <span className="block text-[11px] text-foreground-muted mb-1">How did it feel?</span>
                    <div className="flex flex-wrap gap-1">
                        {FEEL_OPTIONS.map((opt) => (
                            <button
                                key={opt.value}
                                type="button"
                                disabled={saving}
                                aria-pressed={feel === opt.value}
                                onClick={() => {
                                    const prev = feel;
                                    const next = feel === opt.value ? null : opt.value;
                                    setFeel(next);
                                    void patchActivity({ feel: next }, () => setFeel(prev));
                                }}
                                className={`rounded px-2 py-1 text-[11px] border transition-colors ${
                                    feel === opt.value
                                        ? 'border-accent-blue bg-accent-blue/20 text-accent-blue font-medium'
                                        : 'border-line bg-background text-foreground-muted hover:text-foreground'
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Gear */}
                <div>
                    <label htmlFor={gearSelectId} className="block text-[11px] text-foreground-muted mb-1">
                        Gear Used
                    </label>
                    <select
                        id={gearSelectId}
                        value={gearId}
                        disabled={saving}
                        onChange={(e) => {
                            const prev = gearId;
                            const next = e.target.value;
                            setGearId(next);
                            void patchActivity({ gearId: next || null }, () => setGearId(prev));
                        }}
                        className="w-full rounded border border-line bg-background px-2.5 py-1 text-xs text-foreground"
                    >
                        <option value="">No gear assigned</option>
                        {selectableGear.map((g) => {
                            const retired = Boolean(g.isRetired || g.retiredAt);
                            return (
                                <option key={g.id} value={g.id}>
                                    {g.name} ({g.type}){retired ? ' [Retired]' : ''}
                                </option>
                            );
                        })}
                    </select>
                </div>
            </div>
        </div>
    );
}
