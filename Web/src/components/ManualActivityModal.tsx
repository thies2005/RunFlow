'use client';

import { useState } from 'react';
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

export default function ManualActivityModal({ isOpen, onClose, onSaved }: ManualActivityModalProps) {
    const queryClient = useQueryClient();
    const [formData, setFormData] = useState({
        name: '',
        date: format(new Date(), "yyyy-MM-dd'T'HH:mm"), // YYYY-MM-DDTHH:mm
        type: 'RUN',
        distance: '',
        duration: '',
        hr: '',
    });

    const mutation = useMutation({
        mutationFn: async (data: typeof formData) => {
            const date = new Date(data.date);
            if (!Number.isFinite(date.getTime()) || format(date, "yyyy-MM-dd'T'HH:mm") !== data.date) {
                throw new Error('Choose a valid local date and time.');
            }
            const runVariant = data.type === 'TRAIL_RUN' || data.type === 'TREADMILL';
            const res = await fetch('/api/activities', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: data.name.trim(),
                    date: date.toISOString(),
                    type: runVariant ? 'RUN' : data.type,
                    sportType: runVariant ? data.type : undefined,
                    distance: Number(data.distance),
                    duration: Number(data.duration),
                    hr: data.hr ? Number(data.hr) : null,
                }),
            });
            const result = await res.json();
            if (!res.ok) throw new Error(result.details?.[0]?.message || result.error || 'Could not save this activity. Try again.');
            return result;
        },
        onSuccess: result => {
            if (result.duplicate) toast.info('A matching activity already exists. No duplicate was added.');
            else toast.success('Activity saved');
            onSaved();
            queryClient.invalidateQueries({ queryKey: ['dashboard-data'] });
            queryClient.invalidateQueries({ queryKey: ['cycling-analytics'] });
            queryClient.invalidateQueries({ queryKey: ['all-activities'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['activities'] });
            queryClient.invalidateQueries({ queryKey: ['recent-activities'] });
            queryClient.invalidateQueries({ queryKey: ['analytics-history'] });
            queryClient.invalidateQueries({ queryKey: ['analytics-stats'] });
            onClose();
            // Reset form
            setFormData({
                name: '',
                date: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
                type: 'RUN',
                distance: '',
                duration: '',
                hr: '',
            });
        },
    });

    if (!isOpen) return null;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await mutation.mutateAsync(formData);
        } catch (err) {
            console.error(err);
        }
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} title="Manual Entry" maxWidth="md">
            <form onSubmit={handleSubmit} className="space-y-4">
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
                        if (mutation.isError) mutation.reset();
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
                        label="Dist (km) *"
                        type="number"
                        min="0.01" max="500" step="0.01"
                        required
                        value={formData.distance}
                        onChange={(e) => setFormData({ ...formData, distance: e.target.value })}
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
                    disabled={mutation.isPending || !formData.name.trim()}
                    className="w-full mt-4 btn-primary py-3 flex justify-center items-center gap-2"
                >
                    {mutation.isPending ? (
                        <div className="w-5 h-5 border-2 border-foreground/30 border-t-white rounded-full animate-spin" />
                    ) : (
                        'Save Activity'
                    )}
                </button>
            </form>
        </Modal>
    );
}
