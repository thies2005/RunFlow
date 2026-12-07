import React from 'react';
import { chartTooltip } from './chartTheme';

type PayloadEntry = { name?: string; value?: number | string; color?: string; stroke?: string; fill?: string; dataKey?: string; unit?: string };

export interface ChartTooltipProps {
    active?: boolean;
    payload?: PayloadEntry[];
    label?: string | number;
    labelFormatter?: (_label: string | number) => React.ReactNode;
    formatter?: (_value: number | string, _name: string) => React.ReactNode | [React.ReactNode, string];
}

export function ChartTooltip({ active, payload, label, labelFormatter, formatter }: ChartTooltipProps) {
    if (active && payload && payload.length) {
        return (
            <div className={chartTooltip.panelClassName}>
                {label !== undefined && (
                    <p className="text-foreground-muted text-sm mb-2">
                        {labelFormatter ? labelFormatter(label) : label}
                    </p>
                )}
                <div className="space-y-1">
                    {payload.map((entry: PayloadEntry, index: number) => {
                        let val: React.ReactNode = entry.value;
                        let name: string | undefined = entry.name;

                        if (formatter) {
                            const formatted = formatter(entry.value ?? '', name ?? '');
                            if (Array.isArray(formatted)) {
                                val = formatted[0];
                                name = formatted[1] || name;
                            } else {
                                val = formatted;
                            }
                        }

                        const isNegativeTsb = entry.dataKey === 'tsb' && typeof entry.value === 'number' && entry.value < 0;

                        return (
                            <div key={index} className="flex items-center gap-2">
                                <span
                                    aria-hidden="true"
                                    className={chartTooltip.swatchClassName}
                                    style={{
                                        backgroundColor: entry.color || entry.fill || entry.stroke || 'var(--foreground-muted)',
                                    }}
                                />
                                <span className="mr-auto text-foreground-muted">{name}:</span>
                                <span className={`${isNegativeTsb ? 'text-negative' : 'text-foreground'} font-medium ${chartTooltip.valueClassName}`}>
                                    {val}{entry.unit || ''}
                                </span>
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    }
    return null;
}
