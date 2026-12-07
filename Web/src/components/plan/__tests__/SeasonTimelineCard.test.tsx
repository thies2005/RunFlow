import { render, screen, within } from '@testing-library/react';
import { analyzeSeason } from '@/lib/plans/season';
import { SeasonTimelineCard } from '../SeasonTimelineCard';

describe('SeasonTimelineCard', () => {
    it('renders the races in date order with priorities, countdowns, windows and conflicts', () => {
        const season = analyzeSeason([
            { id: 'a', name: 'Spring Marathon', raceType: 'MARATHON', raceDate: '2026-04-26', isActive: true },
            { id: 'b', name: 'River 10K', raceType: 'TEN_K', raceDate: '2026-04-12', isActive: false, priority: 'B' },
            { id: 'c', name: 'Summer 5K', raceType: 'FIVE_K', raceDate: '2026-06-07', isActive: false },
        ], { asOf: '2026-04-10' });

        render(<SeasonTimelineCard season={season} />);

        const card = screen.getByRole('region', { name: 'Race Timing' });
        const [first, second, third] = within(card).getAllByRole('listitem');
        expect(first).toHaveTextContent('River 10K');
        expect(second).toHaveTextContent('Spring Marathon');
        expect(third).toHaveTextContent('Summer 5K');
        expect(first).toHaveTextContent('Priority B');
        expect(second).toHaveTextContent('Priority A');
        expect(third).toHaveTextContent('Priority C');
        expect(within(first).getByText('Apr 12, 2026')).toHaveAttribute('datetime', '2026-04-12');
        expect(within(first).getByText('2d to go')).toHaveClass('font-mono', 'tabular-nums');
        expect(within(first).getByText('7d taper')).toBeVisible();
        expect(within(second).getByText('21d recovery')).toBeVisible();
        expect(within(card).getByRole('heading', { name: 'Race timing conflicts' })).toBeVisible();
        expect(within(card).getByText(/River 10K \(B\) falls within the taper for Spring Marathon/)).toBeVisible();
    });
});
