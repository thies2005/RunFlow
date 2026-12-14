'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Calendar as CalendarIcon, Activity as ActivityIcon, AlertCircle } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import {
    BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer
} from 'recharts';
import { format, subDays } from 'date-fns';

type TimeRange = '1W' | '1M' | '6M' | '1Y' | 'ALL';

interface SupplementStatsModalProps {
    isOpen: boolean;
    onClose: () => void;
    targetId: string | null; // Can be supplementId or stackId
    targetType: 'supplement' | 'stack' | null;
    targetName: string;
}

const RANGES: TimeRange[] = ['1W', '1M', '6M', '1Y', 'ALL'];

export function SupplementStatsModal({ isOpen, onClose, targetId, targetType, targetName }: SupplementStatsModalProps) {
    const [timeRange, setTimeRange] = useState<TimeRange>('1M');

    const { data: statsData, isLoading, isError: statsError } = useQuery({
        queryKey: ['supplement-stats', targetId, targetType, timeRange],
        queryFn: async () => {
            if (!targetId || !targetType) return null;
            const paramName = targetType === 'stack' ? 'stackId' : 'supplementId';
            const res = await fetch(`/api/health/supplements/stats?${paramName}=${targetId}&range=${timeRange}`);
            if (!res.ok) throw new Error('Failed to fetch stats');
            return res.json();
        },
        enabled: isOpen && !!targetId && !!targetType,
    });

    // Process data for charts
    const rawLogs = statsData?.logs || [];

    // Generate full date range for chart
    const generateChartData = () => {
        const today = new Date();
        const data = [];
        let daysToGenerate = 30;

        switch (timeRange) {
            case '1W': daysToGenerate = 7; break;
            case '1M': daysToGenerate = 30; break;
            case '6M': daysToGenerate = 180; break;
            case '1Y': daysToGenerate = 365; break;
            case 'ALL': daysToGenerate = 365; break; // Clamp to 1Y for now if ALL is passed but not fully supported by history
        }

        for (let i = daysToGenerate - 1; i >= 0; i--) {
            const date = subDays(today, i);
            const dateStr = format(date, 'yyyy-MM-dd');
            const logFound = rawLogs.find((l: any) => l.dateStr === dateStr);

            data.push({
                dateStr,
                date: date,
                takenValue: logFound ? 1 : 0,
            });
        }
        return data;
    };

    const chartData = generateChartData();

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={
                <span className="block">
                    <span className="flex items-center gap-2">
                        <ActivityIcon className="w-5 h-5 text-accent-blue" />
                        Statistics
                    </span>
                    <span className="block text-xs font-normal text-foreground-muted mt-0.5">{targetName}</span>
                </span>
            }
            maxWidth="2xl"
        >
            <div className="flex flex-col max-h-[75vh] overflow-hidden">
                {/* Body */}
                <div className="overflow-y-auto flex-1 space-y-6 pr-1">
                    {statsError && (
                        <div role="alert" className="flex items-start gap-2 rounded-md border border-negative/30 bg-negative/10 p-3 text-xs text-negative">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                            <span>Failed to load supplement statistics.</span>
                        </div>
                    )}
                    {/* Time Range Selector */}
                    <div className="flex bg-background-tertiary p-1 rounded-md border border-line shrink-0 w-full sm:w-auto self-start sm:self-end">
                        {RANGES.map(range => (
                            <button
                                key={range}
                                type="button"
                                aria-pressed={timeRange === range}
                                onClick={() => setTimeRange(range)}
                                className={`flex-1 sm:flex-none px-4 py-1.5 text-xs font-semibold rounded-sm transition-colors ${timeRange === range
                                    ? 'bg-glass-bg text-foreground'
                                    : 'text-foreground-muted hover:text-foreground-muted'
                                    }`}
                            >
                                {range}
                            </button>
                        ))}
                    </div>

                    {isLoading ? (
                        <div className="flex justify-center py-8">
                            <div className="w-8 h-8 rounded-full border-2 border-accent-blue/30 border-t-accent-blue animate-spin" />
                        </div>
                    ) : (
                        <>
                            {/* Hero Stat */}
                            <div className="bg-background-tertiary border border-line rounded-md p-5 flex flex-col items-center justify-center text-center">
                                <span className="text-4xl font-semibold font-mono tabular-nums text-foreground mb-1">
                                    {statsData?.successRate || 0}<span className="text-xl text-accent-blue">%</span>
                                </span>
                                <span className="text-xs font-semibold text-foreground-muted">{timeRange} Adherence</span>
                            </div>

                            {/* Chart Map */}
                            <div className="flex-1 w-full relative min-h-[200px]">
                                <h3 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-1.5">
                                    <CalendarIcon className="w-4 h-4 text-foreground-muted" /> History Map
                                </h3>
                                <div className="h-[200px] w-full">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                                            <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                                            <XAxis
                                                dataKey="dateStr"
                                                stroke="var(--foreground-muted)"
                                                fontSize={10}
                                                tickLine={false}
                                                minTickGap={timeRange === '1M' ? 5 : 20}
                                                tickFormatter={(val) => {
                                                    const date = new Date(val);
                                                    if (timeRange === '1W' || timeRange === '1M') {
                                                        return format(date, 'MMM d');
                                                    }
                                                    return format(date, 'MMM yy');
                                                }}
                                            />
                                            <YAxis hide domain={[0, 1]} />
                                            <Tooltip
                                                contentStyle={{ background: 'var(--panel-bg)', border: '1px solid var(--line)', borderRadius: '6px' }}
                                                labelStyle={{ color: 'var(--foreground)' }}
                                                itemStyle={{ color: 'var(--foreground)' }}
                                                cursor={{ fill: 'rgba(127,127,127,0.1)' }}
                                                labelFormatter={(val) => format(new Date(val), 'EEEE, MMM d, yyyy')}
                                                formatter={(value) => [value === 1 ? 'Taken' : 'Missed', 'Status']}
                                            />
                                            <Bar
                                                dataKey="takenValue"
                                                name="Status"
                                                fill="var(--positive)"
                                                radius={[2, 2, 0, 0]}
                                                isAnimationActive={false}
                                            />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                                <div className="flex items-center gap-4 mt-3 text-xs text-foreground-muted justify-end">
                                    <div className="flex items-center gap-1.5">
                                        <div className="w-3 h-3 rounded bg-background-tertiary border border-line" /> Missed
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        <div className="w-3 h-3 rounded bg-positive" /> Taken
                                    </div>
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </Modal>
    );
}
