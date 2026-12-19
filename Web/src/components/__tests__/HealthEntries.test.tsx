import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MorningCheckInCard } from '@/components/health/MorningCheckInCard';
import ReadinessCard from '@/components/views/health/ReadinessCard';
import { ManualFoodEntryModal } from '@/components/views/ManualFoodEntryModal';
import { getCurrentUtcDayKey } from '@/lib/health/dates';

jest.mock('@/components/providers/CoachDrawerProvider', () => ({ useCoachDrawer: () => ({ openCoach: jest.fn() }) }));
jest.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'runner' } } }) }));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const day = getCurrentUtcDayKey();
const prior = { date: '2025-01-02', state: 'EXCELLENT', compositeScore: 90 };
const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
});
function show(ui: React.ReactElement, daily: unknown) {
    fetchMock.mockImplementation(async (url: string) => new Response(JSON.stringify(
        url.includes('/history') ? [prior] : url.includes('/daily') ? daily : null
    )));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
async function submitted() {
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    return JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')![1].body);
}
it('keeps a zero REST score ahead of prior positive history and load', async () => {
    show(<ReadinessCard tsb={20} />, { date: day, state: 'REST', compositeScore: 0 });
    expect(await screen.findByText('Rest')).toBeVisible();
    expect(screen.getByText('0')).toBeVisible();
});
it('does not present a previous score with today’s unavailable biometrics', async () => {
    show(<ReadinessCard tsb={20} />, { date: day, state: 'unavailable', compositeScore: 0, hrvJson: { todayHrv: 32 } });
    expect(await screen.findByText(/insufficient data/i)).toBeVisible();
    expect(screen.queryByText('Excellent')).toBeNull();
    expect(screen.queryByText('Apply adaptation')).toBeNull();
});
it('does not supply invented sleep or ratings when logging only HRV', async () => {
    show(<MorningCheckInCard />, null);
    expect(screen.getByLabelText('Sleep (hrs)')).toHaveValue(null);
    fireEvent.change(screen.getByLabelText(/HRV rMSSD/), { target: { value: '38.5' } });
    fireEvent.click(screen.getByText('Log Morning Readiness'));
    expect(await submitted()).toEqual({ date: day, hrvMs: 38.5 });
});
it('reads canonical inputs without overwriting rounded or untouched measurements', async () => {
    show(<MorningCheckInCard />, {
        date: day, state: 'GOOD', confidence: 'partial', compositeScore: 72, sleepJson: { totalDurationMinutes: 391 },
        hrvJson: { todayHrv: 38.74 }, subjectiveJson: { muscleSoreness: 10 }
    });
    await screen.findByText('Update Check-In');
    expect(screen.getByText(/Limited data/)).toBeVisible();
    expect(screen.getByLabelText('Sleep (hrs)')).toHaveValue(6.5);
    expect(screen.getByLabelText(/HRV rMSSD/)).toHaveValue(38.74);
    expect(screen.getByLabelText(/HRV rMSSD/)).toBeValid();
    expect(screen.getByLabelText('Muscle Soreness: 5 out of 5')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByLabelText('Energy: 1 out of 5'));
    fireEvent.click(screen.getByText('Update Check-In'));
    expect(await submitted()).toEqual({ date: day, energy: 1 });
});
it('blocks zero servings and retains barcode nutrients on a fractional serving', async () => {
    const food = { name: 'Oats', servingSize: '100g', calories: 300, protein: 10, carbs: 55, fats: 4, sodium: 240 };
    show(<ManualFoodEntryModal embedded isOpen onClose={jest.fn()} initialFood={food} />, null);
    const input = await screen.findByRole('spinbutton');
    fireEvent.change(input, { target: { value: '0' } });
    expect(screen.getByRole('button', { name: /Log / })).toBeDisabled();
    fireEvent.change(input, { target: { value: '0.25' } });
    fireEvent.click(screen.getByRole('button', { name: /Log / }));
    expect(await submitted()).toMatchObject({ quantity: 0.25, foodItem: food });
});
