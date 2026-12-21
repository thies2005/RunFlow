import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ManualActivityModal from '../ManualActivityModal';
import ForgotPasswordModal from '../auth/ForgotPasswordModal';
import VerificationModal from '../auth/VerificationModal';
import { DangerShortcut } from '../settings/DangerSection';
import { PrivacySection } from '../settings/PrivacySection';
import { activitySchema } from '@/lib/validation/schemas';

jest.mock('sonner', () => ({ toast: { success: jest.fn(), info: jest.fn(), error: jest.fn() } }));
const original = global.fetch;
afterEach(() => { global.fetch = original; });

it.each(['RUN', 'TRAIL_RUN', 'TREADMILL', 'RIDE', 'SWIM'])('submits a valid manual %s at the selected local time', async type => {
    const saved = jest.fn();
    const client = new QueryClient();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    render(<QueryClientProvider client={client}>
        <ManualActivityModal isOpen onClose={jest.fn()} onSaved={saved} />
    </QueryClientProvider>);
    const local = '2026-03-08T09:30';
    for (const [label, value] of [['Title *', 'Morning'], ['Date & Time *', local], ['Type', type],
        ['Dist (km) *', '5.25'], ['Dur (min) *', '31']]) {
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(screen.getByText('Save Activity'));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    const data = activitySchema.parse(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body));
    const variant = type === 'TRAIL_RUN' || type === 'TREADMILL';
    expect(data).toMatchObject({ name: 'Morning', type: variant ? 'RUN' : type,
        distance: 5.25, duration: 31, hr: null, date: new Date(local).toISOString() });
    expect(data.sportType).toBe(variant ? type : undefined);
    client.clear();
});

it('shows the server minimum before submitting a password reset', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true });
    render(<ForgotPasswordModal isOpen onClose={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'audit@example.org' } });
    fireEvent.submit(screen.getByLabelText('Email').closest('form')!);
    const code = await screen.findByLabelText('Verification Code');
    fireEvent.change(code, { target: { value: 'A123BC' } });
    fireEvent.change(screen.getByLabelText('New Password', { selector: 'input' }), { target: { value: 'Race#6789' } });
    expect(screen.getByText(/at least 12 characters/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset Password' })).toBeDisabled();
});

it('names the verification dialog and each alphanumeric input', () => {
    render(<VerificationModal isOpen onClose={jest.fn()} email="new@example.org" onVerified={jest.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Verify email' })).toBeInTheDocument();
    expect(screen.getAllByRole('textbox', { name: /Verification character/ })).toHaveLength(6);
});

let mockAccount = 'local';
jest.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: mockAccount } } }) }));

it('uses consent records, retries after an account mismatch and scopes withdrawal to the signed-in user', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const data = { userId: 'local', active: { TERMS: true, PRIVACY: false, HEALTH_DATA: true } };
    global.fetch = jest.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ ...data, userId: 'other' }) })
        .mockResolvedValueOnce({ ok: true, json: async () => data })
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValue({ ok: true, json: async () => ({ ...data, active: { ...data.active, HEALTH_DATA: false } }) });
    render(<QueryClientProvider client={client}><PrivacySection onBack={jest.fn()} /></QueryClientProvider>);
    fireEvent.click(await screen.findByText('Retry'));
    fireEvent.click(await screen.findByText('Withdraw Health Data Consent'));
    expect(screen.getAllByText('Accepted')).toHaveLength(1);
    fireEvent.click(screen.getByText('Confirm'));
    await screen.findByText(/Consent withdrawn/);
    expect(JSON.parse((global.fetch as jest.Mock).mock.calls[2][1].body)).toEqual({
        expectedUserId: 'local', consentType: 'HEALTH_DATA', action: 'WITHDRAWN'
    });
    expect(await screen.findAllByText('Not granted')).toHaveLength(2);
    expect(screen.queryByText('Withdraw Health Data Consent')).toBeNull();
    client.clear();
});

it('resets destructive confirmations on account changes and sends the required deletion confirmation', async () => {
    const client = new QueryClient();
    global.fetch = jest.fn().mockImplementation(async (_url, init) => ({
        ok: init?.method !== 'DELETE',
        status: init?.method === 'DELETE' ? 409 : 200,
        json: async () => ({ userId: mockAccount, active: { TERMS: true, PRIVACY: true, HEALTH_DATA: true } }),
    }));
    const settings = () => <QueryClientProvider client={client}>
        <PrivacySection onBack={jest.fn()} /><DangerShortcut />
    </QueryClientProvider>;
    const { rerender } = render(settings());
    fireEvent.click(await screen.findByText('Withdraw Health Data Consent'));
    fireEvent.click(screen.getByText('Delete Account'));
    expect(screen.getAllByText('Confirm')).toHaveLength(2);
    mockAccount = 'second';
    rerender(settings());
    await screen.findByText('Withdraw Health Data Consent');
    expect(screen.queryByText('Confirm')).toBeNull();
    fireEvent.click(screen.getByText('Delete Account'));
    fireEvent.click(screen.getByText('Confirm'));
    await screen.findByText(/Account changed/);
    expect(JSON.parse((global.fetch as jest.Mock).mock.calls.at(-1)[1].body)).toEqual({
        expectedUserId: 'second', confirm: 'DELETE_MY_ACCOUNT'
    });
    mockAccount = 'local';
    client.clear();
});

it('retains failed manual edits, protects them on reload and invalidates warm training queries after retry', async () => {
    const client = new QueryClient();
    const keys = ['dashboard-pmc-12w', 'calendar-fitness-history', 'analytics-history', 'activities', 'cycling-analytics',
        'recent-activities', 'race-activities', 'chat-picker-activities', 'proactiveActivity', 'coach-dashboard-context'];
    for (const key of keys) client.setQueryData([key, 'local', '1Y'], { old: true });
    const saved = jest.fn();
    const closed = jest.fn();
    global.fetch = jest.fn()
        .mockRejectedValueOnce(new TypeError('Network interrupted'))
        .mockResolvedValueOnce({ ok: true, json: async () => ({ duplicate: true }) });
    render(<QueryClientProvider client={client}>
        <ManualActivityModal isOpen onClose={closed} onSaved={saved} />
    </QueryClientProvider>);
    const warnsOnReload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(warnsOnReload()).toBe(false);
    for (const [label, value] of [['Title *', 'Manual run'], ['Dist (km) *', '5'], ['Dur (min) *', '25']]) {
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(screen.getByText('Save Activity'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/retry this entry/);
    expect(closed).not.toHaveBeenCalled();
    expect(warnsOnReload()).toBe(true);
    expect(screen.getByLabelText('Title *')).toHaveValue('Manual run');
    fireEvent.click(screen.getByText('Save Activity'));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect((global.fetch as jest.Mock).mock.calls[0][1].headers['X-RunFlow-Athlete']).toBe('local');
    expect((global.fetch as jest.Mock).mock.calls[0][1].body).toBe((global.fetch as jest.Mock).mock.calls[1][1].body);
    for (const key of keys) expect(client.getQueryState([key, 'local', '1Y'])?.isInvalidated).toBe(true);
    expect(warnsOnReload()).toBe(false);
    client.clear();
});
