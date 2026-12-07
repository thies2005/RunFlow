import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CustomizeDashboardDrawer from '../CustomizeDashboardDrawer';
import { normalizeDashboardCustomization } from '@/lib/preferences/dashboard';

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
    const [open, setOpen] = useState(true);
    return open && (
        <CustomizeDashboardDrawer
            customization={customization}
            saveStatus="saved"
            onChange={setCustomization}
            onClose={() => setOpen(false)}
            onRetry={jest.fn()}
        />
    );
}

test('reorders widgets and disables moves beyond the list boundaries', async () => {
    const user = userEvent.setup();
    render(<Example />);

    expect(screen.getByRole('button', { name: 'Move Workout Schedule up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Recent Activities down' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move Workout Schedule down' }));

    const [first, second] = screen.getAllByRole('listitem');
    expect(within(first).getByText('Training Plan')).toBeInTheDocument();
    expect(within(second).getByText('Workout Schedule')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Move Workout Schedule up' }));
    expect(within(screen.getAllByRole('listitem')[0]).getByText('Workout Schedule')).toBeInTheDocument();
});

test('toggles visibility and keeps the last visible widget enabled', async () => {
    const user = userEvent.setup();
    render(<Example />);

    for (const name of ['Workout Schedule', 'Training Plan', 'Training Status']) {
        await user.click(screen.getByRole('button', { name: `Hide ${name}` }));
        expect(screen.getByRole('button', { name: `Show ${name}` })).toBeEnabled();
    }
    expect(screen.getByRole('button', { name: 'Hide Recent Activities' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Show Training Plan' }));
    expect(screen.getByRole('button', { name: 'Hide Recent Activities' })).toBeEnabled();
});

test('switches density', async () => {
    const user = userEvent.setup();
    render(<Example />);

    expect(screen.getByRole('radio', { name: 'Standard' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(screen.getByRole('radio', { name: 'Compact' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Standard' })).not.toBeChecked();
});

test('restores density, widget order, and visibility', async () => {
    const user = userEvent.setup();
    render(<Example />);

    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    await user.click(screen.getByRole('button', { name: 'Move Workout Schedule down' }));
    await user.click(screen.getByRole('button', { name: 'Hide Workout Schedule' }));
    await user.click(screen.getByRole('button', { name: 'Restore defaults' }));

    expect(screen.getByRole('radio', { name: 'Standard' })).toBeChecked();
    expect(screen.getAllByRole('button', { name: /^Hide / })).toHaveLength(4);
    expect(screen.getAllByRole('listitem').map((item) => within(item).getByRole('button', { name: /^Hide / }).getAttribute('aria-label')))
        .toEqual(['Hide Workout Schedule', 'Hide Training Plan', 'Hide Training Status', 'Hide Recent Activities']);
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
