'use client';

import {
    LineChart, Line, AreaChart, Area,
    XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer
} from 'recharts';
import { chartAxis, chartGrid } from '@/components/charts/chartTheme';
import { ChartTooltip } from '@/components/charts/ChartTooltip';
import LazyChartWrapper from '@/components/LazyChartWrapper';

const formatAnalyticsValue = (value: string | number) => typeof value === 'number' ? value.toFixed(1) : value;

export interface RunningTrendChartsProps {
    vo2TrendData: Array<{ date?: string; week?: string; vo2: number; vo2Rolling?: number }>;
    shapeTrendData: Array<{ week: string; shape: number }>;
}

export default function RunningTrendCharts({ vo2TrendData, shapeTrendData }: RunningTrendChartsProps) {
    return (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* VO2max Trend */}
            <LazyChartWrapper autoHeight height="20rem">
                <div className="glass-card p-6">
                    <h3 className="text-lg font-semibold text-foreground mb-4">Aerobic Fitness (VO2max) Trend</h3>
                    <div className="h-64">
                        <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={vo2TrendData}>
                                <CartesianGrid {...chartGrid} />
                                <XAxis {...chartAxis} dataKey="date" />
                                <YAxis {...chartAxis} domain={['auto', 'auto']} />
                                <Tooltip content={<ChartTooltip formatter={formatAnalyticsValue} />} />
                                <Line type="monotone" dataKey="vo2Rolling" stroke="var(--positive)" strokeWidth={2} dot={false} isAnimationActive={false} name="Aerobic Fitness (VO2max)" />
                            </LineChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            </LazyChartWrapper>

            {/* Shape Trend */}
            <LazyChartWrapper autoHeight height="20rem">
                <div className="glass-card p-6">
                    <h3 className="text-lg font-semibold text-foreground mb-4">Shape Trend</h3>
                    <div className="h-64">
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={shapeTrendData}>
                                <CartesianGrid {...chartGrid} />
                                <XAxis {...chartAxis} dataKey="week" />
                                <YAxis {...chartAxis} domain={[0, 120]} />
                                <Tooltip content={<ChartTooltip formatter={formatAnalyticsValue} />} />
                                <Area type="monotone" dataKey="shape" stroke="var(--accent-blue)" fill="var(--accent-blue)" fillOpacity={0.08} isAnimationActive={false} name="Shape %" />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            </LazyChartWrapper>
        </div>
    );
}
