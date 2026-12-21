'use client';

import { formatDistanceWithUnit, useUnits } from '@/lib/units';
import { interpretTsb } from '@/lib/metrics/fitness';

interface SummaryStatsProps {
    period: {
        tss: number;
        plannedTss: number;
        runDistance?: number;
        bikeDistance?: number;
        bikeDuration?: number;
    };
    fitness?: { ctl: number; atl: number; tsb: number };
}

export function SummaryStats({ period, fitness }: SummaryStatsProps) {
    const { useImperial } = useUnits();
    const { plannedTss, tss: actualTss } = period;
    const loadPct = plannedTss > 0 ? Math.round((actualTss / plannedTss) * 100) : null;
    const isFresh = fitness != null && fitness.tsb >= 0;
    const tsbInterpretation = fitness != null ? interpretTsb(fitness.tsb) : null;
    const tsbStatusLabel: Record<string, string> = {
        peaked: 'Peaked',
        fresh: 'Fresh',
        neutral: 'Optimal',
        fatigued: 'Fatigued',
        very_fatigued: 'Very fatigued',
    };

    const cells = [
        {
            label: 'Recorded / planned TSS',
            value: `${actualTss.toFixed(0)} / ${plannedTss.toFixed(0)}`,
            detail: loadPct == null ? 'No planned load' : `${loadPct}% of planned load`,
        },
        {
            label: 'Period volume',
            value: `Run ${formatDistanceWithUnit(period.runDistance ?? 0, useImperial, 1)}`,
            detail: `Bike ${((period.bikeDuration ?? 0) / 3600).toFixed(1)}h`,
        },
        {
            label: 'Fitness & fatigue',
            value: fitness ? `CTL ${fitness.ctl} · ATL ${fitness.atl}` : '—',
        },
        {
            label: 'Form (TSB)',
            value: fitness ? `${isFresh ? '+' : ''}${fitness.tsb}` : '—',
            detail: tsbInterpretation ? (tsbStatusLabel[tsbInterpretation.status] ?? 'Fatigued') : undefined,
            color: fitness ? (isFresh ? 'text-positive' : 'text-negative') : undefined,
        },
    ];

    return (
        <section aria-label="Calendar summary" className="alpine-kpi-strip grid grid-cols-2 lg:grid-cols-4 lg:divide-x divide-line overflow-hidden shrink-0">
            {cells.map(({ label, value, detail, color }) => (
                <div key={label} className="min-w-0 px-4 py-3 even:border-l [&:nth-child(n+3)]:border-t lg:even:border-l-0 lg:[&:nth-child(n+3)]:border-t-0 border-line">
                    <div className="text-xs text-foreground-muted">{label}</div>
                    <div className={`mt-1 text-sm font-semibold font-mono tabular-nums ${color ?? 'text-foreground'}`}>{value}</div>
                    {detail && <div className="mt-1 text-xs text-foreground-muted">{detail}</div>}
                </div>
            ))}
        </section>
    );
}
