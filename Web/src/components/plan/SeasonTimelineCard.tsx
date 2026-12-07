import { useId } from 'react';
import { formatUtcDayKey } from '@/lib/health/dates';
import type { SeasonOverview } from '@/lib/plans/season';

const priorityStyles = {
    A: 'border-accent-orange/30 bg-accent-orange/10 text-accent-orange',
    B: 'border-foreground-muted/30 text-foreground',
    C: 'border-line text-foreground-muted',
};

export function SeasonTimelineCard({ season }: { season: SeasonOverview }) {
    const titleId = useId();
    if (!season.events.length) return null;

    return (
        <section aria-labelledby={titleId} className="rounded-xl border border-line bg-background p-4">
            <h2 id={titleId} className="font-semibold">Race Timing</h2>
            <ol className="mt-2 divide-y divide-line">
                {season.events.map(event => (
                    <li key={event.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-sm">
                        <span className={`rounded border px-1.5 font-semibold ${priorityStyles[event.priority]}`}>
                            <span className="sr-only">Priority </span>{event.priority}
                        </span>
                        <span className="font-medium">{event.name}</span>
                        <time dateTime={event.raceDate} className="text-foreground-muted">
                            {formatUtcDayKey(event.raceDate, { month: 'short', day: 'numeric', year: 'numeric' })}
                        </time>
                        {event.daysUntil !== null && (
                            <span className="font-mono tabular-nums text-foreground-muted">
                                {event.daysUntil === 0 ? 'Today' : event.daysUntil > 0
                                    ? `${event.daysUntil}d to go` : `${-event.daysUntil}d ago`}
                            </span>
                        )}
                        <div className="flex flex-wrap gap-2 text-xs text-foreground-muted">
                            <span className="rounded-full border border-line px-2 py-0.5">
                                {event.taperDays}d taper
                            </span>
                            <span className="rounded-full border border-line px-2 py-0.5">
                                {event.recoveryDays}d recovery
                            </span>
                        </div>
                    </li>
                ))}
            </ol>
            {season.conflicts.length > 0 && (
                <div className="mt-2 rounded-lg border border-accent-orange/30 bg-accent-orange/10 p-3 text-sm">
                    <h3 className="font-semibold">Race timing conflicts</h3>
                    <ul className="mt-1 space-y-1">
                        {season.conflicts.map(conflict => (
                            <li key={JSON.stringify([conflict.type, ...conflict.goalIds])}>
                                <span className={conflict.severity === 'critical' ? 'font-semibold text-negative' : 'font-medium'}>
                                    {conflict.severity === 'critical' ? 'Critical' : 'Warning'}
                                </span>
                                {' · '}{conflict.message}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}
