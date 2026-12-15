/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { addMonths, format, startOfMonth } from 'date-fns';
import { MiniCalendar } from '../MiniCalendar';

it('keeps the browsed month and selected target while the calendar is hidden', () => {
    const onDayClick = jest.fn();
    const nextMonth = addMonths(startOfMonth(new Date()), 1);
    const calendar = (hidden: boolean, selectedDate?: Date) => (
        <div hidden={hidden}>
            <MiniCalendar workouts={[]} selectedDate={selectedDate} onDayClick={onDayClick} />
        </div>
    );
    const { rerender } = render(calendar(false));
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    const name = format(nextMonth, 'EEEE, MMMM d, yyyy') + ', 0 workouts';
    fireEvent.click(screen.getByRole('button', { name }));
    expect(onDayClick).toHaveBeenCalledWith(nextMonth);
    rerender(calendar(true, nextMonth));
    rerender(calendar(false, nextMonth));
    expect(screen.getByText(format(nextMonth, 'MMMM yyyy'))).toBeVisible();
    expect(screen.getByRole('button', { name, pressed: true })).toBeVisible();
});
