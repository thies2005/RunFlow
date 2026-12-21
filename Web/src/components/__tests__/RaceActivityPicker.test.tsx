import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RaceActivityPicker from '../RaceActivityPicker';

jest.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'athlete' } } }) }));

it('sends the displayed race window as inclusive local days using the activity API date parameters', async () => {
    const original = global.fetch;
    const client = new QueryClient();
    const request = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ activities: [] }) });
    global.fetch = request;
    try {
        render(<QueryClientProvider client={client}>
            <RaceActivityPicker raceDate="2026-03-08" selectedId={null} onSelect={jest.fn()} />
        </QueryClientProvider>);
        await screen.findByText(/No runs found near/);
        const [url, options] = request.mock.calls[0];
        const params = new URL(url, 'http://localhost').searchParams;
        expect(params.get('startDate')).toBe(new Date(2026, 2, 1).toISOString());
        expect(params.get('endDate')).toBe(new Date(2026, 2, 15, 23, 59, 59, 999).toISOString());
        expect(params.get('type')).toBe('RUN');
        expect(options).toMatchObject({ cache: 'no-store', headers: { 'X-RunFlow-Athlete': 'athlete' } });
    } finally {
        global.fetch = original;
        client.clear();
    }
});
