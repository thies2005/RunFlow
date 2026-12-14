'use client';

import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Clock, Dumbbell, UtensilsCrossed, Pill, Scale, CheckCircle, AlertCircle, Loader2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { usePushNotifications } from '@/hooks/usePushNotifications';

interface ReminderSettingsModalProps {
    isOpen: boolean;
    onClose: () => void;
}

interface ReminderSettingsData {
    supplementMorningEnabled: boolean;
    supplementMorningTime: string;
    supplementNoonEnabled: boolean;
    supplementNoonTime: string;
    supplementEveningEnabled: boolean;
    supplementEveningTime: string;
    weightReminderEnabled: boolean;
    weightReminderTime: string;
    foodBreakfastEnabled: boolean;
    foodBreakfastTime: string;
    foodLunchEnabled: boolean;
    foodLunchTime: string;
    foodDinnerEnabled: boolean;
    foodDinnerTime: string;
    workoutReminderEnabled: boolean;
    workoutReminderMinutes: number;
    timezone: string;
    hasSubscription: boolean;
}

export function ReminderSettingsModal({ isOpen, onClose }: ReminderSettingsModalProps) {
    const queryClient = useQueryClient();
    const push = usePushNotifications();

    const [localSettings, setLocalSettings] = useState<Partial<ReminderSettingsData>>({});
    const [isDirty, setIsDirty] = useState(false);

    // Fetch current settings
    const { data: settings, isLoading: _isLoading, isError: settingsError, error: settingsErrorObj } = useQuery<ReminderSettingsData>({
        queryKey: ['reminder-settings'],
        queryFn: async () => {
            const res = await fetch('/api/reminders/settings');
            if (!res.ok) throw new Error('Failed to fetch reminder settings');
            return res.json();
        },
        enabled: isOpen,
    });

    // Reset dirty state when modal closes
    useEffect(() => {
        if (!isOpen) {
            setIsDirty(false);
        }
    }, [isOpen]);

    // Initialize local settings when data loads, without clobbering unsaved edits
    useEffect(() => {
        if (settings && !isDirty) {
            setLocalSettings(settings);
        }
    }, [settings, isDirty]);

    // Auto-detect timezone
    useEffect(() => {
        if (isOpen && !localSettings.timezone) {
            const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
            setLocalSettings(prev => ({ ...prev, timezone: tz }));
        }
    }, [isOpen, localSettings.timezone]);

    const saveMutation = useMutation({
        mutationFn: async (data: Partial<ReminderSettingsData>) => {
            const res = await fetch('/api/reminders/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data),
            });
            if (!res.ok) throw new Error('Failed to save');
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['reminder-settings'] });
            setIsDirty(false);
        },
    });

    const update = (key: string, value: any) => {
        setLocalSettings(prev => ({ ...prev, [key]: value }));
        setIsDirty(true);
    };

    const handleSave = () => {
        saveMutation.mutate(localSettings);
    };

    const handlePushToggle = async () => {
        if (push.isSubscribed) {
            await push.unsubscribe();
        } else {
            await push.subscribe();
        }
        queryClient.invalidateQueries({ queryKey: ['reminder-settings'] });
    };

    const _anyReminderEnabled = localSettings.supplementMorningEnabled
        || localSettings.supplementNoonEnabled
        || localSettings.supplementEveningEnabled
        || localSettings.weightReminderEnabled
        || localSettings.foodBreakfastEnabled
        || localSettings.foodLunchEnabled
        || localSettings.foodDinnerEnabled
        || localSettings.workoutReminderEnabled;

    return (
        <Modal isOpen={isOpen} onClose={onClose} title="Notification Reminders" maxWidth="md">
            <div className="space-y-6 max-h-[70vh] overflow-y-auto pr-1">
                {/* Push Notification Status */}
                <div className="glass-card p-4">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            {push.isSubscribed ? (
                                <div className="w-10 h-10 rounded-full bg-positive/10 flex items-center justify-center">
                                    <Bell className="w-5 h-5 text-positive" />
                                </div>
                            ) : (
                                <div className="w-10 h-10 rounded-full bg-background-tertiary flex items-center justify-center">
                                    <BellOff className="w-5 h-5 text-foreground-muted" />
                                </div>
                            )}
                            <div>
                                <p className="text-sm font-semibold text-foreground">
                                    Push Notifications
                                </p>
                                <p className="text-xs text-foreground-muted">
                                    {!push.isSupported
                                        ? 'Not supported on this device/browser'
                                        : push.permission === 'denied'
                                            ? 'Blocked — enable in browser settings'
                                            : push.isSubscribed
                                                ? 'Enabled — you\'ll receive reminders'
                                                : 'Enable to receive reminders'}
                                </p>
                            </div>
                        </div>
                        <button
                            onClick={handlePushToggle}
                            disabled={!push.isSupported || push.permission === 'denied' || push.isLoading}
                            className={`px-4 py-2 rounded-md text-xs font-semibold transition-colors ${push.isSubscribed
                                ? 'bg-negative/10 text-negative hover:bg-negative/20 border border-negative/30'
                                : 'bg-accent-orange text-white hover:bg-accent-orange/90'
                                } disabled:opacity-40 disabled:cursor-not-allowed`}
                        >
                            {push.isLoading ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                            ) : push.isSubscribed ? 'Disable' : 'Enable'}
                        </button>
                    </div>

                    {push.permission === 'denied' && (
                        <div className="mt-3 flex items-start gap-2 bg-negative/10 border border-negative/20 rounded-md p-3">
                            <AlertCircle className="w-4 h-4 text-negative shrink-0 mt-0.5" />
                            <p className="text-xs text-negative">
                                Notifications are blocked. Open your browser settings and allow notifications to receive reminders.
                            </p>
                        </div>
                    )}
                </div>

                {/* Show reminder settings only when push is subscribed */}
                {push.isSubscribed && (
                    <>
                        {/* Timezone */}
                        <div className="flex items-center justify-between px-1">
                            <div className="flex items-center gap-2">
                                <Clock className="w-4 h-4 text-foreground-muted" />
                                <span className="text-xs text-foreground-muted">Timezone</span>
                            </div>
                            <span className="text-xs font-medium text-foreground bg-background-tertiary px-3 py-1 rounded-full">
                                {localSettings.timezone || 'UTC'}
                            </span>
                        </div>

                        {/* Supplement Reminders */}
                        <ReminderSection
                            icon={<Pill className="w-4 h-4 text-workout-long-run" />}
                            title="Supplement Reminders"
                            color="purple"
                        >
                            <ReminderRow
                                label="Morning"
                                enabled={!!localSettings.supplementMorningEnabled}
                                time={localSettings.supplementMorningTime || '08:00'}
                                onToggle={(v) => update('supplementMorningEnabled', v)}
                                onTimeChange={(v) => update('supplementMorningTime', v)}
                            />
                            <ReminderRow
                                label="Noon"
                                enabled={!!localSettings.supplementNoonEnabled}
                                time={localSettings.supplementNoonTime || '12:00'}
                                onToggle={(v) => update('supplementNoonEnabled', v)}
                                onTimeChange={(v) => update('supplementNoonTime', v)}
                            />
                            <ReminderRow
                                label="Evening"
                                enabled={!!localSettings.supplementEveningEnabled}
                                time={localSettings.supplementEveningTime || '20:00'}
                                onToggle={(v) => update('supplementEveningEnabled', v)}
                                onTimeChange={(v) => update('supplementEveningTime', v)}
                            />
                        </ReminderSection>

                        {/* Weight Reminder */}
                        <ReminderSection
                            icon={<Scale className="w-4 h-4 text-accent-blue" />}
                            title="Weight Reminder"
                            color="blue"
                        >
                            <ReminderRow
                                label="Daily weigh-in"
                                enabled={!!localSettings.weightReminderEnabled}
                                time={localSettings.weightReminderTime || '07:00'}
                                onToggle={(v) => update('weightReminderEnabled', v)}
                                onTimeChange={(v) => update('weightReminderTime', v)}
                            />
                        </ReminderSection>

                        {/* Food Tracking Reminders */}
                        <ReminderSection
                            icon={<UtensilsCrossed className="w-4 h-4 text-negative" />}
                            title="Food Tracking Reminders"
                            color="pink"
                        >
                            <ReminderRow
                                label="Breakfast"
                                enabled={!!localSettings.foodBreakfastEnabled}
                                time={localSettings.foodBreakfastTime || '09:00'}
                                onToggle={(v) => update('foodBreakfastEnabled', v)}
                                onTimeChange={(v) => update('foodBreakfastTime', v)}
                            />
                            <ReminderRow
                                label="Lunch"
                                enabled={!!localSettings.foodLunchEnabled}
                                time={localSettings.foodLunchTime || '13:00'}
                                onToggle={(v) => update('foodLunchEnabled', v)}
                                onTimeChange={(v) => update('foodLunchTime', v)}
                            />
                            <ReminderRow
                                label="Dinner"
                                enabled={!!localSettings.foodDinnerEnabled}
                                time={localSettings.foodDinnerTime || '19:00'}
                                onToggle={(v) => update('foodDinnerEnabled', v)}
                                onTimeChange={(v) => update('foodDinnerTime', v)}
                            />
                        </ReminderSection>

                        {/* Workout Reminders */}
                        <ReminderSection
                            icon={<Dumbbell className="w-4 h-4 text-positive" />}
                            title="Workout Reminders"
                            color="green"
                        >
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-sm text-foreground">Planned workouts</p>
                                    <p className="text-[10px] text-foreground-muted">Get notified before scheduled activities</p>
                                </div>
                                <ToggleSwitch
                                    label="Planned workouts"
                                    enabled={!!localSettings.workoutReminderEnabled}
                                    onToggle={(v) => update('workoutReminderEnabled', v)}
                                />
                            </div>
                            {localSettings.workoutReminderEnabled && (
                                <div className="flex items-center justify-between mt-3 pl-4 border-l-2 border-positive/20">
                                    <span className="text-xs text-foreground-muted">Notify before</span>
                                    <select
                                        aria-label="Notify before planned workout"
                                        value={localSettings.workoutReminderMinutes || 60}
                                        onChange={(e) => update('workoutReminderMinutes', parseInt(e.target.value))}
                                        className="bg-background-tertiary border border-line rounded-md px-3 py-1.5 text-xs text-foreground focus:outline-hidden"
                                    >
                                        <option value={15}>15 minutes</option>
                                        <option value={30}>30 minutes</option>
                                        <option value={60}>1 hour</option>
                                        <option value={120}>2 hours</option>
                                    </select>
                                </div>
                            )}
                        </ReminderSection>

                        {/* Save Button */}
                        {isDirty && (
                            <div className="sticky bottom-0 bg-background pt-3 pb-1">
                                <button
                                    onClick={handleSave}
                                    disabled={saveMutation.isPending}
                                    className="w-full bg-accent-orange hover:bg-accent-orange/90 text-white font-semibold py-3 rounded-md transition-colors flex items-center justify-center gap-2"
                                >
                                    {saveMutation.isPending ? (
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                    ) : (
                                        <CheckCircle className="w-4 h-4" />
                                    )}
                                    Save Changes
                                </button>
                            </div>
                        )}

                        {settingsError && (
                            <div role="alert" className="flex items-start gap-2 bg-negative/10 border border-negative/20 rounded-md p-3 text-xs text-negative">
                                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                                <span>{(settingsErrorObj as Error)?.message || 'Failed to load reminder settings'}</span>
                            </div>
                        )}
                        {saveMutation.isError && (
                            <div role="alert" className="flex items-start gap-2 bg-negative/10 border border-negative/20 rounded-md p-3 text-xs text-negative">
                                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                                <span>{(saveMutation.error as Error)?.message || 'Failed to save reminder settings'}</span>
                            </div>
                        )}
                        {saveMutation.isSuccess && !isDirty && (
                            <p className="text-center text-xs text-positive flex items-center justify-center gap-1">
                                <CheckCircle className="w-3 h-3" /> Settings saved
                            </p>
                        )}
                    </>
                )}

                {/* Not subscribed but has settings hint */}
                {!push.isSubscribed && push.isSupported && push.permission !== 'denied' && (
                    <div className="text-center py-8">
                        <Bell className="w-12 h-12 text-foreground-secondary mx-auto mb-3" />
                        <p className="text-sm text-foreground-muted mb-1">Enable push notifications above</p>
                        <p className="text-xs text-foreground-muted">to configure your reminders</p>
                    </div>
                )}
            </div>
        </Modal>
    );
}

