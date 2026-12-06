'use client';

import { useEffect, useId, useRef } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import {
    DASHBOARD_DENSITIES,
    moveWidget,
    normalizeDashboardCustomization,
    toggleWidgetVisibility,
    type DashboardCustomization,
    type DashboardWidgetId,
} from '@/lib/preferences/dashboard';

const widgetNames: Record<DashboardWidgetId, string> = {
    schedule: 'Workout Schedule',
    plan: 'Training Plan',
    training_status: 'Training Status',
    recent_activities: 'Recent Activities',
};

export type DashboardSaveStatus = 'saved' | 'saving' | 'failed';

interface CustomizeDashboardDrawerProps {
    customization: DashboardCustomization;
    saveStatus: DashboardSaveStatus;
    onChange: (_customization: DashboardCustomization) => void;
    onClose: () => void;
    onRetry: () => void;
}

const buttonClass = 'min-h-11 rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-hover disabled:opacity-40';
const iconButtonClass = `${buttonClass} inline-flex min-w-11 items-center justify-center px-0`;

export default function CustomizeDashboardDrawer({
    customization, saveStatus, onChange, onClose, onRetry,
}: CustomizeDashboardDrawerProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const densityName = useId();

    useEffect(() => {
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
            <div className="flex min-h-full flex-col gap-6 p-4 sm:p-6">
                <header className="flex items-center justify-between gap-3 border-b border-line pb-3">
                    <h2 id={titleId} className="text-xl font-semibold">Customize dashboard</h2>
                    <button type="button" aria-label="Close customization" onClick={onClose} className={iconButtonClass}>
                        <X size={18} aria-hidden="true" />
                    </button>
                </header>

                <fieldset>
                    <legend className="mb-2 text-sm font-semibold">Density</legend>
                    <div className="flex rounded-md border border-line p-1">
                        {DASHBOARD_DENSITIES.map((density) => (
                            <label key={density} className="flex-1 cursor-pointer">
                                <input
                                    type="radio"
                                    name={densityName}
                                    className="peer sr-only"
                                    checked={customization.density === density}
                                    onChange={() => onChange({ ...customization, density })}
                                />
                                <span className="flex min-h-11 items-center justify-center rounded px-3 text-sm font-medium capitalize peer-checked:bg-surface-hover peer-checked:font-bold peer-focus-visible:outline-2">
                                    {density === 'standard' ? 'Standard' : 'Compact'}
                                </span>
                            </label>
                        ))}
                    </div>
                </fieldset>

                <div>
                    <h3 className="mb-2 text-sm font-semibold">Widgets</h3>
                    <ol className="divide-y divide-line rounded-md border border-line">
                        {customization.widgets.map(({ id, visible }, index) => (
                            <li key={id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                                <span className="text-sm font-medium">{widgetNames[id]}</span>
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
                                        <ArrowUp size={16} aria-hidden="true" />
                                    </button>
                                    <button
                                        type="button"
                                        aria-label={`Move ${widgetNames[id]} down`}
                                        disabled={index === customization.widgets.length - 1}
                                        onClick={() => onChange({ ...customization, widgets: moveWidget(customization.widgets, id, 'down') })}
                                        className={iconButtonClass}
                                    >
                                        <ArrowDown size={16} aria-hidden="true" />
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ol>
                </div>

                <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
                    <button type="button" onClick={() => onChange(normalizeDashboardCustomization())} className={buttonClass}>
                        Restore defaults
                    </button>
                    <div role="status" className="text-sm text-foreground-muted">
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
