'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Check, MessageSquare, ArrowLeft, Sliders, Clipboard, X } from 'lucide-react';
import { UndoRedoButtons } from '@/app/plan-advanced/[goalId]/components/Toolbar/UndoRedoButtons';
import { ViewModeToggle } from '@/app/plan-advanced/[goalId]/components/Toolbar/ViewModeToggle';
import { ModeToggle } from '@/app/plan-advanced/[goalId]/components/Toolbar/ModeToggle';
import { PlanActionsMenu } from '@/app/plan-advanced/[goalId]/components/Toolbar/PlanActionsMenu';
import { EngineGenerateModal } from './EngineGenerateModal';
import type { PlanCreationMode } from '@/app/plan-advanced/[goalId]/hooks/usePlanMode';
import type { Workout } from './WorkoutDetailPanel';

export interface ToolbarProps {
    goalId: string;
    planName: string;
    returnTo?: string;
    canLeave?: () => boolean;
    mode: PlanCreationMode;
    onModeChange: (_mode: PlanCreationMode) => void;
    onNameChange?: (_name: string) => void;
    onImportCsv?: () => void;
    onImportZwo?: () => void;
    onExportCsv?: () => void;
    viewMode?: 'calendar' | 'analysis';
    onViewModeChange?: (_mode: 'calendar' | 'analysis') => void;
    onToggleChat?: () => void;
    chatOpen?: boolean;
    isPremium?: boolean;
    sport?: string | null;
    raceType?: string | null;
    raceDate?: Date | null;
    currentVdot?: number | null;
    workouts?: Workout[];
    clipboardLabel?: string | null;
    onClearClipboard?: () => void;
}

