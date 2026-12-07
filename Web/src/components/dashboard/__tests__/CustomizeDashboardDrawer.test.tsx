import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CustomizeDashboardDrawer from '../CustomizeDashboardDrawer';
import { applyDashboardPreset, normalizeDashboardCustomization, type DashboardSportPresetId } from '@/lib/preferences/dashboard';
import type { DashboardStatusLayoutMode, PrimaryLoadMetricMode } from '../TrainingStatusCard';

beforeAll(() => {
    // jsdom does not implement the modal dialog methods.
    Object.defineProperties(HTMLDialogElement.prototype, {
        showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
        close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
    });
});

afterAll(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

function Example() {
    const [customization, setCustomization] = useState(normalizeDashboardCustomization);
    const [layoutMode, setLayoutMode] = useState<DashboardStatusLayoutMode>('COMBINED_STRIP');
    const [loadMetric, setLoadMetric] = useState<PrimaryLoadMetricMode>('TSS');
    const [open, setOpen] = useState(true);

    const handleApplyPreset = (presetId: DashboardSportPresetId) => {
        const applied = applyDashboardPreset(presetId, customization.density);
        setCustomization(applied.customization);
        setLayoutMode(applied.layoutMode);
        setLoadMetric(applied.loadMetric);
    };

    return open && (
        <CustomizeDashboardDrawer
            customization={customization}
            saveStatus="saved"
            onChange={setCustomization}
            onClose={() => setOpen(false)}
            onRetry={jest.fn()}
            layoutMode={layoutMode}
            onLayoutModeChange={setLayoutMode}
            loadMetric={loadMetric}
            onLoadMetricChange={setLoadMetric}
            onApplyPreset={handleApplyPreset}
        />
    );
}

test('reorders widgets and disables moves beyond the list boundaries', async () => {
    const user = userEvent.setup();
    render(<Example />);

    expect(screen.getByRole('button', { name: 'Move Workout schedule up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Recent activities down' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move Workout schedule down' }));

    const [first, second] = screen.getAllByRole('listitem');
    expect(within(first).getByText('Performance load (PMC)')).toBeInTheDocument();
    expect(within(second).getByText('Workout schedule')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Move Workout schedule up' }));
    expect(within(screen.getAllByRole('listitem')[0]).getByText('Workout schedule')).toBeInTheDocument();
});

test('toggles visibility and keeps the last visible widget enabled', async () => {
    const user = userEvent.setup();
    render(<Example />);

    for (const name of ['Workout schedule', 'Performance load (PMC)', 'Training plan', 'Training status', 'Readiness & physiology']) {
        await user.click(screen.getByRole('button', { name: `Hide ${name}` }));
        expect(screen.getByRole('button', { name: `Show ${name}` })).toBeEnabled();
    }
    expect(screen.getByRole('button', { name: 'Hide Recent activities' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Show Training plan' }));
    expect(screen.getByRole('button', { name: 'Hide Recent activities' })).toBeEnabled();
});

test('switches density', async () => {
    const user = userEvent.setup();
    render(<Example />);

    expect(screen.getByRole('radio', { name: 'Standard' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(screen.getByRole('radio', { name: 'Compact' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Standard' })).not.toBeChecked();
});

test('applies sport focus presets (Cycling, Running, Triathlon)', async () => {
    const user = userEvent.setup();
    render(<Example />);

    await user.click(screen.getByRole('button', { name: /Cycling focus/i }));
    expect(screen.getByRole('radio', { name: 'Cycling' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Show Training plan' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /Triathlon \/ Hybrid/i }));
    expect(screen.getByRole('radio', { name: 'Dual Cards' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Dual (TSS + TRIMP)' })).toBeChecked();
});

test('restores density, widget order, and visibility', async () => {
    const user = userEvent.setup();
    render(<Example />);

    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    await user.click(screen.getByRole('button', { name: 'Move Workout schedule down' }));
    await user.click(screen.getByRole('button', { name: 'Hide Workout schedule' }));
    await user.click(screen.getByRole('button', { name: 'Restore defaults' }));

    expect(screen.getByRole('radio', { name: 'Standard' })).toBeChecked();
    expect(screen.getAllByRole('button', { name: /^Hide / })).toHaveLength(6);
    expect(screen.getAllByRole('listitem').map((item) => within(item).getByRole('button', { name: /^Hide / }).getAttribute('aria-label')))
        .toEqual([
            'Hide Workout schedule',
            'Hide Performance load (PMC)',
            'Hide Training plan',
            'Hide Training status',
            'Hide Readiness & physiology',
            'Hide Recent activities',
        ]);
});

test('closes on the native dialog cancel event issued for Escape', () => {
    render(<Example />);
    const dialog = screen.getByRole('dialog', { name: 'Customize dashboard' });

    fireEvent(dialog, new Event('cancel', { cancelable: true }));

    expect(dialog).not.toBeInTheDocument();
});

test('offers a retry when saving fails', async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    render(
        <CustomizeDashboardDrawer
            customization={normalizeDashboardCustomization()}
            saveStatus="failed"
            onChange={jest.fn()}
            onClose={jest.fn()}
            onRetry={onRetry}
        />
    );

    await user.click(screen.getByRole('button', { name: 'Save failed — Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
});
