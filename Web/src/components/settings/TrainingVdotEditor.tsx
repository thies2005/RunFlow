'use client';

import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { athleteRead } from '@/lib/activities/account';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { calculateTrainingPaces, calculateVdot, type RaceDistance } from '@/lib/metrics/vdot';
import { formatPace } from '@/lib/units';
import { parseTimeToSeconds } from '@/lib/utils/format';

interface TrainingVdot {
    vdot: number;
    manualVdot: number | null;
    autoEstimateVdot: boolean;
    vdotCorrectionFactor: number;
    rawBestEffortVdot: number;
    currentVdot: number | null;
    hasActiveGoal: boolean;
}

interface Draft {
    auto: boolean;
    factor: string;
    manual: string;
    fromRace: boolean;
    distance: RaceDistance;
    time: string;
    recalculate: boolean;
}

const endpoint = '/api/settings/training-vdot';

export function TrainingVdotEditor({ useImperial }: { useImperial: boolean }) {
    const { data: session, status } = useSession();
    const userKey = session?.user?.id;
    const { data, isError, refetch } = useQuery<TrainingVdot>({
        queryKey: ['training-vdot', userKey],
        enabled: !!userKey,
        queryFn: async ({ signal }) => {
            const response = await fetch(endpoint, athleteRead(userKey, signal));
            if (!response.ok) throw new Error('Unable to load training zones.');
            return response.json();
        },
        refetchOnWindowFocus: false,
        staleTime: 0,
    });

    if (status === 'unauthenticated') return <p role="alert">Sign in to edit training zones.</p>;
    if (isError) return (
        <p role="alert" className="text-sm text-negative">
            Unable to load training zones.{' '}
            <button type="button" className="underline" onClick={() => refetch()}>Retry training zones</button>
        </p>
    );
    if (!data || !userKey) return <p role="status" className="text-sm text-foreground-muted">Loading training zones…</p>;
    return <TrainingVdotForm key={userKey} userKey={userKey} settings={data} useImperial={useImperial} />;
}