export function Toolbar({
    goalId,
    planName,
    returnTo = '/',
    canLeave,
    mode,
    onModeChange,
    onNameChange,
    onImportCsv,
    onImportZwo,
    onExportCsv,
    viewMode = 'calendar',
    onViewModeChange,
    onToggleChat,
    chatOpen,
    isPremium,
    sport,
    raceType,
    raceDate,
    currentVdot,
    workouts,
    clipboardLabel,
    onClearClipboard,
}: ToolbarProps) {
    const [isEditingName, setIsEditingName] = useState(false);
    const [editName, setEditName] = useState(planName);
    const [isEngineModalOpen, setIsEngineModalOpen] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const router = useRouter();
    const queryClient = useQueryClient();

    const isCycling = useMemo(() => {
        const nameLower = (planName || '').toLowerCase();
        if (
            sport === 'CYCLING' ||
            nameLower.includes('cycling') ||
            nameLower.includes('bike') ||
            nameLower.includes('mywhoosh') ||
            nameLower.includes('zwift')
        ) {
            return true;
        }
        if (workouts && workouts.length > 0) {
            const bikeCount = workouts.filter((w) => w.sport === 'BIKE' || ['RIDE', 'LONG_RIDE', 'RIDE_INTERVALS'].includes(w.workoutType)).length;
            const runCount = workouts.filter((w) => w.sport === 'RUN' || ['EASY', 'LONG_RUN', 'TEMPO', 'INTERVALS', 'FARTLEK', 'REPETITIONS', 'RECOVERY'].includes(w.workoutType)).length;
            const swimCount = workouts.filter((w) => w.sport === 'SWIM' || ['SWIM', 'OPEN_WATER_SWIM', 'SWIM_DRILL'].includes(w.workoutType)).length;
            if (bikeCount > 0 && runCount === 0 && swimCount === 0) return true;
        }
        return false;
    }, [planName, sport, workouts]);

    const hasStrength = useMemo(() => {
        return workouts?.some((w) => w.workoutType === 'STRENGTH' || w.sport === 'STRENGTH') ?? false;
    }, [workouts]);

    const sportBadgeLabel = useMemo(() => {
        if (isCycling) {
            return hasStrength ? 'Cycling & Strength' : 'Cycling';
        }
        if (sport === 'TRIATHLON' && (raceType === 'CUSTOM_TRI' || !raceType)) {
            const isBikeOnly =
                workouts &&
                workouts.length > 0 &&
                workouts.every((w) =>
                    w.sport === 'BIKE' ||
                    w.sport === 'STRENGTH' ||
                    ['RIDE', 'LONG_RIDE', 'RIDE_INTERVALS', 'STRENGTH', 'REST'].includes(w.workoutType)
                );
            if (isBikeOnly) {
                return hasStrength ? 'Cycling & Strength' : 'Cycling';
            }
        }
        return sport ? (raceType ? `${sport} • ${raceType}` : sport) : (raceType || 'RUN');
    }, [isCycling, hasStrength, sport, raceType, workouts]);

    useEffect(() => {
        setEditName(planName);
    }, [planName]);

    useEffect(() => {
        if (isEditingName) inputRef.current?.focus();
    }, [isEditingName]);

    const handleNameSubmit = () => {
        const trimmed = editName.trim();
        if (trimmed && trimmed !== planName) {
            onNameChange?.(trimmed);
        } else {
            setEditName(planName);
        }
        setIsEditingName(false);
    };

    return (
        <>
            <div className="min-h-14 border-b border-line flex flex-wrap items-center px-3 py-2 gap-2 shrink-0 bg-background-secondary">
                <button
                    type="button"
                    onClick={() => { if (canLeave?.() !== false) router.push(returnTo); }}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-foreground-muted hover:text-foreground hover:bg-background-tertiary transition-colors"
                    title={returnTo === '/' ? 'Back to Dashboard' : 'Back to previous page'}
                >
                    <ArrowLeft className="w-4 h-4" />
                    <span>{returnTo === '/' ? 'Dashboard' : 'Back'}</span>
                </button>

                <div className="w-px h-6 bg-background-tertiary shrink-0" />

                <UndoRedoButtons goalId={goalId} />

                <ModeToggle mode={mode} onModeChange={onModeChange} isPremium={isPremium} />

                {/* Plan Name Center Block */}
                <div className="w-full md:w-auto md:flex-1 flex items-center justify-center min-w-0">
                    {isEditingName ? (
                        <div className="flex items-center gap-1.5">
                            <input
                                ref={inputRef}
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleNameSubmit();
                                    if (e.key === 'Escape') {
                                        setEditName(planName);
                                        setIsEditingName(false);
                                    }
                                }}
                                className="bg-background-secondary border border-foreground/25 rounded-md px-2 py-1 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-foreground-muted max-w-xs"
                                maxLength={100}
                            />
                            <button
                                type="button"
                                onClick={handleNameSubmit}
                                aria-label="Save plan name"
                                className="p-1 rounded hover:bg-background-tertiary text-foreground-secondary hover:text-foreground transition-colors"
                            >
                                <Check className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    ) : (
                        <div className="flex flex-col items-center min-w-0">
                            <button
                                type="button"
                                onClick={() => setIsEditingName(true)}
                                className="flex items-center gap-1.5 group max-w-full"
                            >
                                <h1 className="text-sm font-semibold text-foreground truncate">{planName}</h1>
                                <Pencil className="w-3 h-3 text-foreground-muted group-hover:text-foreground-secondary transition-colors shrink-0" />
                            </button>
                            <span className="text-xs font-mono text-foreground-muted tracking-wider uppercase">
                                {sportBadgeLabel}
                            </span>
                        </div>
                    )}
                </div>

                {/* Engine Generate / Adapt Button */}
                <button
                    type="button"
                    onClick={() => setIsEngineModalOpen(true)}
                    aria-label="Engine Generator"
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-workout-tempo/15 hover:bg-workout-tempo/25 text-workout-tempo border border-workout-tempo/30 transition-colors"
                    title="Generate / Adapt with Engine"
                >
                    <Sliders className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="hidden md:inline">Engine Generator</span>
                </button>

                {clipboardLabel && (
                    <span
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium bg-accent-blue/15 text-accent-blue border border-accent-blue/30"
                        title="Press Ctrl+V to paste (Ctrl+Shift+V to replace a week)"
                    >
                        <Clipboard className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span className="max-w-[140px] truncate">{clipboardLabel}</span>
                        {onClearClipboard && (
                            <button
                                type="button"
                                onClick={onClearClipboard}
                                aria-label="Clear clipboard"
                                className="hover:text-foreground transition-colors"
                            >
                                <X className="w-3 h-3" />
                            </button>
                        )}
                    </span>
                )}

                {onToggleChat && (
                    <button
                        type="button"
                        onClick={onToggleChat}
                        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors border ${
                            chatOpen
                                ? 'bg-accent-orange/15 text-accent-orange border-accent-orange/30'
                                : 'bg-background-tertiary text-foreground-secondary hover:text-foreground border-line'
                        }`}
                    >
                        <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">AI Chat</span>
                    </button>
                )}

                {/* Calendar / Analysis view toggle */}
                <ViewModeToggle
                    value={viewMode}
                    onChange={onViewModeChange ?? (() => {})}
                    isPremium={isPremium}
                />

                <PlanActionsMenu
                    goalId={goalId}
                    planName={planName}
                    onImportCsv={onImportCsv}
                    onImportZwo={onImportZwo}
                    onExportCsv={onExportCsv}
                />
            </div>

            <EngineGenerateModal
                isOpen={isEngineModalOpen}
                onClose={() => setIsEngineModalOpen(false)}
                goalId={goalId}
                initialSport={sport}
                initialRaceType={raceType}
                initialRaceDate={raceDate}
                initialVdot={currentVdot}
                workouts={workouts}
                onSuccess={() => {
                    queryClient.invalidateQueries({ queryKey: ['plan-advanced', goalId] });
                    queryClient.invalidateQueries({ queryKey: ['plan-advanced', goalId, 'planned-fitness'] });
                    queryClient.invalidateQueries({ queryKey: ['goals'] });
                    queryClient.invalidateQueries({ queryKey: ['plan'] });
                }}
            />
        </>
    );
}

export default Toolbar;
