import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BiometricsSubPage } from '../BiometricsSubPage';

jest.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'runner' } } }) }));

const originalFetch = global.fetch;
let profile: { weight: number | null; height: number | null; useImperial: boolean; includeCrossTraining: boolean };
let writes: Record<string, unknown>[];
let failSave: boolean;
let failLoad: boolean;
let client: QueryClient;

function mount() {
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><BiometricsSubPage onBack={() => {}} /></QueryClientProvider>);
    return view;
}

beforeEach(() => {
    profile = { weight: 70, height: 175, useImperial: false, includeCrossTraining: false };
    writes = [];
    failSave = false;
    failLoad = false;
    let factor = 1;
    global.fetch = jest.fn(async (url, init) => {
        if (url === '/api/settings/vdot-correction') return { ok: true, json: async () => ({}) } as Response;
        if (url === '/api/settings/training-vdot') {
            if (init?.method === 'POST') factor = JSON.parse(init.body as string).vdotCorrectionFactor;
            return { ok: true, json: async () => ({
                autoEstimateVdot: true, vdot: 45, vdotCorrectionFactor: factor, rawBestEffortVdot: 0,
                hasActiveGoal: false, updatedCount: 0,
            }) } as Response;
        }
        if (url === '/api/settings/update-vdot') return { ok: !failLoad, json: async () => ({
            ...profile, vdotCorrectionFactor: factor, effectiveVo2maxCorrectionFactor: 1,
        }) } as Response;
        if (url === '/api/settings/profile') {
            const body = JSON.parse(init?.body as string);
            writes.push(body);
            if (!failSave) Object.assign(profile, body);
            return { ok: !failSave, json: async () => ({ success: !failSave }) } as Response;
        }
        throw new Error(`Unexpected request: ${url}`);
    });
});
afterEach(() => { client?.clear(); global.fetch = originalFetch; });

const toggle = () => fireEvent.click(screen.getByRole('switch', { name: 'Use imperial units' }));
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Profile' }));
async function loaded(unit = 'kg', value = 70) {
    await waitFor(() => expect(screen.getByLabelText(`Weight (${unit})`)).toHaveValue(value));
}

