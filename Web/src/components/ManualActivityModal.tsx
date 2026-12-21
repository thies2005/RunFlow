'use client';

import { useSession } from 'next-auth/react';
import { invalidateActivityQueries } from '@/lib/activities/invalidate';
import { getDistanceUnit, KM_PER_MILE, useUnits } from '@/lib/units';
import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';

interface ManualActivityModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSaved: () => void;
}

function emptyEntry(imperial: boolean) {
    return {
        name: '', date: format(new Date(), "yyyy-MM-dd'T'HH:mm"), type: 'RUN',
        distance: '', duration: '', hr: '', imperial,
    };
}

export default function ManualActivityModal({ isOpen, onClose, onSaved }: ManualActivityModalProps) {
    const queryClient = useQueryClient();
    const { data: session } = useSession();
    const userId = session?.user?.id;
    const { useImperial } = useUnits();
    const [draft, setDraft] = useState<ReturnType<typeof emptyEntry> | null>(null);
    const formData = draft ?? emptyEntry(useImperial);
    // Keep an unfinished entry in this tab only. A unit refresh must never
    // reinterpret a number that the athlete has already entered.
    const imperial = formData.distance ? formData.imperial : useImperial;
    const dirty = draft !== null;
    useEffect(() => {
        if (!dirty) return;
        const warn = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = true;
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    const mutation = useMutation({
        networkMode: 'always',
        mutationFn: async (data: typeof formData) => {
            if (!userId) throw new Error('Sign in before saving an activity.');
            const date = new Date(data.date);
            if (!Number.isFinite(date.getTime()) || format(date, "yyyy-MM-dd'T'HH:mm") !== data.date) {
                throw new Error('Choose a valid local date and time.');
            }
            const runVariant = data.type === 'TRAIL_RUN' || data.type === 'TREADMILL';
            const res = await fetch('/api/activities', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-RunFlow-Athlete': userId },
                signal: AbortSignal.timeout?.(60000),
                body: JSON.stringify({
                    name: data.name.trim(),
                    date: date.toISOString(),
                    type: runVariant ? 'RUN' : data.type,
                    sportType: runVariant ? data.type : undefined,
                    distance: Number(data.distance) * (data.imperial ? KM_PER_MILE : 1),
                    duration: Number(data.duration),
                    hr: data.hr ? Number(data.hr) : null,
                }),
            }).catch(() => {
                throw new Error('Save could not be confirmed. Check your connection and retry this entry.');
            });
            const result = await res.json().catch(() => null);
            if (!result) throw new Error('Save could not be confirmed. Check your connection and retry this entry.');
            if (!res.ok) throw new Error(result.details?.[0]?.message || result.error || 'Could not save this activity. Try again.');
            return result;
        },
        onSuccess: result => {
            if (result.duplicate) toast.info('A matching activity already exists. No duplicate was added.');
            else toast.success('Activity saved');
            onSaved();
            void invalidateActivityQueries(queryClient);
            setDraft(null);
            onClose();
        },
    });

    if (!isOpen) return null;

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!mutation.isPending) mutation.mutate(formData);
    };

    const setFormData = (data: typeof formData) => {
        if (mutation.isError) mutation.reset();
        setDraft(data);
    };

    return (
        <Modal isOpen={isOpen} onClose={() => { if (!mutation.isPending) onClose(); }} hideCloseButton={mutation.isPending} title="Manual Entry" maxWidth="md">
            <form onSubmit={handleSubmit}>
                <fieldset disabled={mutation.isPending} className="space-y-4 min-w-0">
                    {mutation.isError && (
                        <div role="alert" className="text-negative text-sm bg-negative/10 border border-negative/20 rounded-md p-3">
                            {mutation.error.message}
                        </div>
                    )}

                    {/* Title */}
                    <Input
                        label="Title *"
                        type="text"
                        required
                        maxLength={200}
                        placeholder="Morning Run"
                        value={formData.name}
                        onChange={(e) => {
                            setFormData({ ...formData, name: e.target.value });
                        }}
                    />

                    {/* Date & Type */}
                    <div className="grid sm:grid-cols-2 gap-4">
                        <Input
                            label="Date & Time *"
                            type="datetime-local"
                            required
                            value={formData.date}
                            onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                        />
                        <Select
                            label="Type"
                            value={formData.type}
                            onChange={(e) => setFormData({ ...formData, type: e.target.value })}
                        >
                            <option value="RUN" className="bg-background-secondary">Run</option>
                            <option value="TREADMILL" className="bg-background-secondary">Treadmill</option>
                            <option value="TRAIL_RUN" className="bg-background-secondary">Trail Run</option>
                            <option value="RIDE" className="bg-background-secondary">Ride</option>
                            <option value="VIRTUAL_RIDE" className="bg-background-secondary">Virtual Ride</option>
                            <option value="SWIM" className="bg-background-secondary">Swim</option>
                            <option value="WALK" className="bg-background-secondary">Walk</option>
                            <option value="HIKE" className="bg-background-secondary">Hike</option>
                        </Select>
                    </div>

                    {/* Stats */}
                    <div className="grid grid-cols-3 gap-4">
                        <Input
                            label={`Dist (${getDistanceUnit(imperial)}) *`}
                            type="number"
                            min="0.01" max={imperial ? Math.floor(50000 / KM_PER_MILE) / 100 : 500} step="0.01"
                            required
                            value={formData.distance}
                            onChange={(e) => setFormData({ ...formData, imperial, distance: e.target.value })}
                        />
                        <Input
                            label="Dur (min) *" min="1" max="2880"
                            type="number"
                            required
                            value={formData.duration}
                            onChange={(e) => setFormData({ ...formData, duration: e.target.value })}
                        />
                        <Input
                            label="HR (avg)" min="30" max="250"
                            type="number"
                            placeholder="Optional"
                            value={formData.hr}
                            onChange={(e) => setFormData({ ...formData, hr: e.target.value })}
                        />
                    </div>

                    <button
                        type="submit"
                        disabled={mutation.isPending || !userId || !formData.name.trim()}
                        className="w-full mt-4 btn-primary py-3 flex justify-center items-center gap-2"
                    >
                        {mutation.isPending ? (
                            <span role="status">Saving…</span>
                        ) : (
                            'Save Activity'
                        )}
                    </button>
                    {dirty && (
                        <button type="button" className="btn-secondary w-full py-2" onClick={() => {
                            setDraft(null);
                            mutation.reset();
                            onClose();
                        }}>Discard draft</button>
                    )}
                </fieldset>
            </form>
        </Modal>
    );
}
