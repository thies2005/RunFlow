import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AiSettingsModal from '../AiSettingsModal';

const settings = {
    adminAllowed: true, aiEnabled: true, hasCustomApiKey: false,
    customBaseUrl: null, customModel: null, feedbackMode: 'off',
};

test('rejects an invalid provider URL before testing or saving', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ settings, usage: null }) });
    global.fetch = fetchMock;
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><AiSettingsModal isOpen onClose={() => {}} /></QueryClientProvider>);
    const url = await screen.findByLabelText('Provider base URL');
    await user.type(url, 'qa@example.com');
    await user.type(screen.getByLabelText('Provider API key'), 'test-key');
    expect(screen.getByRole('button', { name: /test api key/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /save settings/i })).toBeDisabled();
    expect(url).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
});

test('clears an unsaved visible key when the modal closes even with cached settings', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ settings, usage: null }) });
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const modal = (isOpen: boolean) => (
        <QueryClientProvider client={client}><AiSettingsModal isOpen={isOpen} onClose={() => {}} /></QueryClientProvider>
    );
    const { rerender } = render(modal(true));
    await user.type(await screen.findByLabelText('Provider API key'), 'synthetic-key');
    await user.click(screen.getByLabelText('Show API key'));
    rerender(modal(false));
    rerender(modal(true));
    expect(screen.getByLabelText('Provider API key')).toHaveValue('');
    expect(screen.getByLabelText('Provider API key')).toHaveAttribute('type', 'password');
});

test('shows managed usage when a saved key is inactive for the current tier', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
        settings: { ...settings, hasCustomApiKey: true }, isByok: false,
        usage: { messagesUsedToday: 3, dailyLimit: 10, messagesUsedThisMonth: 8, monthlyLimit: 100 },
    }) });
    render(<QueryClientProvider client={new QueryClient()}><AiSettingsModal isOpen onClose={() => {}} /></QueryClientProvider>);
    expect(await screen.findByText('3 / 10')).toBeInTheDocument();
    expect(screen.getByText('8 / 100')).toBeInTheDocument();
});
