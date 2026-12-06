import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import SettingsPage from '../page';

jest.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated' }) }));
jest.mock('next/navigation', () => ({
    useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('next/link', () => ({
    __esModule: true,
    default: ({ href, scroll: _scroll, ...props }: ComponentProps<'a'> & { scroll?: boolean }) => (
        <a {...props} href={href} onClick={event => {
            event.preventDefault();
            window.history.pushState(null, '', href);
        }} />
    ),
}));
jest.mock('@/components/layout/AppTopBar', () => ({ AppTopBar: () => <header>RunFlow</header> }));
jest.mock('@/components/settings/BiometricsSubPage', () => ({ BiometricsSubPage: () => <p>Body measurements</p> }));
jest.mock('@/components/settings/HrZonesSubPage', () => ({ HrZonesSubPage: () => <p>Training zones</p> }));
jest.mock('@/components/settings/ConnectionsSubPage', () => ({ ConnectionsSubPage: () => <p>Connected services</p> }));
jest.mock('@/components/settings/AppSettingsSubPage', () => ({ AppSettingsSubPage: () => <p>App preferences</p> }));

test('renders settings and switches the selected panel using the tab query', () => {
    window.history.replaceState(null, '', '/settings?extra=keep');
    const { rerender } = render(<SettingsPage />);

    expect(screen.getByRole('banner')).toHaveTextContent('RunFlow');
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Biometrics' })).toHaveAttribute('aria-current', 'page');
    expect(within(screen.getByRole('region', { name: 'Biometrics' })).getByText('Body measurements')).toBeVisible();

    fireEvent.click(screen.getByRole('link', { name: 'Connections' }));
    expect(window.location.search).toBe('?extra=keep&tab=connections');
    rerender(<SettingsPage />);

    expect(screen.getByRole('link', { name: 'Connections' })).toHaveAttribute('aria-current', 'page');
    expect(within(screen.getByRole('region', { name: 'Connections' })).getByText('Connected services')).toBeVisible();
    expect(screen.queryByText('Body measurements')).not.toBeInTheDocument();
});

test('opens a bookmarked settings section and falls back for an unknown tab', () => {
    window.history.replaceState(null, '', '/settings?tab=hr-zones');
    const { rerender } = render(<SettingsPage />);
    expect(screen.getByRole('region', { name: 'Heart Rate & Power Zones' })).toHaveTextContent('Training zones');

    window.history.replaceState(null, '', '/settings?tab=unknown');
    rerender(<SettingsPage />);
    expect(screen.getByRole('region', { name: 'Biometrics' })).toHaveTextContent('Body measurements');
});
