/** @jest-environment jsdom */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import OnboardingWizard from '../OnboardingWizard';

const mockPush = jest.fn();
const fetchMock = jest.fn();
const originalFetch = global.fetch;

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: mockPush }),
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('next-auth/react', () => {
    const session = { user: { email: 'runner@example.com', hasStrava: false } };
    return { useSession: () => ({ data: session }) };
});

jest.mock('../AnalyticsDashboard', () => ({
    __esModule: true,
    default: () => <div>Analysis dashboard</div>,
}));

jest.mock('../PlanSetupForm', () => ({
    __esModule: true,
    default: ({ currentVdot, onSuccess }: { currentVdot: number; onSuccess: () => void }) => (
        <>
            <p>Starting VDOT {currentVdot}</p>
            <button type="button" onClick={onSuccess}>Finish plan setup</button>
        </>
    ),
}));

beforeEach(() => {
    localStorage.clear();
    mockPush.mockClear();
    fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock;
});

afterEach(() => {
    global.fetch = originalFetch;
    localStorage.clear();
});

it('skips import and analysis for an email-only account and proceeds to plan setup', async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><OnboardingWizard /></QueryClientProvider>);

    await user.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(screen.getByRole('heading', { name: 'Experience Level' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Import your history' })).not.toBeInTheDocument();
    expect(screen.queryByText('Analysis dashboard')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Previous Step' }));
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Skip for now' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(screen.getByRole('heading', { name: 'Build Your Plan' })).toBeInTheDocument();
    expect(screen.getByText('Step 5 of 5')).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('Starting VDOT 0')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/settings/profile', '/api/integrations/intervals/connection']);

    await user.click(screen.getByRole('button', { name: 'Finish plan setup' }));
    expect(mockPush).toHaveBeenCalledWith('/');
    expect(localStorage.getItem('runflow_onboarding_state')).toBeNull();
});

it('allows an Intervals.icu-only user to connect and advance to analysis without Strava', async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchMock.mockImplementation(async (url: string) => {
        if (url === '/api/integrations/intervals/connection') {
            return { ok: true, json: async () => ({ connected: true }) };
        }
        return { ok: true, json: async () => ({}) };
    });

    render(<QueryClientProvider client={client}><OnboardingWizard /></QueryClientProvider>);

    const continueBtn = await screen.findByRole('button', { name: /Continue with Intervals\.icu/i });
    await user.click(continueBtn);

    expect(screen.getByRole('heading', { name: 'Your Running Profile' })).toBeInTheDocument();
});
