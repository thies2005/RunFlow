import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { calculateTrainingPaces, calculateVdot } from '@/lib/metrics/vdot';
import { formatPace } from '@/lib/units';
import { TrainingVdotEditor } from '../TrainingVdotEditor';

jest.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'runner' } } }) }));

const originalFetch = global.fetch;
const initial = {
    vdot: 55, manualVdot: 43.5, autoEstimateVdot: true, vdotCorrectionFactor: 1.1,
    rawBestEffortVdot: 50, autoEstimatedVdot: 55, currentVdot: 41, hasActiveGoal: true,
    vdotSource: 'AUTO_BEST_EFFORT',
};
const response = (data: object, ok = true) => ({ ok, json: async () => data }) as Response;
const request = jest.fn();
let client: QueryClient;

beforeEach(() => {
    global.fetch = request;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
    global.fetch = originalFetch;
    request.mockReset();
    client.clear();
});

function mount(imperial = false) {
    render(<QueryClientProvider client={client}><TrainingVdotEditor useImperial={imperial} /></QueryClientProvider>);
}

const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Save Training Zones' });
const preview = (value: string) => screen.getByText(`Pace preview · VDOT ${value}`);
const recalculate = () => screen.getByRole('checkbox', { name: /Recalculate paces/ });

it('corrects the raw effort once and updates future paces only on request', async () => {
    request.mockResolvedValueOnce(response(initial))
        .mockResolvedValueOnce(response({ ...initial, vdotCorrectionFactor: 1.125, vdot: 56.3, updatedCount: 3 }));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    mount();
    expect(await screen.findByLabelText('Auto')).toBeChecked();
    expect(preview('55.0')).toBeInTheDocument();
    expect(recalculate()).not.toBeChecked();
    for (const invalid of ['', '0.49', '1.51']) {
        change('VDOT correction factor', invalid);
        expect(save()).toBeDisabled();
    }
    change('VDOT correction factor', '1.125');
    expect(preview('56.3')).toBeInTheDocument();
    fireEvent.click(recalculate());
    fireEvent.click(save());
    await screen.findByText('Training zones saved. 3 future workouts updated.');
    expect(request).toHaveBeenLastCalledWith('/api/settings/training-vdot', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ autoEstimateVdot: true, vdotCorrectionFactor: 1.125, recalculatePaces: true }),
    }));
    expect(recalculate()).not.toBeChecked();
    expect(client.getQueryData(['training-vdot', 'runner'])).toMatchObject({ vdot: 56.3 });
    for (const key of ['user-settings', 'analytics-stats', 'dashboard-data', 'plan-advanced']) {
        expect(invalidate).toHaveBeenCalledWith({ queryKey: [key] });
    }
});

it.each([41, null])('does not correct a goal or default fallback with current VDOT %s', async currentVdot => {
    request.mockResolvedValueOnce(response({
        ...initial, currentVdot, rawBestEffortVdot: 0, autoEstimatedVdot: null, hasActiveGoal: !!currentVdot,
    }));
    mount();
    await screen.findByLabelText('Auto');
    change('VDOT correction factor', '1.5');
    expect(preview(currentVdot ? '41.0' : '45.0')).toBeInTheDocument();
    if (!currentVdot) expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
});

it('previews all manual paces in miles, validates bounds and keeps a failed save for retry', async () => {
    request.mockResolvedValueOnce(response(initial))
        .mockResolvedValueOnce(response({ error: 'Please retry.' }, false))
        .mockResolvedValueOnce(response({ ...initial, manualVdot: 52.3, vdot: 52.3, autoEstimateVdot: false, updatedCount: 0 }));
    mount(true);
    fireEvent.click(await screen.findByLabelText('Manual'));
    expect(screen.getByLabelText('Manual VDOT')).toHaveValue(43.5);
    expect(screen.queryByLabelText('VDOT correction factor')).not.toBeInTheDocument();
    for (const value of ['', '19.9', '85.1']) {
        change('Manual VDOT', value);
        expect(save()).toBeDisabled();
        expect(screen.queryByText(/Pace preview/)).not.toBeInTheDocument();
    }
    for (const value of ['20', '85', '52.3']) {
        change('Manual VDOT', value);
        expect(save()).toBeEnabled();
    }
    expect(preview('52.3')).toBeInTheDocument();
    const paces = calculateTrainingPaces(52.3);
    expect(screen.getByText(`${formatPace(paces.easy.min, true)} – ${formatPace(paces.easy.max, true)}`)).toBeInTheDocument();
    for (const pace of [paces.marathon, paces.threshold, paces.interval, paces.repetition]) {
        expect(screen.getByText(formatPace(pace, true))).toBeInTheDocument();
    }
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('Please retry.');
    expect(screen.getByLabelText('Manual VDOT')).toHaveValue(52.3);
    fireEvent.click(save());
    await screen.findByText(/Training zones saved/);
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({
        autoEstimateVdot: false, manualVdot: 52.3, recalculatePaces: false,
    });
});

it('retries a failed load and saves a validated race result as an uncorrected manual VDOT', async () => {
    const manualVdot = calculateVdot({ distance: 'HALF', timeSeconds: 5580 });
    request.mockResolvedValueOnce(response({}, false))
        .mockResolvedValueOnce(response({ ...initial, autoEstimateVdot: false }))
        .mockResolvedValueOnce(response({ ...initial, autoEstimateVdot: false, manualVdot, vdot: manualVdot, updatedCount: 0 }));
    mount();
    fireEvent.click(await screen.findByText('Retry training zones'));
    fireEvent.click(await screen.findByLabelText('Calculate VDOT from a race result'));
    expect(save()).toBeDisabled();
    for (const invalid of ['20:60', '0:00', '1:61:00', '1:00']) {
        change('Finish time', invalid);
        expect(save()).toBeDisabled();
    }
    change('Finish time', '20:00');
    expect(preview('49.8')).toBeInTheDocument();
    change('Race distance', 'HALF');
    expect(save()).toBeDisabled();
    change('Finish time', '1:33:00');
    expect(preview(manualVdot.toFixed(1))).toBeInTheDocument();
    fireEvent.click(save());
    await screen.findByText(/Training zones saved/);
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({
        autoEstimateVdot: false, manualVdot, recalculatePaces: false,
    });
    expect(screen.getByLabelText('Manual VDOT')).toHaveValue(manualVdot);
});

it('allows retry without plan edits when the plan requires revision checks', async () => {
    request.mockResolvedValueOnce(response(initial))
        .mockResolvedValueOnce(response({ error: 'REVISION_REQUIRED' }, false))
        .mockResolvedValueOnce(response({ ...initial, vdot: 50, vdotCorrectionFactor: 1, updatedCount: 0 }));
    mount();
    await screen.findByLabelText('Auto');
    change('VDOT correction factor', '1');
    fireEvent.click(recalculate());
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('Uncheck recalculation');
    expect(recalculate()).toBeChecked();
    fireEvent.click(recalculate());
    fireEvent.click(save());
    await screen.findByText(/Training zones saved/);
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({
        autoEstimateVdot: true, vdotCorrectionFactor: 1, recalculatePaces: false,
    });
});