function TrainingVdotForm({ settings, userKey, useImperial }: {
    settings: TrainingVdot;
    userKey: string;
    useImperial: boolean;
}) {
    const queryClient = useQueryClient();
    const id = useId();
    // Follow refreshed settings until the first edit, then preserve the draft through retries.
    const [draft, setDraft] = useState<Draft | null>(null);
    const values: Draft = draft ?? {
        auto: settings.autoEstimateVdot,
        factor: String(settings.vdotCorrectionFactor),
        manual: String(settings.manualVdot ?? settings.vdot),
        fromRace: false,
        distance: '5K',
        time: '',
        recalculate: false,
    };
    const { auto, factor, manual, fromRace, distance, time, recalculate } = values;
    const trimmedTime = time.trim();
    const timeSeconds = /^(?:\d{1,2}:[0-5]\d|\d{1,3}):[0-5]\d$/.test(trimmedTime) ? parseTimeToSeconds(trimmedTime) : 0;
    const manualVdot = fromRace ? calculateVdot({ distance, timeSeconds }) : Number(manual);
    const validManual = manualVdot >= 20 && manualVdot <= 85;
    const correction = Number(factor);
    const validFactor = correction >= 0.5 && correction <= 1.5;
    const valid = auto ? validFactor : validManual;
    const estimate = settings.rawBestEffortVdot > 0
        ? Math.round(settings.rawBestEffortVdot * correction * 10) / 10
        : settings.currentVdot || 45;
    const preview = auto ? estimate : manualVdot;
    const paces = valid ? calculateTrainingPaces(preview) : null;
    const pace = (seconds: number) => formatPace(seconds, useImperial);

    const save = useMutation({
        mutationFn: async (): Promise<TrainingVdot & { updatedCount: number; recalculated: boolean }> => {
            const shouldRecalculate = settings.hasActiveGoal && recalculate;
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-RunFlow-Athlete': userKey },
                body: JSON.stringify({
                    autoEstimateVdot: auto,
                    ...(auto ? { vdotCorrectionFactor: correction } : { manualVdot }),
                    recalculatePaces: shouldRecalculate,
                }),
            });
            if (!response.ok) {
                const body = await response.json().catch(() => null);
                if (body?.error === 'REVISION_REQUIRED') {
                    throw new Error('This plan requires a revision check. Uncheck recalculation to save only your training zones.');
                }
                throw new Error(body?.error || 'Unable to save training zones. Please try again.');
            }
            const json = await response.json();
            return { ...json, recalculated: shouldRecalculate };
        },
        onSuccess: async (result) => {
            const queryKey = ['training-vdot', userKey];
            await queryClient.cancelQueries({ queryKey });
            queryClient.setQueryData(queryKey, result);
            setDraft(null);
            const affected = ['user-settings', 'analytics-stats', 'analytics-history', 'dashboard-data', 'coach-dashboard-context'];
            if (recalculate) affected.push('goals', 'plan', 'plans', 'plan-advanced', 'calendar', 'workouts');
            for (const key of affected) {
                void queryClient.invalidateQueries({ queryKey: [key] });
            }
        },
    });

    function edit(changes: Partial<Draft>) {
        save.reset();
        setDraft({ ...values, ...changes });
    }

    return (
        <fieldset aria-label="Running VDOT training zones" disabled={save.isPending} className="min-w-0 space-y-3 rounded-md bg-surface border border-line p-3 text-sm text-foreground">
            <div className="flex items-center flex-wrap gap-4">
                <label className="flex items-center gap-2">
                    <input type="radio" name={id} className="accent-accent-orange" checked={auto} onChange={() => edit({ auto: true })} />
                    Auto
                </label>
                <label className="flex items-center gap-2">
                    <input type="radio" name={id} className="accent-accent-orange" checked={!auto} onChange={() => edit({ auto: false })} />
                    Manual
                </label>
            </div>

            {auto ? (
                <>
                    <p className="text-xs text-foreground-muted">
                        {settings.rawBestEffortVdot > 0
                            ? `Best effort over the last 90 days · VDOT ${settings.rawBestEffortVdot.toFixed(1)} before correction.`
                            : `No qualifying runs in the last 90 days. Using ${settings.currentVdot ? 'your goal VDOT' : 'the default VDOT of 45'} without correction.`}
                    </p>
                    <Input label="VDOT correction factor" type="number" min={0.5} max={1.5} step="any"
                        value={factor} onChange={event => edit({ factor: event.target.value })}
                        error={validFactor ? undefined : 'Enter a factor from 0.5 to 1.5.'}
                        helperText="Applies only to best efforts. Use 1 for no adjustment." />
                </>
            ) : (
                <>
                    <label className="flex items-center gap-2">
                        <input type="checkbox" className="accent-accent-orange" checked={fromRace}
                            onChange={event => edit({ fromRace: event.target.checked })} />
                        Calculate VDOT from a race result
                    </label>
                    {fromRace ? (
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Select id={`${id}-distance`} label="Race distance" value={distance}
                                onChange={event => edit({ distance: event.target.value as RaceDistance })}>
                                <option value="5K">5K</option>
                                <option value="10K">10K</option>
                                <option value="HALF">Half marathon</option>
                                <option value="MARATHON">Marathon</option>
                            </Select>
                            <Input label="Finish time" placeholder="22:30" value={time}
                                onChange={event => edit({ time: event.target.value })}
                                helperText="Use MM:SS or H:MM:SS."
                                error={!time ? undefined : !timeSeconds ? 'Enter a positive time in MM:SS or H:MM:SS.'
                                    : !validManual ? 'This result is outside the VDOT range of 20–85.' : undefined} />
                        </div>
                    ) : (
                        <Input label="Manual VDOT" type="number" min={20} max={85} step="any" value={manual}
                            onChange={event => edit({ manual: event.target.value })}
                            error={validManual ? undefined : 'Enter a VDOT from 20 to 85.'} />
                    )}
                </>
            )}

            {paces && (
                <div className="rounded-md bg-background-tertiary p-3 space-y-2" aria-live="polite">
                    <p className="font-semibold">Pace preview · VDOT {preview.toFixed(1)}</p>
                    <dl className="space-y-1 text-xs">
                        {[
                            ['E · Easy', `${pace(paces.easy.min)} – ${pace(paces.easy.max)}`],
                            ['M · Marathon', pace(paces.marathon)],
                            ['T · Threshold', pace(paces.threshold)],
                            ['I · Interval', pace(paces.interval)],
                            ['R · Repetition', pace(paces.repetition)],
                        ].map(([label, value]) => (
                            <div key={label} className="flex justify-between gap-2 flex-wrap">
                                <dt className="text-foreground-muted">{label}</dt>
                                <dd className="font-mono tabular-nums">{value}</dd>
                            </div>
                        ))}
                    </dl>
                </div>
            )}

            {settings.hasActiveGoal && (
                <label className="flex gap-2 items-center">
                    <input type="checkbox" className="accent-accent-orange" checked={recalculate}
                        onChange={event => edit({ recalculate: event.target.checked })} />
                    Recalculate paces for future workouts in my active plan
                </label>
            )}
            <button type="button" disabled={!valid || save.isPending} onClick={() => save.mutate()}
                className="btn-primary w-full py-2 disabled:opacity-50">
                {save.isPending ? 'Saving…' : 'Save Training Zones'}
            </button>
            {save.isError && <p role="alert" className="text-negative">{save.error.message}</p>}
            {save.isSuccess && (
                <p role="status" className="text-positive">
                    Training zones saved.
                    {save.data.recalculated ? ` ${save.data.updatedCount} future ${save.data.updatedCount === 1 ? 'workout' : 'workouts'} updated.` : ''}
                </p>
            )}
        </fieldset>
    );
}
