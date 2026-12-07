export const SERIES_COLORS = {
    ctl: 'var(--accent-blue)',
    atl: 'var(--accent-orange)',
    tsb: 'var(--accent-green)',
    negativeTsb: 'var(--accent-red)',
    Z1: 'var(--zone-1)',
    Z2: 'var(--zone-2)',
    Z3: 'var(--zone-3)',
    Z4: 'var(--zone-4)',
    Z5: 'var(--zone-5)',
} as const;

export const chartAxis = {
    tick: { fill: 'var(--foreground-muted)', className: 'font-mono tabular-nums' },
    axisLine: false,
    tickLine: false,
    fontSize: 11,
};

export const chartGrid = {
    stroke: 'var(--line)',
    strokeDasharray: '3 3',
    vertical: false,
};

export const chartTooltip = {
    panelClassName: 'rounded-md border border-line bg-[var(--panel-bg)] p-3 text-xs',
    valueClassName: 'font-mono tabular-nums',
    swatchClassName: 'size-2.5 shrink-0 rounded-sm',
    contentStyle: {
        backgroundColor: 'var(--panel-bg)',
        color: 'var(--foreground)',
        border: '1px solid var(--line)',
        borderRadius: '6px',
        fontFamily: 'var(--font-mono)',
        fontVariantNumeric: 'tabular-nums',
        fontSize: '11px',
    },
};
