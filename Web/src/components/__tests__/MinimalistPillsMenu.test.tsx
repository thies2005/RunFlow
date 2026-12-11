import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MinimalistPillsMenu } from '../MinimalistPillsMenu';

let mockIsMobile = false;

jest.mock('next-auth/react', () => ({
    useSession: () => ({
        data: { user: { name: 'Test Athlete', email: 'athlete@example.com', image: null } },
    }),
    signOut: jest.fn(),
}));

jest.mock('next-themes', () => ({
    useTheme: () => ({ theme: 'dark', setTheme: jest.fn() }),
}));

jest.mock('@/hooks/useDeviceType', () => ({
    useDeviceType: () => ({ isMobile: mockIsMobile, isLoading: false }),
}));

jest.mock('@/components/AiSettingsModal', () => () => null);
jest.mock('@/components/views/ReminderSettingsModal', () => ({ ReminderSettingsModal: () => null }));
jest.mock('@/components/PastRacesSection', () => () => null);
jest.mock('@/components/settings/HrZonesSubPage', () => ({ HrZonesSubPage: () => null }));
jest.mock('@/components/settings/BiometricsSubPage', () => ({ BiometricsSubPage: () => null }));
jest.mock('@/components/settings/ConnectionsSubPage', () => ({ ConnectionsSubPage: () => null }));
jest.mock('@/components/settings/AppSettingsSubPage', () => ({ AppSettingsSubPage: () => null }));

describe('MinimalistPillsMenu', () => {
    it('does not show the removed Training Plan item in the desktop profile menu', () => {
        mockIsMobile = false;
        render(<MinimalistPillsMenu />);
        fireEvent.click(screen.getByRole('button', { name: /open profile settings/i }));

        expect(screen.queryByText('Training Plan')).not.toBeInTheDocument();
        expect(screen.getByText('All Settings')).toBeInTheDocument();
        expect(screen.getByText('Connections')).toBeInTheDocument();
        expect(screen.getByText('Past Races')).toBeInTheDocument();
    });

    it('does not show the removed Training Plan item in the mobile profile panel', () => {
        mockIsMobile = true;
        render(<MinimalistPillsMenu />);
        fireEvent.click(screen.getByRole('button', { name: /open profile settings/i }));

        expect(screen.queryByText('Training Plan')).not.toBeInTheDocument();
        expect(screen.getByText('All Settings')).toBeInTheDocument();
        expect(screen.getByText('Connections')).toBeInTheDocument();
        expect(screen.getByText('Past Races')).toBeInTheDocument();
    });
});
