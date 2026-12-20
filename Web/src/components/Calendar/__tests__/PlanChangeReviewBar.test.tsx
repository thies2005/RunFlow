/** @jest-environment jsdom */

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PlanChangeReviewBar } from '../PlanChangeReviewBar';

const endpoint = '/api/plan-advanced/goal-1/plan-change';
const operation = { type: 'REDUCE', workoutId: 'run-1', targetDurationSeconds: 1801 } as const;
const preview = {
    operations: [operation],
    basePlanRevision: 7,
    proposalHash: 'proposal-hash',
    changes: [{
        workoutId: 'run-1',
        before: { scheduledDate: '2026-12-07', targetDuration: 2401 },
        after: { scheduledDate: '2026-12-07', targetDuration: 1801 },
    }],
    weeklyDeltas: [{
        weekStart: '2026-12-07',
        durationSecondsDelta: -600,
        distanceMetersDelta: -1200,
        distanceIncomplete: true,
    }],
    safetyAdvisories: [{ message: 'Consider a recovery day between hard sessions.' }],
};

const fetchMock = jest.fn();
const onChanged = jest.fn();
const originalFetch = global.fetch;

function jsonResponse(data: unknown, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function renderReview() {
    render(<PlanChangeReviewBar goalId="goal-1" operation={operation} onCancel={jest.fn()} onChanged={onChanged} />);
}

beforeEach(() => {
    fetchMock.mockReset().mockResolvedValueOnce(jsonResponse(preview));
    onChanged.mockReset();
    global.fetch = fetchMock;
});

afterEach(() => {
    global.fetch = originalFetch;
});

it('previews the exact changes and advisories without writing', async () => {
    renderReview();
    expect(await screen.findByText('40:01 → 30:01')).toHaveClass('font-mono', 'tabular-nums');
    expect(screen.getByText('2026-12-07 → 2026-12-07')).toBeInTheDocument();
    expect(screen.getByText('−10:00 min:sec · −1200 m (partial distance data)')).toBeInTheDocument();
    expect(screen.getByText('Safety advisories')).toBeInTheDocument();
    expect(screen.getByText(preview.safetyAdvisories[0].message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${endpoint}/preview`, expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ operations: [operation] }),
    }));
    expect(onChanged).not.toHaveBeenCalled();
});

it('reuses the proposal idempotency key on retry and sends the reviewed revision', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Network failed')).mockResolvedValueOnce(jsonResponse({ receiptId: 'receipt-1' }));
    const user = userEvent.setup();
    renderReview();
    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByText('Network failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByText('Plan changes applied.')).toBeInTheDocument();

    const applyRequests = fetchMock.mock.calls.slice(1);
    const key = applyRequests[0][1].headers['Idempotency-Key'];
    expect(key).toEqual(expect.any(String));
    for (const [url, request] of applyRequests) {
        expect(url).toBe(`${endpoint}/apply`);
        expect(request.method).toBe('POST');
        expect(request.headers['Idempotency-Key']).toBe(key);
        expect(JSON.parse(request.body)).toEqual({
            operations: [operation],
            expectedPlanRevision: 7,
            proposalHash: 'proposal-hash',
        });
    }
    expect(onChanged).toHaveBeenCalledTimes(1);
});

it('announces an apply conflict and keeps the review available to cancel', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'REVISION_CONFLICT' }, 409));
    renderReview();
    await userEvent.click(await screen.findByRole('button', { name: 'Apply changes' }));

    const status = screen.getByRole('status');
    expect(await within(status).findByText(/conflict: the plan changed/i)).toBeInTheDocument();
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
});

it('undoes an applied change with its receipt and refreshes again', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ receiptId: 'receipt-1' }))
        .mockResolvedValueOnce(jsonResponse({ undoneCount: 1 }));
    const user = userEvent.setup();
    renderReview();
    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));

    expect(await within(screen.getByRole('status')).findByText('Plan changes undone.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith(`${endpoint}/undo`, expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ receiptId: 'receipt-1' }),
    }));
    expect(onChanged).toHaveBeenCalledTimes(2);
});

it('shows the recorded undo when another tab replays the original approval', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ receiptId: 'receipt-1', undone: true }));
    renderReview();
    await userEvent.click(await screen.findByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByText('Plan changes undone.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
});
