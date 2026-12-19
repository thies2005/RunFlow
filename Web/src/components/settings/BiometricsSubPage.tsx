'use client';

import { useState, useEffect, useRef } from 'react';
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query';
import { Save } from 'lucide-react';
import { Input } from '@/components/ui/Input';
import { BIOMETRIC_RANGES, fromBiometricDisplay, toBiometricDisplay, type Biometric } from '@/lib/units/biometrics';

// Keep the canonical value separate from the editable text: switching units must
// not round stored measurements or turn a temporarily empty input into a default.
function useBiometricDraft(kind: Biometric, useImperial: boolean) {
    const [draft, setDraft] = useState<{ value: number | null; text: string; dirty: boolean }>({ value: null, text: '', dirty: false });
    const format = (value: number | null, imperial: boolean) => value === null ? ''
        : String(imperial ? Number(toBiometricDisplay(value, kind, true).toFixed(2)) : value);
    const range = BIOMETRIC_RANGES[kind];
    const min = toBiometricDisplay(range.min, kind, useImperial);
    const max = toBiometricDisplay(range.max, kind, useImperial);
    const minLabel = useImperial ? (Math.ceil(min * 100) / 100).toFixed(2) : min;
    const maxLabel = useImperial ? (Math.floor(max * 100) / 100).toFixed(2) : max;
    const error = draft.dirty && (draft.value === null || draft.value < range.min || draft.value > range.max)
        ? `Enter ${minLabel}–${maxLabel} ${useImperial ? range.imperialUnit : range.unit}.`
        : undefined;
    return {
        ...draft,
        error,
        load(value: unknown, imperial: boolean) {
            const canonical = typeof value === 'number' && Number.isFinite(value) ? value : null;
            setDraft({ value: canonical, text: format(canonical, imperial), dirty: false });
        },
        edit(text: string) {
            const value = text.trim() === '' ? null : fromBiometricDisplay(Number(text), kind, useImperial);
            setDraft({ text, value: value !== null && Number.isFinite(value) ? value : null, dirty: true });
        },
        switchUnits(imperial: boolean) {
            setDraft(prev => ({ ...prev, text: format(prev.value, imperial) }));
        },
        markSaved() { setDraft(prev => ({ ...prev, dirty: false })); },
        min,
        max,
    };
}

