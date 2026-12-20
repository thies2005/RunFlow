'use client';

import { useEffect, useId, useRef, useState } from 'react';

type Reduction = { type: 'REDUCE'; workoutId: string; targetDurationSeconds: number };
type WorkoutState = { scheduledDate: string; targetDuration: number | null };
type Preview = {
    operations: Reduction[];
    basePlanRevision: number;
    proposalHash: string;
    changes: { workoutId: string; before: WorkoutState; after: WorkoutState }[];
    weeklyDeltas: {
        weekStart: string;
        durationSecondsDelta: number;
        distanceMetersDelta: number;
        distanceIncomplete: boolean;
    }[];
    safetyAdvisories: { message: string }[];
};

type Action = 'preview' | 'apply' | 'undo';

async function postPlanChange<T>(
    endpoint: string,
    action: Action,
    body: object,
    options: { signal?: AbortSignal; idempotencyKey?: string } = {},
): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
    const response = await fetch(`${endpoint}/${action}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: options.signal,
    });

    if (response.status === 409) {
        throw new Error(action === 'undo'
            ? 'Conflict: the workout changed after this update. It can no longer be undone here.'
            : 'Conflict: the plan changed. Cancel and open a new preview to review the latest plan.');
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
        if (result?.error === 'UNSUPPORTED_REDUCTION') {
            throw new Error('This workout’s step structure does not support a 25% reduction.');
        }
        throw new Error(`Could not ${action} the plan change. Please try again.`);
    }
    return result;
}

function duration(seconds: number | null) {
    if (seconds === null) return 'Unavailable';
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function signed(value: number, label: string) {
    if (value === 0) return label;
    return `${value > 0 ? '+' : '−'}${label}`;
}

const button = 'rounded-md border border-line px-3 py-1.5 font-medium focus-visible:outline-2 focus-visible:outline-accent-orange disabled:opacity-50';

export function PlanChangeReviewBar({
    goalId,
    operation: { workoutId, targetDurationSeconds },
    onCancel,
    onChanged,
}: {
    goalId: string;
    operation: Reduction;
    onCancel: () => void;
    onChanged?: () => void;
}) {
    const titleId = useId();
    const reviewTitle = useRef<HTMLHeadingElement>(null);
    const [proposal, setProposal] = useState<{ preview: Preview; key: string } | null>(null);
    const [receiptId, setReceiptId] = useState<string | null>(null);
    const [undone, setUndone] = useState(false);
    const [busy, setBusy] = useState<Action | null>('preview');
    const [error, setError] = useState('');
    const writeInProgress = useRef(false);
    const endpoint = `/api/plan-advanced/${encodeURIComponent(goalId)}/plan-change`;

    useEffect(() => {
        reviewTitle.current?.focus();
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        postPlanChange<Preview>(endpoint, 'preview', {
            operations: [{ type: 'REDUCE', workoutId, targetDurationSeconds }],
        }, { signal: controller.signal }).then(preview => {
            if (controller.signal.aborted) return;
            setProposal({ preview, key: `race-timing:${preview.proposalHash}` });
        }).catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                setError(failure instanceof Error ? failure.message : 'Could not preview the plan change.');
            }
        }).finally(() => {
            if (!controller.signal.aborted) setBusy(null);
        });
        return () => controller.abort();
    }, [endpoint, workoutId, targetDurationSeconds]);

    async function write(action: 'apply' | 'undo') {
        if (writeInProgress.current || !proposal) return;
        writeInProgress.current = true;
        setBusy(action);
        setError('');
        try {
            if (action === 'apply') {
                const { preview, key } = proposal;
                const result = await postPlanChange<{ receiptId: string; undone?: boolean }>(endpoint, action, {
                    operations: preview.operations,
                    expectedPlanRevision: preview.basePlanRevision,
                    proposalHash: preview.proposalHash,
                }, { idempotencyKey: key });
                setReceiptId(result.receiptId);
                setUndone(result.undone === true);
            } else {
                await postPlanChange(endpoint, action, { receiptId });
                setUndone(true);
            }
            onChanged?.();
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : `Could not ${action} the plan change.`);
        } finally {
            writeInProgress.current = false;
            setBusy(null);
        }
    }

    const preview = proposal?.preview;
    return (
        <section aria-labelledby={titleId} className="space-y-2 rounded-md border border-line bg-background-tertiary p-3 text-sm">
            <h3 id={titleId} ref={reviewTitle} tabIndex={-1} className="font-semibold">Race Timing review</h3>
            <div role="status" aria-live="polite">
                {busy === 'preview' && <p>Loading plan preview…</p>}
                {busy === 'apply' && <p>Applying changes…</p>}
                {busy === 'undo' && <p>Undoing changes…</p>}
                {undone ? <p className="text-positive">Plan changes undone.</p> :
                    receiptId && <p className="text-positive">Plan changes applied.</p>}
                {error && <p className="text-negative">{error}</p>}
                {preview && preview.changes.length === 0 && <p>No changes to apply.</p>}
            </div>
            {preview && !receiptId && preview.changes.map(({ workoutId: id, before, after }) => (
                <dl key={id} className="space-y-1">
                    <div className="flex flex-wrap justify-between gap-x-2">
                        <dt>Date</dt>
                        <dd className="font-mono tabular-nums">{before.scheduledDate} → {after.scheduledDate}</dd>
                    </div>
                    <div className="flex flex-wrap justify-between gap-x-2">
                        <dt>Duration (min:sec)</dt>
                        <dd className="font-mono tabular-nums">{duration(before.targetDuration)} → {duration(after.targetDuration)}</dd>
                    </div>
                </dl>
            ))}
            {preview && !receiptId && preview.weeklyDeltas.map(week => (
                <div key={week.weekStart}>
                    <p>Week of <span className="font-mono tabular-nums">{week.weekStart}</span></p>
                    <p className="font-mono tabular-nums">
                        {signed(week.durationSecondsDelta, duration(Math.abs(week.durationSecondsDelta)))} min:sec
                        {' · '}
                        {signed(week.distanceMetersDelta, `${Math.abs(week.distanceMetersDelta)} m`)}
                        {week.distanceIncomplete && ' (partial distance data)'}
                    </p>
                </div>
            ))}
            {!!preview?.safetyAdvisories.length && !receiptId && (
                <div>
                    <p className="font-semibold">Safety advisories</p>
                    <ul className="list-disc space-y-1 pl-5">
                        {preview.safetyAdvisories.map((advisory, index) => <li key={index}>{advisory.message}</li>)}
                    </ul>
                </div>
            )}
            <div className="flex flex-wrap gap-2">
                {!!preview?.changes.length && !receiptId && (
                    <button type="button" className={`${button} border-accent-orange/40 text-accent-orange`}
                        disabled={!!busy} onClick={() => void write('apply')}>
                        Apply changes
                    </button>
                )}
                {receiptId && !undone && (
                    <button type="button" className={button} disabled={!!busy} onClick={() => void write('undo')}>
                        Undo
                    </button>
                )}
                <button type="button" className={button} disabled={busy === 'apply' || busy === 'undo'} onClick={onCancel}>
                    {receiptId ? 'Dismiss' : 'Cancel'}
                </button>
            </div>
        </section>
    );
}
