'use client';

import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Sun, Check } from 'lucide-react';
import { getCurrentUtcDayKey } from '@/lib/health/dates';
import { hasReadinessScore } from '@/lib/readiness/score';
import { toast } from 'sonner';

const RATING_LABELS = ['1', '2', '3', '4', '5'];

function RatingRow({
    label,
    hint,
    value,
    onChange,
}: {
    label: string;
    hint: string;
    value: number;
    onChange: (_n: number) => void;
}) {
    return (
        <div className="flex items-center justify-between gap-2" role="group" aria-label={label}>
            <div>
                <div className="text-xs font-medium text-foreground">{label}</div>
                <div className="text-[10px] text-foreground-muted">{hint}</div>
            </div>
            <div className="flex gap-1">
                {RATING_LABELS.map((lbl, idx) => {
                    const n = idx + 1;
                    return (
                        <button
                            key={n}
                            type="button"
                            aria-pressed={value === n}
                            aria-label={`${label}: ${n} out of 5`}
                            onClick={() => onChange(n)}
                            className={`h-7 w-7 rounded text-xs font-mono border transition-colors ${
                                value === n
                                    ? 'border-accent-blue bg-accent-blue text-white font-semibold'
                                    : 'border-line bg-background text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            {lbl}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export function MorningCheckInCard({ onSaved }: { onSaved?: () => void }) {
    const queryClient = useQueryClient();
    const sleepId = useId();
    const rhrId = useId();
    const hrvId = useId();

    const today = getCurrentUtcDayKey();
    const [saving, setSaving] = useState(false);
    const [draft, setDraft] = useState<Record<string, string | number>>({});
    const { data: daily } = useQuery({
        queryKey: ['readiness-daily', today],
        queryFn: async () => {
            const response = await fetch(`/api/health/readiness/daily?date=${today}`);
            if (!response.ok) throw new Error('Failed to fetch readiness');
            return response.json();
        },
        staleTime: 60_000,
    });
    const todayScore = hasReadinessScore(daily) ? { score: daily.compositeScore, state: daily.state } : null;
    const subj = daily?.subjectiveJson;
    const rating = (field: string, canonical?: number) => Number(draft[field] ??
        (typeof canonical === 'number' ? Math.round(1 + (canonical - 1) * 4 / 9) : subj?.[field] ?? 0));
    const edit = (field: string) => (value: string | number) => setDraft(prev => ({ ...prev, [field]: value }));
    const minutes = daily?.sleepJson?.totalDurationMinutes !== undefined
        ? daily.sleepJson.totalDurationMinutes : daily?.sleepJson?.durationMinutes;
    const hrv = daily?.hrvJson?.todayHrv !== undefined ? daily.hrvJson.todayHrv : daily?.hrvJson?.rmssdMs;
    const rhr = daily?.rhrJson?.todayRhr !== undefined
        ? daily.rhrJson.todayRhr : daily?.rhrJson?.restingHrBpm ?? daily?.restingHr;
    // The server merges fields under a lock. Never echo defaults, a rounded
    // wearable reading or another device's stale inputs alongside an edit.
    const changes = Object.fromEntries(Object.entries(draft)
        .filter(([, value]) => value !== '')
        .map(([field, value]) => [field, Number(value)]));

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        setSaving(true);
        try {
            const res = await fetch('/api/health/readiness/daily', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ date: today, ...changes }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || 'Failed to save check-in');
            }
            queryClient.setQueryData(['readiness-daily', today], data);
            setDraft({});
            toast.success(hasReadinessScore(data) ? `Morning readiness logged: ${data.compositeScore}/100` : 'Biometrics logged');
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['readiness-daily'] }),
                queryClient.invalidateQueries({ queryKey: ['readiness-history'] }),
                queryClient.invalidateQueries({ queryKey: ['readiness-adaptation'] }),
                queryClient.invalidateQueries({ queryKey: ['health-bootstrap'] }),
            ]);
            onSaved?.();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to save check-in');
        } finally {
            setSaving(false);
        }
    }

    return (
        <form onSubmit={handleSubmit} className="rounded-xl border border-line bg-background-secondary p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <Sun className="w-4 h-4 text-amber-500 dark:text-amber-400" />
                    <div>
                        <h3 className="text-sm font-semibold text-foreground">Morning Readiness Check-In</h3>
                        <p className="text-[11px] text-foreground-muted">15-second daily subjective &amp; biometric log</p>
                    </div>
                </div>
                {todayScore && (
                    <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-mono font-semibold ${
                            todayScore.score >= 70
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                : todayScore.score >= 45
                                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                                    : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                        }`}
                    >
                        {todayScore.score}/100 · {todayScore.state}
                        {daily.confidence === 'partial' && ' · Limited data'}
                    </span>
                )}
            </div>

            <fieldset disabled={saving}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <RatingRow label="Sleep Quality" hint="1 poor – 5 restorative" value={rating('sleepQuality')} onChange={edit('sleepQuality')} />
                <RatingRow label="Energy" hint="1 drained – 5 sharp" value={rating('energy')} onChange={edit('energy')} />
                <RatingRow label="Muscle Soreness" hint="1 fresh – 5 very sore" value={rating('soreness', subj?.muscleSoreness)} onChange={edit('soreness')} />
                <RatingRow label="Life Stress" hint="1 calm – 5 high stress" value={rating('stress', subj?.stressLevel)} onChange={edit('stress')} />
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs pt-1">
                <div>
                    <label htmlFor={sleepId} className="block text-[10px] text-foreground-muted mb-1">Sleep (hrs)</label>
                    <input
                        id={sleepId}
                        type="number"
                        step="0.1"
                        min="0"
                        max="24"
                        value={draft.sleepHours ?? (typeof minutes === 'number' ? (minutes / 60).toFixed(1) : '')}
                        onChange={(e) => edit('sleepHours')(e.target.value)}
                        className="w-full rounded border border-line bg-background px-2 py-1 text-foreground font-mono"
                    />
                </div>
                <div>
                    <label htmlFor={rhrId} className="block text-[10px] text-foreground-muted mb-1">Resting HR (opt)</label>
                    <input
                        id={rhrId}
                        type="number"
                        min="30"
                        max="140"
                        placeholder="bpm"
                        value={draft.restingHr ?? rhr ?? ''}
                        onChange={(e) => edit('restingHr')(e.target.value)}
                        className="w-full rounded border border-line bg-background px-2 py-1 text-foreground font-mono"
                    />
                </div>
                <div>
                    <label htmlFor={hrvId} className="block text-[10px] text-foreground-muted mb-1">HRV rMSSD (opt)</label>
                    <input
                        id={hrvId}
                        type="number"
                        step="any"
                        min="5"
                        max="300"
                        placeholder="ms"
                        value={draft.hrvMs ?? hrv ?? ''}
                        onChange={(e) => edit('hrvMs')(e.target.value)}
                        className="w-full rounded border border-line bg-background px-2 py-1 text-foreground font-mono"
                    />
                </div>
            </div>

            </fieldset>

            <div className="flex justify-end pt-1">
                <button
                    type="submit"
                    disabled={saving || !Object.keys(changes).length}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent-blue px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                >
                    <Check className="w-3.5 h-3.5" />
                    {saving ? 'Saving...' : todayScore ? 'Update Check-In' : 'Log Morning Readiness'}
                </button>
            </div>
        </form>
    );
}