describe('canonical biometric editing', () => {
    it('displays 70 kg/175 cm in imperial units without modifying measurements on a preference-only save', async () => {
        mount();
        await loaded();
        expect(screen.getByRole('switch', { name: 'Enable health features' })).toHaveAttribute('aria-checked');
        toggle();
        expect(screen.getByLabelText('Weight (lbs)')).toHaveValue(154.32);
        expect(screen.getByLabelText('Height (in)')).toHaveValue(68.9);
        expect(Number(screen.getByLabelText('Height (in)').getAttribute('min'))).toBeCloseTo(39.370079);
        expect(Number(screen.getByLabelText('Weight (lbs)').getAttribute('max'))).toBeCloseTo(440.924524);
        save();
        await screen.findByText('Profile updated!');
        expect(writes).toEqual([{ includeCrossTraining: false, useImperial: true }]);
        expect(profile).toMatchObject({ weight: 70, height: 175 });
    });

    it('retains decimal metric edits exactly across repeated toggles and reload', async () => {
        const view = mount();
        await loaded();
        fireEvent.change(screen.getByLabelText('Weight (kg)'), { target: { value: '70.125' } });
        fireEvent.change(screen.getByLabelText('Height (cm)'), { target: { value: '175.625' } });
        for (let i = 0; i < 6; i++) toggle();
        expect(screen.getByLabelText('Weight (kg)')).toHaveValue(70.125);
        expect(screen.getByLabelText('Height (cm)')).toHaveValue(175.625);
        save();
        await screen.findByText('Profile updated!');
        expect(writes[0]).toMatchObject({ weight: 70.125, height: 175.625 });
        view.unmount();
        client.clear();
        mount();
        await loaded('kg', 70.125);
        expect(screen.getByLabelText('Height (cm)')).toHaveValue(175.625);
    });

    it('converts fractional imperial edits to kg/cm and refreshes W/kg queries', async () => {
        profile.useImperial = true;
        const view = mount();
        await loaded('lbs', 154.32);
        const invalidate = jest.spyOn(client, 'invalidateQueries');
        fireEvent.change(screen.getByLabelText('Weight (lbs)'), { target: { value: '155.75' } });
        fireEvent.change(screen.getByLabelText('Height (in)'), { target: { value: '69.25' } });
        toggle();
        toggle();
        save();
        await screen.findByText('Profile updated!');
        expect(writes[0].weight).toBeCloseTo(155.75 * 0.45359237, 10);
        expect(writes[0].height).toBeCloseTo(69.25 * 2.54, 10);
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['cycling-settings'] });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['cycling-analytics'] });
        view.unmount();
        client.clear();
        mount();
        await loaded('lbs', 155.75);
        toggle();
        expect(screen.getByLabelText('Weight (kg)')).toHaveValue(profile.weight);
        expect(screen.getByLabelText('Height (cm)')).toHaveValue(profile.height);
    });

    it('keeps blanks blank across toggles and blocks blank or out-of-range saves', async () => {
        mount();
        await loaded();
        fireEvent.change(screen.getByLabelText('Weight (kg)'), { target: { value: '' } });
        toggle();
        expect(screen.getByLabelText('Weight (lbs)')).toHaveValue(null);
        expect(screen.getByLabelText('Weight (lbs)')).toHaveAttribute('aria-invalid', 'true');
        save();
        expect(writes).toHaveLength(0);
        fireEvent.change(screen.getByLabelText('Weight (lbs)'), { target: { value: '500' } });
        expect(screen.getByRole('button', { name: 'Save Profile' })).toBeDisabled();
        expect(writes).toHaveLength(0);
    });

    it('leaves absent or historic out-of-range measurements out of unrelated saves', async () => {
        profile.weight = null;
        profile.height = 70;
        mount();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Save Profile' })).toBeEnabled());
        expect(screen.getByLabelText('Weight (kg)')).toHaveValue(null);
        fireEvent.click(screen.getByRole('switch', { name: 'Include cross-training' }));
        save();
        await screen.findByText('Profile updated!');
        expect(writes[0]).toEqual({ includeCrossTraining: true, useImperial: false });
        expect(profile.height).toBe(70);
    });

    it('retains a failed save for retry without showing success or replacing the draft', async () => {
        mount();
        await loaded();
        fireEvent.change(screen.getByLabelText('Weight (kg)'), { target: { value: '71.25' } });
        failSave = true;
        save();
        await screen.findByText('Error updating profile.');
        expect(screen.queryByText('Profile updated!')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Weight (kg)')).toHaveValue(71.25);
        failSave = false;
        save();
        await screen.findByText('Profile updated!');
        expect(writes[1].weight).toBe(71.25);
    });

    it('cannot overwrite profile defaults after a load failure', async () => {
        failLoad = true;
        mount();
        await screen.findByRole('alert');
        expect(screen.getByRole('button', { name: 'Save Profile' })).toBeDisabled();
        save();
        expect(writes).toHaveLength(0);
        failLoad = false;
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await loaded();
    });
});

it('keeps unsaved heart-rate calibration separate when training zones refresh the profile', async () => {
    mount();
    await loaded();
    const hrFactor = screen.getByRole('slider', { name: 'Effective VO2max Correction Factor' });
    fireEvent.change(hrFactor, { target: { value: '1.07' } });
    fireEvent.change(await screen.findByLabelText('VDOT correction factor'), { target: { value: '1.2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Training Zones' }));
    await screen.findByText(/Training zones saved/);
    await waitFor(() => expect(client.getQueryData(['user-settings'])).toMatchObject({ vdotCorrectionFactor: 1.2 }));
    expect(hrFactor).toHaveValue('1.07');
    fireEvent.click(screen.getByRole('button', { name: 'Save Factor' }));
    await screen.findByText('Calibration saved!');
    expect(global.fetch).toHaveBeenCalledWith('/api/settings/vdot-correction', expect.objectContaining({
        method: 'POST', body: JSON.stringify({ manualEffectiveVo2maxFactor: 1.07 }),
    }));
    expect(writes).toHaveLength(0);
});
