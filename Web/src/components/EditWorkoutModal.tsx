'use client';

import { useState, useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { AlertCircle, CalendarDays, Clock, Layers, Link2, Route, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import ActivityPicker from './ActivityPicker';
import { StructuredWorkoutEditor } from './Editor/StructuredWorkoutEditor';
import { Modal } from '@/components/ui/Modal';
import useConfirmAction from '@/hooks/useConfirmAction';
import type { Workout } from '@/lib/types';
import type { StructuredWorkoutV2 } from '@/lib/plans/structured';

interface EditWorkoutModalProps {
    isOpen: boolean;
    onClose: () => void;
    workout?: Workout | null;
    goalId?: string;
    defaultDate?: Date;
    initialComplete?: boolean;
}

const WORKOUT_TYPES = [
    { value: 'EASY', label: 'Easy Run' },
    { value: 'LONG_RUN', label: 'Long Run' },
    { value: 'TEMPO', label: 'Tempo / Threshold' },
    { value: 'INTERVALS', label: 'Intervals' },
    { value: 'FARTLEK', label: 'Fartlek' },
    { value: 'REPETITIONS', label: 'Repetitions' },
    { value: 'RECOVERY', label: 'Recovery Run' },
    { value: 'RACE', label: 'Race' },
    { value: 'REST', label: 'Rest Day' },
    { value: 'RIDE', label: 'Bike Ride' },
    { value: 'LONG_RIDE', label: 'Long Ride' },
    { value: 'RIDE_INTERVALS', label: 'Bike Intervals' },
    { value: 'BRICK', label: 'Brick' },
    { value: 'SWIM', label: 'Endurance Swim' },
    { value: 'SWIM_DRILL', label: 'Swim Drill' },
    { value: 'OPEN_WATER_SWIM', label: 'Open Water Swim' },
    { value: 'TRANSITION_PRACTICE', label: 'Transition Practice' },
    { value: 'STRENGTH', label: 'Strength' },
    { value: 'CROSS_TRAIN', label: 'Cross Training' },
    { value: 'OTHER', label: 'Other' },
];

const SWIM_TYPES = new Set(['SWIM', 'SWIM_DRILL', 'OPEN_WATER_SWIM']);
const TIME_FIRST_TYPES = new Set(['RIDE', 'LONG_RIDE', 'RIDE_INTERVALS', 'BRICK', 'STRENGTH', 'CROSS_TRAIN', 'TRANSITION_PRACTICE']);

function toInputDate(value?: string | Date): string {
    const d = value ? new Date(value) : new Date();
    if (Number.isNaN(d.getTime())) return '';
    const year = d.getFullYear();
    const month = `${d.getMonth() + 1}`.padStart(2, '0');
    const day = `${d.getDate()}`.padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function readNumber(value: string): number {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function getDisplayActivityTitle(activity: { name?: string | null; startDate?: string | Date; type?: string | null }): string {
    if (activity.name && activity.name.trim().length > 0) {
        return activity.name.trim();
    }
    const d = activity.startDate ? new Date(activity.startDate) : new Date();
    const typeLabel = (activity.type || 'Activity').replace(/_/g, ' ');
    return `${format(d, 'EEE')} ${typeLabel}`;
}

export default function EditWorkoutModal({ isOpen, onClose, workout, goalId, defaultDate, initialComplete }: EditWorkoutModalProps) {
    const queryClient = useQueryClient();
    const { confirm, ConfirmDialog } = useConfirmAction();
    const initialCompleteRef = useRef(initialComplete);

    useEffect(() => {
        initialCompleteRef.current = initialComplete;
    }, [initialComplete]);

    const [type, setType] = useState('EASY');
    const [description, setDescription] = useState('');
    const [date, setDate] = useState('');
    const [distanceKm, setDistanceKm] = useState('0');
    const [distanceM, setDistanceM] = useState('0');
    const [durationMin, setDurationMin] = useState('0');
    const [isCompleted, setIsCompleted] = useState(false);
    const [linkedActivityId, setLinkedActivityId] = useState<string | null>(null);
    const [wasCompleted, setWasCompleted] = useState(false);
    const [activeTab, setActiveTab] = useState<'basic' | 'intervals'>('basic');
    const [structuredSteps, setStructuredSteps] = useState<StructuredWorkoutV2 | null>(null);
    const [structuredDirty, setStructuredDirty] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const isSwim = SWIM_TYPES.has(type);
    const isTimeFirst = TIME_FIRST_TYPES.has(type);

    useEffect(() => {
        if (!isOpen) return;
        setError(null);

        if (workout) {
            setType(workout.workoutType);
            setDescription(workout.description || '');
            setDate(toInputDate(workout.scheduledDate));
            if (SWIM_TYPES.has(workout.workoutType)) {
                setDistanceM(`${workout.targetDistance ?? 0}`);
                setDistanceKm('0');
            } else {
                setDistanceKm(`${((workout.targetDistance ?? 0) / 1000).toFixed(1)}`);
                setDistanceM('0');
            }
            setDurationMin(`${Math.round((workout.targetDuration ?? 0) / 60)}`);
            setIsCompleted(Boolean(initialCompleteRef.current || workout.isCompleted));
            setWasCompleted(Boolean(workout.isCompleted));
            setLinkedActivityId(workout.linkedActivityId || null);
            setStructuredSteps(((workout as unknown as { structuredSteps?: StructuredWorkoutV2 | null }).structuredSteps) ?? null);
            setStructuredDirty(false);
            setActiveTab('basic');
        } else if (defaultDate) {
            setType('EASY');
            setDescription('Easy Run');
            setDate(toInputDate(defaultDate));
            setDistanceKm('5.0');
            setDistanceM('1500');
            setDurationMin('30');
            setIsCompleted(false);
            setWasCompleted(false);
            setLinkedActivityId(null);
            setStructuredSteps(null);
            setStructuredDirty(false);
            setActiveTab('basic');
        }
    }, [isOpen, workout, defaultDate]);

    const saveMutation = useMutation({
        mutationFn: async () => {
            setError(null);
            if (!date) throw new Error('Choose a workout date.');
            if (!description.trim()) throw new Error('Add a workout description.');

            const targetDistance = isSwim
                ? Math.max(0, Math.round(readNumber(distanceM)))
                : Math.max(0, Math.round(readNumber(distanceKm) * 1000));
            const targetDuration = Math.max(0, Math.round(readNumber(durationMin) * 60));

            const payload: Record<string, unknown> = {
                workoutType: type,
                description: description.trim(),
                scheduledDate: date,
                targetDistance,
                targetDuration,
                isCompleted,
                linkedActivityId: isCompleted ? linkedActivityId : null,
            };
            if (structuredDirty && structuredSteps && type !== 'REST') {
                payload.structuredSteps = structuredSteps;
            }

            const useAdvancedRoute = Boolean(goalId);
            const url = useAdvancedRoute
                ? workout
                    ? `/api/plan-advanced/${goalId}/workouts/${workout.id}`
                    : `/api/plan-advanced/${goalId}/workouts`
                : workout
                    ? `/api/workouts/${workout.id}`
                    : '/api/workouts';
            const method = workout ? 'PATCH' : 'POST';
            const body = useAdvancedRoute ? payload : { ...payload, goalId };

            const res = await fetch(url, {
                method,
                body: JSON.stringify(body),
                headers: { 'Content-Type': 'application/json' },
            });

            if (!res.ok) {
                const data = await res.json().catch(() => null);
                throw new Error(data?.error || 'Failed to save workout.');
            }
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['plan'] });
            if (goalId) queryClient.invalidateQueries({ queryKey: ['plan-advanced', goalId] });
            queryClient.invalidateQueries({ queryKey: ['goals'] });
            queryClient.invalidateQueries({ queryKey: ['recent-activities'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard-data'] });
            queryClient.invalidateQueries({ queryKey: ['activities'] });
            onClose();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : 'Failed to save workout.');
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async () => {
            if (!workout) return;
            setError(null);
            const url = goalId
                ? `/api/plan-advanced/${goalId}/workouts/${workout.id}`
                : `/api/workouts/${workout.id}`;
            const res = await fetch(url, { method: 'DELETE' });
            if (!res.ok) {
                const data = await res.json().catch(() => null);
                throw new Error(data?.error || 'Failed to delete workout.');
            }
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['plan'] });
            if (goalId) queryClient.invalidateQueries({ queryKey: ['plan-advanced', goalId] });
            queryClient.invalidateQueries({ queryKey: ['goals'] });
            onClose();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : 'Failed to delete workout.');
        },
    });

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={workout ? 'Edit Workout' : 'Add Workout'}
            maxWidth={activeTab === 'intervals' ? '2xl' : 'lg'}
        >
            <div className="space-y-5">
                {type !== 'REST' && (
                    <div className="flex gap-1 rounded-lg border border-line bg-surface p-1">
                        <button
                            type="button"
                            onClick={() => setActiveTab('basic')}
                            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                                activeTab === 'basic'
                                    ? 'bg-accent-orange text-white shadow-sm'
                                    : 'text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                            Details
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab('intervals')}
                            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                                activeTab === 'intervals'
                                    ? 'bg-accent-orange text-white shadow-sm'
                                    : 'text-foreground-muted hover:text-foreground'
                            }`}
                        >
                            <Layers className="h-3.5 w-3.5" />
                            Intervals (Structured)
                        </button>
                    </div>
                )}
                {error && (
                    <div className="flex items-center gap-2 rounded-md border border-negative/20 bg-negative/10 px-3 py-2 text-sm text-negative">
                        <AlertCircle className="h-4 w-4 shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                {activeTab === 'intervals' && type !== 'REST' ? (
                    <div className="max-h-[60vh] overflow-y-auto pr-1">
                        <StructuredWorkoutEditor
                            value={structuredSteps}
                            workoutType={type}
                            targetDistance={isSwim ? readNumber(distanceM) : Math.round(readNumber(distanceKm) * 1000)}
                            targetDuration={Math.round(readNumber(durationMin) * 60)}
                            onChange={(next) => {
                                setStructuredSteps(next);
                                setStructuredDirty(true);
                            }}
                            onSummaryChange={(summary) => {
                                if (summary.targetDuration > 0) {
                                    setDurationMin(`${Math.round(summary.targetDuration / 60)}`);
                                }
                                if (summary.targetDistance > 0) {
                                    if (isSwim) {
                                        setDistanceM(`${Math.round(summary.targetDistance)}`);
                                    } else {
                                        setDistanceKm(`${(summary.targetDistance / 1000).toFixed(1)}`);
                                    }
                                }
                            }}
                        />
                    </div>
                ) : (
                <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="space-y-1.5">
                        <span className="text-xs font-medium text-foreground-muted">Workout Type</span>
                        <select
                            id="workout-type"
                            value={type}
                            onChange={(e) => setType(e.target.value)}
                            className="w-full rounded-md border border-line bg-surface px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent-orange"
                        >
                            {WORKOUT_TYPES.map(t => (
                                <option key={t.value} value={t.value}>{t.label}</option>
                            ))}
                        </select>
                    </label>

                    <label className="space-y-1.5">
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground-muted">
                            <CalendarDays className="h-3.5 w-3.5" />
                            Date
                        </span>
                        <input
                            id="workout-date"
                            type="date"
                            value={date}
                            onChange={(e) => setDate(e.target.value)}
                            className="w-full rounded-md border border-line bg-surface px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent-orange"
                        />
                    </label>
                </div>

                <label className="space-y-1.5">
                    <span className="text-xs font-medium text-foreground-muted">Description</span>
                    <input
                        id="workout-description"
                        type="text"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        className="w-full rounded-md border border-line bg-surface px-3 py-2.5 text-sm text-foreground placeholder:text-foreground-muted focus:outline-none focus:ring-1 focus:ring-accent-orange"
                    />
                </label>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="space-y-1.5">
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground-muted">
                            <Route className="h-3.5 w-3.5" />
                            {isSwim ? 'Distance (m)' : 'Distance (km)'}
                        </span>
                        <input
                            id="workout-distance"
                            type="number"
                            min="0"
                            step={isSwim ? '50' : '0.1'}
                            value={isSwim ? distanceM : distanceKm}
                            onChange={(e) => isSwim ? setDistanceM(e.target.value) : setDistanceKm(e.target.value)}
                            className="w-full rounded-md border border-line bg-surface px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent-orange"
                        />
                    </label>

                    <label className="space-y-1.5">
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground-muted">
                            <Clock className="h-3.5 w-3.5" />
                            Duration (min)
                        </span>
                        <input
                            id="workout-duration"
                            type="number"
                            min="0"
                            step={isTimeFirst ? '5' : '1'}
                            value={durationMin}
                            onChange={(e) => setDurationMin(e.target.value)}
                            className="w-full rounded-md border border-line bg-surface px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent-orange"
                        />
                    </label>
                </div>

                {workout && (
                    <div className="rounded-md border border-line bg-surface p-3">
                        <label className="flex items-center gap-2 text-sm text-foreground">
                            <input
                                id="workout-completed"
                                type="checkbox"
                                checked={isCompleted}
                                onChange={(e) => setIsCompleted(e.target.checked)}
                                className="h-4 w-4 rounded border-line bg-background accent-accent-orange"
                            />
                            Mark as completed
                        </label>

                        {isCompleted && (
                            <div className="mt-3 max-h-64 overflow-y-auto border-t border-line pt-3">
                                <div className="mb-2 flex items-center justify-between text-xs font-medium text-foreground-muted">
                                    <span className="flex items-center gap-1.5">
                                        <Link2 className="h-3.5 w-3.5" />
                                        Link Activity
                                    </span>
                                    {(workout as any)?.linkedActivity && (
                                        <span className="text-[10px] text-positive truncate max-w-[200px]" title="Currently linked activity">
                                            Linked: {getDisplayActivityTitle((workout as any).linkedActivity)}
                                        </span>
                                    )}
                                </div>
                                <ActivityPicker
                                    selectedId={linkedActivityId}
                                    onSelect={setLinkedActivityId}
                                />
                            </div>
                        )}
                    </div>
                )}


                </>
                )}

                <div className="flex gap-3 pt-1">
                    {workout && (
                        <button
                            type="button"
                            onClick={async () => {
                                const confirmed = await confirm({
                                    title: 'Delete Workout',
                                    message: 'Are you sure you want to delete this workout?',
                                    confirmText: 'Delete',
                                    isDestructive: true,
                                });
                                if (confirmed) {
                                    deleteMutation.mutate();
                                }
                            }}
                            disabled={deleteMutation.isPending || saveMutation.isPending}
                            className="rounded-md border border-negative/20 bg-negative/10 px-4 py-3 text-negative transition-colors hover:bg-negative/20 disabled:opacity-50"
                            aria-label="Delete workout"
                            title="Delete workout"
                        >
                            {deleteMutation.isPending ? (
                                <div className="h-5 w-5 animate-spin rounded-full border-2 border-negative border-t-transparent" />
                            ) : (
                                <Trash2 className="h-5 w-5" />
                            )}
                        </button>
                    )}
                    <button
                        onClick={() => saveMutation.mutate()}
                        disabled={saveMutation.isPending || deleteMutation.isPending}
                        className="btn-primary flex flex-1 items-center justify-center gap-2 py-3 disabled:opacity-50"
                    >
                        <Save className="h-4 w-4" />
                        {saveMutation.isPending ? 'Saving...' : 'Save'}
                    </button>
                </div>
            </div>
            <ConfirmDialog />
        </Modal>
    );
}
