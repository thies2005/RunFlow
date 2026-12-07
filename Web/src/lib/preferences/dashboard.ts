import type { DashboardStatusLayoutMode, PrimaryLoadMetricMode } from '@/components/dashboard/TrainingStatusCard';

export const DASHBOARD_WIDGET_IDS = [
    'schedule',
    'performance_load',
    'plan',
    'training_status',
    'readiness',
    'recent_activities',
] as const;
export type DashboardWidgetId = typeof DASHBOARD_WIDGET_IDS[number];
export const DASHBOARD_DENSITIES = ['standard', 'compact'] as const;
export type DashboardDensity = typeof DASHBOARD_DENSITIES[number];

export type DashboardSportPresetId = 'running' | 'cycling' | 'triathlon';

export interface DashboardSportPreset {
    id: DashboardSportPresetId;
    label: string;
    summary: string;
    layoutMode: DashboardStatusLayoutMode;
    loadMetric: PrimaryLoadMetricMode;
    widgets: Array<{ id: DashboardWidgetId; visible: boolean }>;
}

export const DASHBOARD_SPORT_PRESETS: DashboardSportPreset[] = [
    {
        id: 'running',
        label: 'Running focus',
        summary: 'VDOT, marathon shape, race countdown & run-only load',
        layoutMode: 'CLASSIC_RUN',
        loadMetric: 'TSS',
        widgets: [
            { id: 'schedule', visible: true },
            { id: 'performance_load', visible: true },
            { id: 'plan', visible: true },
            { id: 'training_status', visible: true },
            { id: 'readiness', visible: true },
            { id: 'recent_activities', visible: true },
        ],
    },
    {
        id: 'cycling',
        label: 'Cycling focus',
        summary: 'Active FTP, W/kg, bike PMC curve & cycling TSS',
        layoutMode: 'CYCLING_HERO',
        loadMetric: 'TSS',
        widgets: [
            { id: 'performance_load', visible: true },
            { id: 'training_status', visible: true },
            { id: 'schedule', visible: true },
            { id: 'readiness', visible: true },
            { id: 'recent_activities', visible: true },
            { id: 'plan', visible: false },
        ],
    },
    {
        id: 'triathlon',
        label: 'Triathlon / Hybrid',
        summary: 'Dual Run + Bike status cards, combined PMC & race block',
        layoutMode: 'DUAL_BOXES',
        loadMetric: 'DUAL',
        widgets: [
            { id: 'schedule', visible: true },
            { id: 'plan', visible: true },
            { id: 'training_status', visible: true },
            { id: 'performance_load', visible: true },
            { id: 'readiness', visible: true },
            { id: 'recent_activities', visible: true },
        ],
    },
];

export type DashboardCustomization = {
    version: 1;
    density: DashboardDensity;
    widgets: Array<{ id: DashboardWidgetId; visible: boolean }>;
};

type Widgets = DashboardCustomization['widgets'];
const STORAGE_KEY = 'runflow_dashboard_customization_v1';

function storageKey(accountId?: string | null): string {
    return `${STORAGE_KEY}:${accountId && accountId.trim() ? accountId.trim() : 'guest'}`;
}

export function normalizeDashboardCustomization(value?: unknown): DashboardCustomization {
    const input = value as Partial<DashboardCustomization> | null | undefined;
    const widgets: Widgets = [];
    if (Array.isArray(input?.widgets)) {
        for (const widget of input.widgets) {
            if (DASHBOARD_WIDGET_IDS.includes(widget?.id) && typeof widget.visible === 'boolean'
                && !widgets.some(({ id }) => id === widget.id)) {
                widgets.push({ id: widget.id, visible: widget.visible });
            }
        }
    }

    for (const id of DASHBOARD_WIDGET_IDS) {
        if (!widgets.some((widget) => widget.id === id)) {
            const recentIndex = widgets.findIndex((widget) => widget.id === 'recent_activities');
            if (recentIndex >= 0 && id !== 'recent_activities') {
                widgets.splice(recentIndex, 0, { id, visible: true });
            } else {
                widgets.push({ id, visible: true });
            }
        }
    }
    if (!widgets.some(({ visible }) => visible)) widgets[0].visible = true;

    return { version: 1, density: input?.density === 'compact' ? 'compact' : 'standard', widgets };
}

export function applyDashboardPreset(
    presetId: DashboardSportPresetId,
    density: DashboardDensity = 'standard',
): { customization: DashboardCustomization; layoutMode: DashboardStatusLayoutMode; loadMetric: PrimaryLoadMetricMode } {
    const preset = DASHBOARD_SPORT_PRESETS.find((p) => p.id === presetId) ?? DASHBOARD_SPORT_PRESETS[0];
    return {
        customization: normalizeDashboardCustomization({ version: 1, density, widgets: preset.widgets }),
        layoutMode: preset.layoutMode,
        loadMetric: preset.loadMetric,
    };
}

export function moveWidget(widgets: Widgets, id: DashboardWidgetId, direction: 'up' | 'down'): Widgets {
    const index = widgets.findIndex((widget) => widget.id === id);
    const destination = index + (direction === 'up' ? -1 : 1);
    if (index < 0 || destination < 0 || destination >= widgets.length) return widgets;

    const reordered = [...widgets];
    [reordered[index], reordered[destination]] = [reordered[destination], reordered[index]];
    return reordered;
}

export function toggleWidgetVisibility(widgets: Widgets, id: DashboardWidgetId): Widgets {
    const widget = widgets.find((item) => item.id === id);
    if (!widget || (widget.visible && widgets.filter((item) => item.visible).length === 1)) return widgets;
    return widgets.map((item) => item.id === id ? { ...item, visible: !item.visible } : item);
}

export function readLocalDashboardCustomization(accountId?: string | null): DashboardCustomization {
    try {
        const value = JSON.parse(window.localStorage.getItem(storageKey(accountId)) ?? 'null');
        if (value?.version === 1) return normalizeDashboardCustomization(value);
    } catch {
        // Storage can be unavailable or contain malformed JSON.
    }
    return normalizeDashboardCustomization();
}

export function writeLocalDashboardCustomization(pref: DashboardCustomization, accountId?: string | null): boolean {
    try {
        window.localStorage.setItem(storageKey(accountId), JSON.stringify(pref));
        return true;
    } catch {
        return false;
    }
}