export function BiometricsSubPage({ onBack: _onBack }: { onBack: () => void }) {
    const queryClient = useQueryClient();
    const { data: settingsData, isError: settingsError, refetch } = useQuery({
        queryKey: ['user-settings'],
        queryFn: async () => {
            const res = await fetch('/api/settings/update-vdot');
            if (!res.ok) throw new Error('Failed to fetch settings');
            return res.json();
        },
        refetchOnWindowFocus: false,
    });

    const profileDirty = useRef(false);
    const [includeCrossTraining, setIncludeCrossTraining] = useState(false);
    const [useImperial, setUseImperial] = useState(false);
    const weight = useBiometricDraft('weight', useImperial);
    const height = useBiometricDraft('height', useImperial);
    const [healthTrackingEnabled, setHealthTrackingEnabled] = useState(false);
    const [effectiveVo2maxCorrectionFactor, setEffectiveVo2maxCorrectionFactor] = useState(1.0);
    const [vdotCorrectionFactor, setVdotCorrectionFactor] = useState(1.0);
    const [message, setMessage] = useState('');

    useEffect(() => {
        if (settingsData) {
            if (!profileDirty.current) {
                const imperial = settingsData.useImperial === true;
                weight.load(settingsData.weight, imperial);
                height.load(settingsData.height, imperial);
                setIncludeCrossTraining(settingsData.includeCrossTraining === true);
                setUseImperial(imperial);
            }
            if (typeof settingsData.healthTrackingEnabled === 'boolean') setHealthTrackingEnabled(settingsData.healthTrackingEnabled);
            if (typeof settingsData.effectiveVo2maxCorrectionFactor === 'number' && settingsData.effectiveVo2maxCorrectionFactor > 0) {
                setEffectiveVo2maxCorrectionFactor(settingsData.effectiveVo2maxCorrectionFactor);
            }
            if (typeof settingsData.vdotCorrectionFactor === 'number' && settingsData.vdotCorrectionFactor > 0) {
                setVdotCorrectionFactor(settingsData.vdotCorrectionFactor);
            }
        }
    // Hydrate only on a server response; draft changes must not reset the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [settingsData]);

    const saveMutation = useMutation({
        mutationFn: async () => {
            if (!settingsData || weight.error || height.error) throw new Error('Check the profile fields.');
            const res = await fetch('/api/settings/profile', {
                method: 'POST',
                body: JSON.stringify({
                    ...(weight.dirty && { weight: weight.value }),
                    ...(height.dirty && { height: height.value }),
                    includeCrossTraining,
                    useImperial,
                }),
                headers: { 'Content-Type': 'application/json' },
            });
            if (!res.ok) throw new Error('Failed to update');
            return res.json();
        },
        onSuccess: () => {
            profileDirty.current = false;
            weight.markSaved();
            height.markSaved();
            setMessage('Profile updated!');
            queryClient.invalidateQueries({ queryKey: ['user-settings'] });
            queryClient.invalidateQueries({ queryKey: ['analytics-stats'] });
            queryClient.invalidateQueries({ queryKey: ['cycling-settings'] });
            queryClient.invalidateQueries({ queryKey: ['cycling-analytics'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard-data'] });
            queryClient.invalidateQueries({ queryKey: ['coach-dashboard-context'] });
            setTimeout(() => setMessage(''), 2000);
        },
        onError: () => setMessage('Error updating profile.'),
    });

    const vdotCorrectionMutation = useMutation({
        mutationFn: async (payload: { manualEffectiveVo2maxFactor?: number; manualFactor?: number; correctionFactor?: number }) => {
            const res = await fetch('/api/settings/vdot-correction', {
                method: 'POST',
                body: JSON.stringify(payload),
                headers: { 'Content-Type': 'application/json' },
            });
            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                throw new Error(errorData.error || 'Failed to update calibration');
            }
            return res.json();
        },
        onSuccess: () => {
            setMessage('Calibration saved!');
            queryClient.invalidateQueries({ queryKey: ['user-settings'] });
            queryClient.invalidateQueries({ queryKey: ['analytics-stats'] });
            setTimeout(() => setMessage(''), 2000);
        },
        onError: (err: Error) => setMessage(`Error saving calibration: ${err.message}`),
    });

    const healthToggleMutation = useMutation({
        mutationFn: async (enabled: boolean) => {
            const res = await fetch('/api/user/health-settings', {
                method: 'PUT',
                body: JSON.stringify({ healthTrackingEnabled: enabled }),
                headers: { 'Content-Type': 'application/json' },
            });
            if (!res.ok) throw new Error('Failed');
            return res.json();
        },
        onSuccess: (data) => {
            setHealthTrackingEnabled(data.healthTrackingEnabled);
            queryClient.invalidateQueries({ queryKey: ['user-settings'] });
            setMessage(data.healthTrackingEnabled ? 'Health tracking enabled!' : 'Disabled.');
            setTimeout(() => setMessage(''), 2000);
        },
        onError: () => setMessage('Error updating health settings.'),
    });

    return (
        <div className="p-5 space-y-5">
            <h3 className="text-lg font-bold text-foreground">Biometrics</h3>
            <p className="text-sm text-foreground-secondary">Profile fields and unit preferences are saved with Save Profile. Calibration has its own Save Factor button.</p>

            {settingsError && <p role="alert" className="text-sm text-negative">Unable to load profile. <button type="button" onClick={() => refetch()}>Retry</button></p>}
            {!settingsData && !settingsError && <p role="status">Loading profile…</p>}
            <fieldset disabled={!settingsData || saveMutation.isPending} className="grid grid-cols-2 gap-4">
                <Input
                    label={useImperial ? 'Weight (lbs)' : 'Weight (kg)'}
                    id="weight"
                    type="number"
                    value={weight.text}
                    onChange={e => { profileDirty.current = true; weight.edit(e.target.value); setMessage(''); }}
                    min={weight.min}
                    max={weight.max}
                    step="any"
                    error={weight.error}
                />
                <Input
                    label={useImperial ? 'Height (in)' : 'Height (cm)'}
                    id="height"
                    type="number"
                    value={height.text}
                    onChange={e => { profileDirty.current = true; height.edit(e.target.value); setMessage(''); }}
                    min={height.min}
                    max={height.max}
                    step="any"
                    error={height.error}
                />
            </fieldset>

            <div className="space-y-3 pt-2 border-t border-line">
                <h4 className="text-xs text-accent-orange-text font-semibold">Marathon Shape</h4>
                <div className="flex items-center justify-between p-3 rounded-md bg-surface border border-line">
                    <div>
                        <p className="text-sm text-foreground">Include Cross-Training</p>
                        <p className="text-[10px] text-foreground-muted">Count cycling, swimming towards shape</p>
                    </div>
                    <button
                        type="button"
                        onClick={() => { profileDirty.current = true; setIncludeCrossTraining(!includeCrossTraining); }}
                        disabled={!settingsData || saveMutation.isPending}
                        role="switch" aria-checked={includeCrossTraining} aria-label="Include cross-training"
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${includeCrossTraining ? 'bg-accent-orange' : 'bg-line-strong'}`}
                    >
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${includeCrossTraining ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                </div>
            </div>

            <div className="space-y-3 pt-2 border-t border-line">
                <h4 className="text-xs text-accent-orange-text font-semibold">Running Fitness · Race Predictions</h4>

                <div className="p-3 rounded-md bg-surface border border-line space-y-2">
                    <div className="flex items-center justify-between">
                        <div>
                            <p className="text-sm text-foreground">Effective VO2max Correction Factor</p>
                            <p className="text-[10px] text-foreground-muted">Scales HR-based aerobic fitness for race predictions</p>
                        </div>
                        <span className="text-sm font-mono tabular-nums text-foreground shrink-0">{effectiveVo2maxCorrectionFactor.toFixed(2)}x</span>
                    </div>
                    <input
                        type="range"
                        min="0.85"
                        max="1.15"
                        step="0.01"
                        value={effectiveVo2maxCorrectionFactor}
                        onChange={e => setEffectiveVo2maxCorrectionFactor(parseFloat(e.target.value))}
                        className="w-full accent-accent-orange"
                        aria-label="Effective VO2max Correction Factor"
                    />
                    <div className="flex items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                setEffectiveVo2maxCorrectionFactor(1.0);
                                vdotCorrectionMutation.mutate({ manualEffectiveVo2maxFactor: 1.0 });
                            }}
                            disabled={vdotCorrectionMutation.isPending}
                            className="text-xs text-foreground-muted hover:text-foreground underline disabled:opacity-50"
                        >
                            Reset to 1.00x
                        </button>
                        <button
                            type="button"
                            onClick={() => vdotCorrectionMutation.mutate({ manualEffectiveVo2maxFactor: effectiveVo2maxCorrectionFactor })}
                            disabled={vdotCorrectionMutation.isPending}
                            className="px-3 py-1.5 rounded-md bg-[var(--primary-button-bg)] text-[var(--primary-button-fg)] text-xs font-medium disabled:opacity-50"
                        >
                            {vdotCorrectionMutation.isPending ? 'Saving...' : 'Save Factor'}
                        </button>
                    </div>
                </div>

                <div className="p-3 rounded-md bg-surface border border-line space-y-2">
                    <div className="flex items-center justify-between">
                        <div>
                            <p className="text-sm text-foreground">Training Pace Adjustment</p>
                            <p className="text-[10px] text-foreground-muted">Scales best-effort VDOT for training paces</p>
                        </div>
                        <span className="text-sm font-mono tabular-nums text-foreground shrink-0">{vdotCorrectionFactor.toFixed(2)}x</span>
                    </div>
                    <input
                        type="range"
                        min="0.75"
                        max="1.25"
                        step="0.01"
                        value={vdotCorrectionFactor}
                        onChange={e => setVdotCorrectionFactor(parseFloat(e.target.value))}
                        className="w-full accent-accent-orange"
                        aria-label="Training Pace Adjustment"
                    />
                    <div className="flex items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                setVdotCorrectionFactor(1.0);
                                vdotCorrectionMutation.mutate({ manualFactor: 1.0, correctionFactor: 1.0 });
                            }}
                            disabled={vdotCorrectionMutation.isPending}
                            className="text-xs text-foreground-muted hover:text-foreground underline disabled:opacity-50"
                        >
                            Reset to 1.00x
                        </button>
                        <button
                            type="button"
                            onClick={() => vdotCorrectionMutation.mutate({ manualFactor: vdotCorrectionFactor, correctionFactor: vdotCorrectionFactor })}
                            disabled={vdotCorrectionMutation.isPending}
                            className="px-3 py-1.5 rounded-md bg-[var(--primary-button-bg)] text-[var(--primary-button-fg)] text-xs font-medium disabled:opacity-50"
                        >
                            {vdotCorrectionMutation.isPending ? 'Saving...' : 'Save Factor'}
                        </button>
                    </div>
                </div>
            </div>

            <div className="space-y-3 pt-2 border-t border-line">
                <h4 className="text-xs text-accent-orange-text font-semibold">Display</h4>
                <div className="flex items-center justify-between p-3 rounded-md bg-surface border border-line">
                    <div>
                        <p className="text-sm text-foreground">Use Imperial Units</p>
                        <p className="text-[10px] text-foreground-muted">Miles, pounds and inches</p>
                    </div>
                    <button
                        type="button"
                        onClick={() => {
                            profileDirty.current = true;
                            weight.switchUnits(!useImperial);
                            height.switchUnits(!useImperial);
                            setUseImperial(!useImperial);
                        }}
                        disabled={!settingsData || saveMutation.isPending}
                        role="switch" aria-checked={useImperial} aria-label="Use imperial units"
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${useImperial ? 'bg-accent-orange' : 'bg-line-strong'}`}
                    >
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${useImperial ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                </div>
            </div>

            <div className="space-y-3 pt-2 border-t border-line">
                <h4 className="text-xs text-positive font-semibold">Health Tracking</h4>
                <div className="flex items-center justify-between p-3 rounded-md bg-surface border border-line">
                    <div>
                        <p className="text-sm text-foreground">Enable Health Features</p>
                        <p className="text-[10px] text-foreground-muted">Track weight, steps, supplements</p>
                    </div>
                    <button
                        type="button"
                        role="switch" aria-label="Enable health features" aria-checked={healthTrackingEnabled}
                        onClick={() => healthToggleMutation.mutate(!healthTrackingEnabled)}
                        disabled={healthToggleMutation.isPending}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${healthTrackingEnabled ? 'bg-positive' : 'bg-line-strong'} ${healthToggleMutation.isPending ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${healthTrackingEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                </div>
            </div>

            {message && (
                <div role="status" className={`p-3 rounded-lg text-sm ${message.includes('Error') ? 'bg-negative/10 text-negative' : 'bg-positive/10 text-positive'}`}>
                    {message}
                </div>
            )}

            <button
                onClick={() => saveMutation.mutate()}
                disabled={!settingsData || saveMutation.isPending || !!weight.error || !!height.error}
                className="btn-primary w-full flex items-center justify-center gap-2 py-3"
            >
                {saveMutation.isPending ? <Save className="animate-spin w-4 h-4" /> : <Save className="w-4 h-4" />}
                Save Profile
            </button>
        </div>
    );
}
