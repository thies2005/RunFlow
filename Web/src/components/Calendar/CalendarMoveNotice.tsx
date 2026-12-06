import { format } from 'date-fns';
import { calendarDate } from '@/lib/plans/calendar-date';
import type { CalendarMoveFeedback } from './useRevisionedCalendarMove';

export const calendarMoveButton = 'min-h-9 rounded-md px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-orange disabled:opacity-50';

export function CalendarMoveNotice({ feedback, busy }: { feedback: CalendarMoveFeedback; busy: boolean }) {
    const { message, review, action, dismiss } = feedback;
    const dayLabel = (day: string) => format(calendarDate(day), 'EEE, MMM d, yyyy');
    return (
        <div className="shrink-0 border border-line rounded-md bg-background-tertiary p-3 text-sm text-foreground">
            <div role={review ? 'alert' : 'status'}>
                <p>{message}</p>
                {review && (
                    <dl className="mt-1 text-xs text-foreground-muted">
                        <div className="flex flex-wrap gap-x-2">
                            <dt>Requested day</dt>
                            <dd>{dayLabel(review.requestedDay)}</dd>
                        </div>
                        <div className="flex flex-wrap gap-x-2">
                            <dt>Current server day</dt>
                            <dd>{dayLabel(review.serverDay)}{review.isCompleted ? ' · Completed' : ''}</dd>
                        </div>
                    </dl>
                )}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
                {action && (
                    <button type="button" className={`${calendarMoveButton} border border-accent-orange/40 text-accent-orange`}
                        onClick={action.run} disabled={busy}>
                        {action.label}
                    </button>
                )}
                <button type="button" className={`${calendarMoveButton} text-foreground-muted hover:bg-background`}
                    onClick={dismiss} disabled={busy}>
                    Dismiss
                </button>
            </div>
        </div>
    );
}
