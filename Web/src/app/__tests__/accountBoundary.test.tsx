import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { Providers } from '../providers';
import { useCoachDrawer } from '@/components/providers/CoachDrawerProvider';

let mockAthlete = 'first';
const mockSent = jest.fn();
jest.mock('next-auth/react', () => ({
    SessionProvider: ({ children }: React.PropsWithChildren) => children,
    useSession: () => ({ data: { user: { id: mockAthlete } } }),
}));
jest.mock('@/components/providers/ThemeProvider', () => ({ ThemeProvider: ({ children }: React.PropsWithChildren) => children }));
jest.mock('@/components/providers/NotificationProvider', () => ({ NotificationProvider: ({ children }: React.PropsWithChildren) => children }));
jest.mock('@/components/providers/UserMetricsProvider', () => ({ UserMetricsProvider: ({ children }: React.PropsWithChildren) => children }));
jest.mock('@/lib/units', () => ({ UnitProvider: ({ children }: React.PropsWithChildren) => children }));
jest.mock('@/components/AiChat', () => function MockChat({ initialPrompt }: { initialPrompt: string }) {
    mockSent(mockAthlete, initialPrompt);
    return null;
});

function OpenCoach() {
    const client = useQueryClient();
    const { openCoach } = useCoachDrawer();
    return <button onClick={() => {
        client.setQueryData(['dashboard-data'], 'first athlete');
        openCoach({ initialPrompt: 'review my readiness', autoSend: true });
    }}>{client.getQueryData<string>(['dashboard-data']) || 'Empty cache'}</button>;
}

it('keeps the drawer within a session and drops its prompt and queries before the next account renders', () => {
    const app = () => <Providers><OpenCoach /></Providers>;
    const { rerender } = render(app());
    fireEvent.click(screen.getByText('Empty cache'));
    fireEvent.click(screen.getByLabelText('Minimize AI Coach'));
    rerender(app());
    expect(screen.getByText('first athlete')).toBeInTheDocument();
    expect(screen.getByLabelText('Reopen AI Coach')).toBeInTheDocument();
    mockAthlete = 'second';
    rerender(app());
    expect(screen.getByText('Empty cache')).toBeInTheDocument();
    expect(screen.queryByLabelText('Reopen AI Coach')).toBeNull();
    expect(mockSent).not.toHaveBeenCalledWith('second', expect.anything());
});
