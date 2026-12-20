'use client';

import { useLayoutEffect, useId, useRef } from 'react';
import { ArrowDown, ArrowUp, X, Activity, Bike, Layers } from 'lucide-react';
import {
    DASHBOARD_DENSITIES,
    DASHBOARD_SPORT_PRESETS,
    moveWidget,
    normalizeDashboardCustomization,
    toggleWidgetVisibility,
    type DashboardCustomization,
    type DashboardSportPresetId,
    type DashboardWidgetId,
} from '@/lib/preferences/dashboard';
import {
    DASHBOARD_LAYOUT_MODE_OPTIONS,
    type DashboardStatusLayoutMode,
    type PrimaryLoadMetricMode,
} from './TrainingStatusCard';

const widgetNames: Record<DashboardWidgetId, string> = {
    schedule: 'Workout schedule',
    performance_load: 'Performance load (PMC)',
    plan: 'Training plan',
    training_status: 'Training status',
    readiness: 'Readiness & physiology',
    recent_activities: 'Recent activities',
};

const LOAD_METRIC_OPTIONS: Array<{ id: PrimaryLoadMetricMode; label: string }> = [
    { id: 'TSS', label: 'TSS' },
    { id: 'DUAL', label: 'Dual (TSS + TRIMP)' },
    { id: 'TRIMP', label: 'TRIMP' },
];

export type DashboardSaveStatus = 'saved' | 'saving' | 'failed';

interface CustomizeDashboardDrawerProps {
    customization: DashboardCustomization;
    saveStatus: DashboardSaveStatus;
    onChange: (_customization: DashboardCustomization) => void;
    onClose: () => void;
    onRetry: () => void;
    layoutMode?: DashboardStatusLayoutMode;
    onLayoutModeChange?: (_mode: DashboardStatusLayoutMode) => void;
    loadMetric?: PrimaryLoadMetricMode;
    onLoadMetricChange?: (_metric: PrimaryLoadMetricMode) => void;
    onApplyPreset?: (_presetId: DashboardSportPresetId) => void;
}

const buttonClass = 'min-h-10 rounded-md border border-line bg-surface px-3 text-xs sm:text-sm font-medium text-foreground hover:bg-surface-hover hover:border-line-strong disabled:opacity-40 transition-colors cursor-pointer';
const iconButtonClass = `${buttonClass} inline-flex min-w-10 items-center justify-center px-0`;

function presetIcon(id: DashboardSportPresetId) {
    if (id === 'cycling') return <Bike className="w-4 h-4 text-accent-blue shrink-0" aria-hidden="true" />;
    if (id === 'triathlon') return <Layers className="w-4 h-4 text-[var(--accent-cobalt)] shrink-0" aria-hidden="true" />;
    return <Activity className="w-4 h-4 text-[var(--accent-cobalt)] shrink-0" aria-hidden="true" />;
}

