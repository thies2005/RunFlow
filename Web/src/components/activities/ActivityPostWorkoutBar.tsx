'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';

const FEEL_OPTIONS = [
    { value: 'GREAT', label: 'Great' },
    { value: 'GOOD', label: 'Good' },
    { value: 'OK', label: 'OK' },
    { value: 'TOUGH', label: 'Tough' },
    { value: 'TERRIBLE', label: 'Terrible' },
] as const;

interface GearOption {
    id: string;
    name: string;
    type: string;
    retiredAt: string | null;
}

export function ActivityPostWorkoutBar({ activityId }: { activityId: string }) {
    const [rpe, setRpe] = useState<number | null>(null);
    const [feel, setFeel] = useState<string | null>(null);
    const [gearId, setGearId] = useState<string>('');
    const [gearOptions, setGearOptions] = useState<GearOption[]>([]);
    const [saving, setSaving] = useState(false);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
        let cancelled = false;
        Promise.all([
            fetch(`/api/activities/${activityId}`).then((r) => (r.ok ? r.json() : null)),
            fetch('/api/gear').then((r) => (r.ok ? r.json() : null)),
        ])
            .then(([actData, gearData]) => {
                if (cancelled) return;
                if (actData) {
                    setRpe(typeof actData.actualRpe === 'number' ? actData.actualRpe : null);
                    setFeel(typeof actData.feel === 'string' ? actData.feel : null);
                    setGearId(typeof actData.gearId === 'string' ? actData.gearId : '');
                }
                if (Array.isArray(gearData?.gear)) {
                    setGearOptions(gearData.gear);
                }
                setLoaded(true);
            })
            .catch(() => {
                if (!cancelled) setLoaded(true);
            });
        return () => {
            cancelled = true;
        };
    }, [activityId]);

    async function patchActivity(payload: { actualRpe?: number | null; feel?: string | null; gearId?: string | null }) {
        setSaving(true);
        try {
            const res = await fetch(`/api/activities/${activityId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) throw new Error('Failed to save');
            toast.success('Activity updated');
        } catch {
            toast.error('Could not save activity details');
        } finally {
            setSaving(false);
        }
    }

    if (!loaded) return null;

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
                <div>
                    <label className="block text-[11px] text-foreground-muted mb-1">
                        RPE {rpe != null ? `(${rpe}/10)` : ''}
                    </label>
                    <div className="flex flex-wrap gap-1">
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => (
                            <button
                                key={val}
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                    const next = rpe === val ? null : val;
                                    setRpe(next);
                                    void patchActivity({ actualRpe: next });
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
                <div>
                    <label className="block text-[11px] text-foreground-muted mb-1">How did it feel?</label>
                    <div className="flex flex-wrap gap-1">
                        {FEEL_OPTIONS.map((opt) => (
                            <button
                                key={opt.value}
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                    const next = feel === opt.value ? null : opt.value;
                                    setFeel(next);
                                    void patchActivity({ feel: next });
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
                    <label className="block text-[11px] text-foreground-muted mb-1">Gear Used</label>
                    <select
                        value={gearId}
                        disabled={saving}
                        onChange={(e) => {
                            const next = e.target.value;
                            setGearId(next);
                            void patchActivity({ gearId: next || null });
                        }}
                        className="w-full rounded border border-line bg-background px-2.5 py-1 text-xs text-foreground"
                    >
                        <option value="">No gear assigned</option>
                        {gearOptions.map((g) => (
                            <option key={g.id} value={g.id}>
                                {g.name} ({g.type})
                            </option>
                        ))}
                    </select>
                </div>
            </div>
        </div>
    );
}