// ============================================
// Sub-components
// ============================================

function ReminderSection({ icon, title, color: _color, children }: {
    icon: React.ReactNode;
    title: string;
    color: string;
    children: React.ReactNode;
}) {
    return (
        <div className="glass-card p-4">
            <div className="flex items-center gap-2 mb-3">
                {icon}
                <h4 className="text-sm font-semibold text-foreground">{title}</h4>
            </div>
            <div className="space-y-3">
                {children}
            </div>
        </div>
    );
}

function ReminderRow({ label, enabled, time, onToggle, onTimeChange }: {
    label: string;
    enabled: boolean;
    time: string;
    onToggle: (_enabled: boolean) => void;
    onTimeChange: (_time: string) => void;
}) {
    return (
        <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-foreground flex-1">{label}</span>
            {enabled && (
                <input
                    type="time"
                    aria-label={`${label} reminder time`}
                    value={time}
                    onChange={(e) => onTimeChange(e.target.value)}
                    className="bg-background-tertiary border border-line rounded-md px-2 py-1 text-xs font-mono text-foreground focus:outline-hidden"
                />
            )}
            <ToggleSwitch label={label} enabled={enabled} onToggle={onToggle} />
        </div>
    );
}

function ToggleSwitch({ label, enabled, onToggle }: { label: string; enabled: boolean; onToggle: (_v: boolean) => void }) {
    return (
        <button
            type="button"
            role="switch"
            aria-label={label}
            aria-checked={enabled}
            onClick={() => onToggle(!enabled)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0 ${enabled ? 'bg-accent-orange' : 'bg-line-strong'
                }`}
        >
            <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${enabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
            />
        </button>
    );
}