export default function CustomizeDashboardDrawer({
    customization,
    saveStatus,
    onChange,
    onClose,
    onRetry,
    layoutMode,
    onLayoutModeChange,
    loadMetric,
    onLoadMetricChange,
    onApplyPreset,
}: CustomizeDashboardDrawerProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const densityName = useId();
    const layoutName = useId();
    const metricName = useId();

    // Close before React detaches the dialog so the browser can restore focus.
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        dialog.showModal();
        return () => dialog.close();
    }, []);

    const visibleCount = customization.widgets.filter(({ visible }) => visible).length;

    return (
        <dialog
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onCancel={(event) => {
                event.preventDefault();
                onClose();
            }}
            onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
            className="dashboard-customize-drawer fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-md overflow-y-auto overscroll-contain border-l border-line bg-background text-foreground backdrop:bg-black/50"
        >
            <div className="flex min-h-full flex-col gap-5 p-4 sm:p-6">
                <header className="flex items-center justify-between gap-3 border-b border-line pb-3">
                    <div>
                        <h2 id={titleId} className="text-lg font-semibold tracking-tight">Customize dashboard</h2>
                        <p className="text-xs text-foreground-muted mt-0.5">Tailor sport focus, layout mode, and active widgets.</p>
                    </div>
                    <button type="button" aria-label="Close customization" onClick={onClose} className={iconButtonClass}>
                        <X size={18} aria-hidden="true" />
                    </button>
                </header>

                {/* Sport Focus Presets */}
                {onApplyPreset && (
                    <section aria-label="Sport focus presets">
                        <h3 className="mb-2 text-xs font-semibold text-foreground-secondary">Sport focus presets</h3>
                        <div className="grid grid-cols-1 gap-2">
                            {DASHBOARD_SPORT_PRESETS.map((preset) => {
                                const widgetsMatch = preset.widgets.every(
                                    (pw) => customization.widgets.find((w) => w.id === pw.id)?.visible === pw.visible
                                );
                                const isActive = layoutMode === preset.layoutMode
                                    && loadMetric === preset.loadMetric
                                    && widgetsMatch;
                                return (
                                    <button
                                        key={preset.id}
                                        type="button"
                                        onClick={() => onApplyPreset(preset.id)}
                                        className={`w-full text-left rounded-md border p-3 transition-colors cursor-pointer ${
                                            isActive
                                                ? 'border-[var(--accent-cobalt)] bg-[var(--accent-cobalt-soft)]'
                                                : 'border-line bg-surface hover:bg-surface-hover hover:border-line-strong'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                                                {presetIcon(preset.id)}
                                                {preset.label}
                                            </span>
                                            {isActive && (
                                                <span className="text-[11px] font-mono text-[var(--accent-cobalt)] font-semibold">
                                                    Active
                                                </span>
                                            )}
                                        </div>
                                        <p className="mt-1 text-xs text-foreground-muted pl-6">
                                            {preset.summary}
                                        </p>
                                    </button>
                                );
                            })}
                        </div>
                    </section>
                )}

                {/* Training Status Sport Mode */}
                {layoutMode && onLayoutModeChange && (
                    <fieldset>
                        <legend className="mb-2 text-xs font-semibold text-foreground-secondary">Training status layout</legend>
                        <div className="grid grid-cols-2 gap-1.5">
                            {DASHBOARD_LAYOUT_MODE_OPTIONS.map((opt) => (
                                <label key={opt.id} className="cursor-pointer">
                                    <input
                                        type="radio"
                                        name={layoutName}
                                        className="peer sr-only"
                                        checked={layoutMode === opt.id}
                                        onChange={() => onLayoutModeChange(opt.id)}
                                    />
                                    <span className="flex min-h-10 items-center justify-center rounded-md border border-line bg-surface px-2.5 text-xs font-medium text-foreground-secondary transition-colors peer-checked:border-[var(--accent-cobalt)] peer-checked:bg-[var(--accent-cobalt-soft)] peer-checked:text-foreground peer-checked:font-semibold peer-focus-visible:outline-2">
                                        {opt.badge}
                                    </span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                )}

                {/* Primary Load Metric */}
                {loadMetric && onLoadMetricChange && (
                    <fieldset>
                        <legend className="mb-2 text-xs font-semibold text-foreground-secondary">Primary load metric</legend>
                        <div className="flex rounded-md border border-line bg-surface p-1 gap-1">
                            {LOAD_METRIC_OPTIONS.map((opt) => (
                                <label key={opt.id} className="flex-1 cursor-pointer">
                                    <input
                                        type="radio"
                                        name={metricName}
                                        className="peer sr-only"
                                        checked={loadMetric === opt.id}
                                        onChange={() => onLoadMetricChange(opt.id)}
                                    />
                                    <span className="flex min-h-9 items-center justify-center text-center rounded px-2 text-xs font-medium text-foreground-secondary transition-colors peer-checked:bg-[var(--accent-cobalt-soft)] peer-checked:text-foreground peer-checked:font-semibold peer-focus-visible:outline-2">
                                        {opt.label}
                                    </span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                )}

                {/* Density */}
                <fieldset>
                    <legend className="mb-2 text-xs font-semibold text-foreground-secondary">Density</legend>
                    <div className="flex rounded-md border border-line bg-surface p-1 gap-1">
                        {DASHBOARD_DENSITIES.map((density) => (
                            <label key={density} className="flex-1 cursor-pointer">
                                <input
                                    type="radio"
                                    name={densityName}
                                    className="peer sr-only"
                                    checked={customization.density === density}
                                    onChange={() => onChange({ ...customization, density })}
                                />
                                <span className="flex min-h-10 items-center justify-center rounded px-3 text-sm font-medium capitalize text-foreground-secondary peer-checked:bg-[var(--accent-cobalt-soft)] peer-checked:text-foreground peer-checked:font-semibold peer-focus-visible:outline-2">
                                    {density === 'standard' ? 'Standard' : 'Compact'}
                                </span>
                            </label>
                        ))}
                    </div>
                </fieldset>

                {/* Widget visibility & order */}
                <div>
                    <h3 className="mb-2 text-xs font-semibold text-foreground-secondary">Widgets &amp; order</h3>
                    <ol className="divide-y divide-line rounded-md border border-line bg-surface">
                        {customization.widgets.map(({ id, visible }, index) => (
                            <li key={id} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                                <span className={`text-sm font-medium ${visible ? 'text-foreground' : 'text-foreground-muted line-through'}`}>
                                    {widgetNames[id]}
                                </span>
                                <div className="flex items-center gap-1">
                                    <button
                                        type="button"
                                        aria-label={`${visible ? 'Hide' : 'Show'} ${widgetNames[id]}`}
                                        disabled={visible && visibleCount === 1}
                                        onClick={() => onChange({ ...customization, widgets: toggleWidgetVisibility(customization.widgets, id) })}
                                        className={buttonClass}
                                    >
                                        {visible ? 'Hide' : 'Show'}
                                    </button>
                                    <button
                                        type="button"
                                        aria-label={`Move ${widgetNames[id]} up`}
                                        disabled={index === 0}
                                        onClick={() => onChange({ ...customization, widgets: moveWidget(customization.widgets, id, 'up') })}
                                        className={iconButtonClass}
                                    >
                                        <ArrowUp size={15} aria-hidden="true" />
                                    </button>
                                    <button
                                        type="button"
                                        aria-label={`Move ${widgetNames[id]} down`}
                                        disabled={index === customization.widgets.length - 1}
                                        onClick={() => onChange({ ...customization, widgets: moveWidget(customization.widgets, id, 'down') })}
                                        className={iconButtonClass}
                                    >
                                        <ArrowDown size={15} aria-hidden="true" />
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ol>
                </div>

                <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
                    <button
                        type="button"
                        onClick={() => {
                            onChange(normalizeDashboardCustomization());
                            onLayoutModeChange?.('COMBINED_STRIP');
                            onLoadMetricChange?.('TSS');
                        }}
                        className={buttonClass}
                    >
                        Restore defaults
                    </button>
                    <div role="status" className="text-xs font-mono text-foreground-muted">
                        {saveStatus === 'saving' && 'Saving...'}
                        {saveStatus === 'saved' && 'Saved'}
                        {saveStatus === 'failed' && (
                            <button type="button" onClick={onRetry} className={`${buttonClass} text-negative`}>
                                Save failed — Retry
                            </button>
                        )}
                    </div>
                </footer>
            </div>
        </dialog>
    );
}
