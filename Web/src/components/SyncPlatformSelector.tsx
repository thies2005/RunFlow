'use client';

import { useState } from 'react';
import { signIn } from 'next-auth/react';
import { Activity, Watch, Dumbbell, Waves, Mountain, Timer, Check, Link2, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

interface ZoneSettings {
    z1: number;
    z2: number;
    z3: number;
    z4: number;
    z5: number;
    z6: number;
}

interface SyncPlatform {
    id: string;
    name: string;
    icon: React.ReactNode;
    color: string;
    available: boolean;
    description: string;
}

const platforms: SyncPlatform[] = [
    {
        id: 'strava',
        name: 'Strava',
        icon: <Activity className="w-8 h-8" />,
        color: 'bg-[#FC4C02]',
        available: true,
        description: 'Sync runs, rides, and more',
    },
    {
        id: 'intervals',
        name: 'Intervals.icu',
        icon: <Link2 className="w-8 h-8" />,
        color: 'bg-[#0ea5e9]',
        available: true,
        description: 'Sync activities, wellness & push workouts',
    },
    {
        id: 'garmin',
        name: 'Garmin Connect',
        icon: <Watch className="w-8 h-8" />,
        color: 'bg-accent-blue',
        available: false,
        description: 'Coming soon',
    },
    {
        id: 'polar',
        name: 'Polar Flow',
        icon: <Timer className="w-8 h-8" />,
        color: 'bg-negative',
        available: false,
        description: 'Coming soon',
    },
    {
        id: 'coros',
        name: 'COROS',
        icon: <Mountain className="w-8 h-8" />,
        color: 'bg-positive',
        available: false,
        description: 'Coming soon',
    },
    {
        id: 'suunto',
        name: 'Suunto',
        icon: <Dumbbell className="w-8 h-8" />,
        color: 'bg-workout-tempo',
        available: false,
        description: 'Coming soon',
    },
    {
        id: 'huawei',
        name: 'Huawei Health',
        icon: <Waves className="w-8 h-8" />,
        color: 'bg-negative',
        available: false,
        description: 'Read-only via Android Health Connect (no workout push)',
    },
];

interface SyncPlatformSelectorProps {
    onStravaConnected?: () => void;
    onIntervalsConnected?: () => void;
    onHealthConnectSynced?: (_count: number) => void;
    connectedPlatforms?: string[];
    onSkip?: () => void;
    zoneSettings?: ZoneSettings;
}

export default function SyncPlatformSelector({
    onStravaConnected: _onStravaConnected,
    onIntervalsConnected,
    onHealthConnectSynced: _onHealthConnectSynced,
    connectedPlatforms = [],
    onSkip,
    zoneSettings: _zoneSettings,
}: SyncPlatformSelectorProps) {
    const [showIntervalsForm, setShowIntervalsForm] = useState(false);
    const [athleteId, setAthleteId] = useState('0');
    const [apiKey, setApiKey] = useState('');
    const [connectingIntervals, setConnectingIntervals] = useState(false);
    const [intervalsError, setIntervalsError] = useState<string | null>(null);

    const handleConnect = (platformId: string) => {
        if (platformId === 'strava') {
            // Redirect to Strava OAuth
            signIn('strava', { callbackUrl: '/onboarding?step=1' });
        } else if (platformId === 'intervals') {
            setIntervalsError(null);
            setShowIntervalsForm((prev) => !prev);
        }
    };

    const handleIntervalsSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (connectingIntervals) return;
        const trimmedId = athleteId.trim();
        const trimmedKey = apiKey.trim();
        if (!trimmedId || !trimmedKey) {
            setIntervalsError('Athlete ID and API Key are required.');
            return;
        }
        setConnectingIntervals(true);
        setIntervalsError(null);
        try {
            const res = await fetch('/api/integrations/intervals/connection', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ athleteId: trimmedId, apiKey: trimmedKey }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || 'Failed to connect Intervals.icu');
            }
            // Best-effort initial sync so onboarding analysis has recent activities & wellness
            await fetch('/api/integrations/intervals/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ daysBack: 14 }),
            }).catch(() => {});

            setApiKey('');
            setShowIntervalsForm(false);
            toast.success('Intervals.icu connected');
            onIntervalsConnected?.();
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to connect Intervals.icu';
            setIntervalsError(message);
            toast.error(message);
        } finally {
            setConnectingIntervals(false);
        }
    };

    return (
        <div className="space-y-6 animate-fade-in">
            <div className="text-center">
                <h2 className="text-2xl font-bold text-foreground mb-2">
                    Connect Your Training Platforms
                </h2>
                <p className="text-foreground-muted">
                    Sync your activities to get personalized insights
                </p>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                {platforms.map((platform) => {
                    const isConnected = connectedPlatforms.includes(platform.id);

                    return (
                        <div
                            key={platform.id}
                            className={`glass-card p-4 text-center relative ${!platform.available ? 'opacity-60' : ''
                                }`}
                        >
                            {/* Coming Soon Badge */}
                            {!platform.available && (
                                <div className="absolute top-2 right-2">
                                    <span className="text-[10px] bg-foreground/10 text-foreground-muted px-2 py-0.5 rounded-full">
                                        Soon
                                    </span>
                                </div>
                            )}

                            {/* Connected Badge */}
                            {isConnected && (
                                <div className="absolute top-2 right-2">
                                    <div className="w-5 h-5 bg-positive rounded-full flex items-center justify-center">
                                        <Check className="w-3 h-3 text-white" />
                                    </div>
                                </div>
                            )}

                            {/* Icon */}
                            <div
                                className={`w-14 h-14 ${platform.color} rounded-md flex items-center justify-center mx-auto mb-3 text-white`}
                            >
                                {platform.icon}
                            </div>

                            {/* Name */}
                            <h3 className="font-medium text-foreground mb-1">
                                {platform.name}
                            </h3>

                            {/* Description */}
                            <p className="text-xs text-foreground-muted mb-3">
                                {platform.description}
                            </p>

                            {/* Action Button */}
                            {platform.available ? (
                                isConnected ? (
                                    <button
                                        disabled
                                        className="w-full py-2 px-3 bg-positive/15 text-positive rounded-md text-sm font-medium cursor-default"
                                    >
                                        Connected
                                    </button>
                                ) : (
                                    platform.id === 'strava' ? (
                                        <button
                                            type="button"
                                            onClick={() => handleConnect(platform.id)}
                                            className="w-full py-2 px-3 bg-[#FC4C02] text-white rounded-md text-sm font-semibold hover:bg-[#E34402] transition-colors flex items-center justify-center gap-1"
                                        >
                                            Connect with <span className="uppercase">Strava</span>
                                        </button>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => handleConnect(platform.id)}
                                            className="w-full py-2 px-3 bg-accent-orange text-white rounded-md text-sm font-medium hover:bg-accent-orange/90 transition-colors"
                                        >
                                            {platform.id === 'intervals' && showIntervalsForm ? 'Close' : 'Connect'}
                                        </button>
                                    )
                                )
                            ) : (
                                <button
                                    disabled
                                    className="w-full py-2 px-3 bg-background-tertiary text-foreground-muted rounded-md text-sm cursor-not-allowed"
                                >
                                    Coming Soon
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>

            {showIntervalsForm && !connectedPlatforms.includes('intervals') && (
                <form
                    onSubmit={handleIntervalsSubmit}
                    className="glass-card p-5 space-y-4 text-left border border-line"
                >
                    <div>
                        <h3 className="text-sm font-semibold text-foreground">Connect Intervals.icu</h3>
                        <p className="text-xs text-foreground-muted mt-0.5">
                            Find your Athlete ID and API Key under Intervals.icu Settings &rarr; Developer Settings. Use <code>0</code> for your own account.
                        </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label htmlFor="intervals-athlete-id" className="block text-xs font-medium text-foreground-muted mb-1">
                                Athlete ID
                            </label>
                            <input
                                id="intervals-athlete-id"
                                type="text"
                                value={athleteId}
                                onChange={(e) => setAthleteId(e.target.value)}
                                placeholder="e.g. i12345 or 0"
                                className="w-full bg-background-secondary border border-line rounded-md px-3 py-2 text-sm text-foreground focus:ring-2 focus:ring-accent-orange outline-hidden"
                                required
                            />
                        </div>
                        <div>
                            <label htmlFor="intervals-api-key" className="block text-xs font-medium text-foreground-muted mb-1">
                                API Key
                            </label>
                            <input
                                id="intervals-api-key"
                                type="password"
                                value={apiKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                placeholder="Paste Intervals.icu API Key"
                                className="w-full bg-background-secondary border border-line rounded-md px-3 py-2 text-sm text-foreground focus:ring-2 focus:ring-accent-orange outline-hidden"
                                required
                            />
                        </div>
                    </div>

                    {intervalsError && (
                        <p className="text-xs text-negative" role="alert">
                            {intervalsError}
                        </p>
                    )}

                    <div className="flex items-center justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => setShowIntervalsForm(false)}
                            className="px-3 py-2 text-xs text-foreground-muted hover:text-foreground"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={connectingIntervals}
                            className="btn-primary px-4 py-2 text-sm flex items-center gap-2 disabled:opacity-50"
                        >
                            {connectingIntervals && <Loader2 className="w-4 h-4 animate-spin" />}
                            {connectingIntervals ? 'Connecting...' : 'Connect & Sync'}
                        </button>
                    </div>
                </form>
            )}

            {onSkip && (
                <div className="text-center">
                    <button
                        type="button"
                        onClick={onSkip}
                        className="text-sm text-foreground-muted hover:text-foreground"
                    >
                        Skip for now
                    </button>
                </div>
            )}
        </div>
    );
}
