/**
 * @jest-environment jsdom
 */

import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { safeRelativePath } from '@/lib/safe-relative-path';
import type { ActivityListItem } from '@/lib/types';
import { ActivityList } from '../ActivityList';
import { CalendarWorkoutDetailDrawer } from '../Calendar/CalendarWorkoutDetailDrawer';

jest.mock('../ActivityDetailsModal', () => ({
    __esModule: true,
    default: ({ isOpen, activity }: { isOpen: boolean; activity: ActivityListItem | null }) =>
        isOpen ? <div role="dialog">{activity?.name}</div> : null,
}));

const calendarPath = '/calendar?view=week&date=2026-12-06';

describe('safe handoff destinations', () => {
    it.each(['//evil.com', 'https://evil.com', 'javascript:alert(1)', '/\\evil.com', '/\t/evil.com', null])(
        'falls back to the dashboard for %p',
        (value) => expect(safeRelativePath(value)).toBe('/'),
    );

    it('preserves the Calendar path and query for returnTo and callbackUrl', () => {
        expect(safeRelativePath(calendarPath)).toBe(calendarPath);
    });
});

describe('Calendar workout handoff', () => {
    const originalUrl = window.location.href;

    afterEach(() => {
        window.history.replaceState(null, '', originalUrl);
    });

    it('passes the workout ID and current path and search to Studio', () => {
        window.history.replaceState(null, '', calendarPath);
        const workout = {
            id: 'run&1',
            name: 'Easy run',
            type: 'EASY',
            phase: 'BASE',
            scheduledDate: '2026-12-06',
            targetDistance: null,
            targetDuration: null,
            plannedTss: null,
            linkedActivityId: null,
            completed: false,
        } as const;

        const { rerender } = render(
            <CalendarWorkoutDetailDrawer workout={workout} goalId="goal-1" isOpen onClose={jest.fn()} />,
        );
        const href = () => new URL(
            (screen.getByRole('link', { name: /open in advanced plan studio/i }) as HTMLAnchorElement).href,
        );
        expect(href().pathname).toBe('/plan-advanced/goal-1');
        expect(href().searchParams.get('workoutId')).toBe('run&1');
        expect(href().searchParams.get('returnTo')).toBe(calendarPath);

        rerender(
            <CalendarWorkoutDetailDrawer
                workout={workout}
                goalId="goal-1"
                calendarView="month"
                calendarCursor="2027-01-03"
                isOpen
                onClose={jest.fn()}
            />,
        );
        expect(href().searchParams.get('returnTo')).toBe('/calendar?view=month&date=2027-01-03');
    });
});

it('virtualizes a large selectable activity list and keeps selection and detail controls working', async () => {
    const height = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('role') === 'region' ? 560 : 56;
    });
    try {
        const user = userEvent.setup();
        const activities = Array.from({ length: 120 }, (_, index) => ({
            id: `run-${index}`,
            name: `Run ${index}`,
            type: 'RUN',
            startDate: '2026-12-06T09:00:00Z',
            distance: 5000,
            movingTime: 1800,
        } as ActivityListItem));
        const onSelectionChange = jest.fn();

        function SelectableList() {
            const [selectedIds, setSelectedIds] = useState(new Set<string>());
            return (
                <ActivityList
                    activities={activities}
                    selectedIds={selectedIds}
                    onSelectionChange={(id, selected) => {
                        onSelectionChange(id, selected);
                        setSelectedIds(selected ? new Set([id]) : new Set());
                    }}
                />
            );
        }

        render(<SelectableList />);
        const viewport = screen.getByRole('region', { name: 'Activities' });
        const rows = within(viewport);
        expect(rows.getAllByRole('button')).toHaveLength(rows.getAllByRole('checkbox').length);
        expect(rows.getAllByRole('button').length).toBeLessThan(20);

        const checkbox = rows.getByRole('checkbox', { name: 'Select Run 0' });
        expect(checkbox).toHaveClass("h-6", "w-6");
        checkbox.focus();
        await user.keyboard(' ');
        expect(onSelectionChange).toHaveBeenCalledWith('run-0', true);
        expect(checkbox).toBeChecked();
        await user.click(rows.getByRole('button', { name: /View details for .*Run 0\b/ }));
        expect(screen.getByRole('dialog')).toHaveTextContent('Run 0');

        fireEvent.scroll(viewport, { target: { scrollTop: 5600 } });
        expect(rows.getByRole('button', { name: /View details for .*Run 100\b/ })).toBeInTheDocument();
        expect(rows.queryByRole('checkbox', { name: 'Select Run 0' })).toBeNull();

        fireEvent.scroll(viewport, { target: { scrollTop: 0 } });
        expect(rows.getByRole('checkbox', { name: 'Select Run 0' })).toBeChecked();
    } finally {
        height.mockRestore();
    }
});
