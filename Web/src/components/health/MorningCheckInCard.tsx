'use client';

import { useEffect, useState } from 'react';
import { Sun, Check } from 'lucide-react';
import { toast } from 'sonner';

const RATING_LABELS = ['1', '2', '3', '4', '5'];

export function MorningCheckInCard({ onSaved }: { onSaved?: () => void }) {
    const today = new Date().toISOString().slice(0, 10);
    const [sleepQuality, setSleepQuality] = useState<number>(4);
    const [energy, setEnergy] = useState<number>(4);
    const [soreness, setSoreness] = useState<number>(2);
    const [stress, setStress] = useState<number>(2);
    const [sleepHours, setSleepHours] = useState<string>('7.5');
    const [restingHr, setRestingHr] = useState<string>('');
    const [hrvMs, setHrvMs] = useState<string>('');
    const [saving, setSaving] = useState(false);
    const [todayScore, setTodayScore] = useState<{ score: number; state: string } | null>(null);

    useEffect(() => {
        fetch(`/api/health/readiness/daily?date=${today}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (data && typeof data.score === 'number') {
                    setTodayScore({ score: data.score, state: data.state });
                }
            })
            .catch(() => {});
    }, [today]);

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        setSaving(true);
        try {
            const res = await fetch('/api/health/readiness/daily', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    date: today,
                    sleepQuality,
                    energy,
                    soreness,
                    stress,
                    sleepHours: sleepHours ? parseFloat(sleepHours) : null,
                    restingHr: restingHr ? parseInt(restingHr, 10) : null,
                    hrvMs: hrvMs ? parseFloat(hrvMs) : null,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || 'Failed to save check-in');
            }
            setTodayScore({ score: data.score, state: data.state });
            toast.success(`Morning readiness logged: ${data.score}/100`);
            onSaved?.();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to save check-in');
        } finally {
            setSaving(false);
        }
    }

    const RatingRow = ({
        label,
        hint,
        value,
        onChange,
    }: {
        label: string;
        hint: string;
        value: number;
        onChange: (n: number) => void;
    }) => (
        <div className="flex items-center justify-between gap-2">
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

    return (
        <form onSubmit={handleSubmit} className="rounded-xl border border-line bg-background-secondary p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <Sun className="w-4 h-4 text-amber-400" />
                    <div>
                        <h3 className="text-sm font-semibold text-foreground">Morning Readiness Check-In</h3>
                        <p className="text-[11px] text-foreground-muted">15-second daily subjective &amp; biometric log</p>
                    </div>
                </div>
                {todayScore && (
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-mono font-semibold text-emerald-400">
                        {todayScore.score}/100 · {todayScore.state}
                    </span>
                )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <RatingRow label="Sleep Quality" hint="1 poor – 5 restorative" value={sleepQuality} onChange={setSleepQuality} />
                <RatingRow label="Energy" hint="1 drained – 5 sharp" value={energy} onChange={setEnergy} />
                <RatingRow label="Muscle Soreness" hint="1 fresh – 5 very sore" value={soreness} onChange={setSoreness} />
                <RatingRow label="Life Stress" hint="1 calm – 5 high stress" value={stress} onChange={setStress} />
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs pt-1">
                <div>
                    <label className="block text-[10px] text-foreground-muted mb-1">Sleep (hrs)</label>
                    <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="16"
                        value={sleepHours}
                        onChange={(e) => setSleepHours(e.target.value)}
                        className="w-full rounded border border-line bg-background px-2 py-1 text-foreground font-mono"
                    />
                </div>
                <div>
                    <label className="block text-[10px] text-foreground-muted mb-1">Resting HR (opt)</label>
                    <input
                        type="number"
                        min="30"
                        max="120"
                        placeholder="bpm"
                        value={restingHr}
                        onChange={(e) => setRestingHr(e.target.value)}
                        className="w-full rounded border border-line bg-background px-2 py-1 text-foreground font-mono"
                    />
                </div>
                <div>
                    <label className="block text-[10px] text-foreground-muted mb-1">HRV rMSSD (opt)</label>
                    <input
                        type="number"
                        min="10"
                        max="250"
                        placeholder="ms"
                        value={hrvMs}
                        onChange={(e) => setHrvMs(e.target.value)}
                        className="w-full rounded border border-line bg-background px-2 py-1 text-foreground font-mono"
                    />
                </div>
            </div>

            <div className="flex justify-end pt-1">
                <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent-blue px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                >
                    <Check className="w-3.5 h-3.5" />
                    {saving ? 'Saving...' : todayScore ? 'Update Check-In' : 'Log Morning Readiness'}
                </button>
            </div>
        </form>
    );
}
