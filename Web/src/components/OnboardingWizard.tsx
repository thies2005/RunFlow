'use client';

import { athleteRead } from '@/lib/activities/account';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowLeft, RefreshCw, Calendar, Link2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import AnalyticsDashboard from './AnalyticsDashboard';
import PlanSetupForm from './PlanSetupForm';
import SyncPlatformSelector from './SyncPlatformSelector';
import { useEffect } from 'react';

const ONBOARDING_STATE_KEY = 'runflow_onboarding_state';

interface OnboardingState {
    step: number;
    experienceLevel: string;
    skipHistory: boolean;
}

function loadOnboardingState(): OnboardingState | null {
    // Guard for SSR (useState initializers run on the server during build/render).
    if (typeof window === 'undefined') return null;
    try {
        const raw = localStorage.getItem(ONBOARDING_STATE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (typeof parsed?.step !== 'number') return null;
        return {
            step: parsed.step,
            skipHistory: parsed.skipHistory === true,
            experienceLevel: typeof parsed.experienceLevel === 'string' ? parsed.experienceLevel : 'INTERMEDIATE',
        };
    } catch {
        return null;
    }
}

function clearOnboardingState() {
    if (typeof window === 'undefined') return;
    try {
        localStorage.removeItem(ONBOARDING_STATE_KEY);
    } catch {
        // ignore
    }
}

export default function OnboardingWizard() {
    const router = useRouter();
    const queryClient = useQueryClient();
    const searchParams = useSearchParams();
    const { data: session } = useSession();
    const hasStrava = session?.user?.hasStrava || false;

    const [step, setStep] = useState(() => {
        const p = searchParams.get('step');
        if (p) {
            const n = parseInt(p);
            if (!Number.isNaN(n)) return Math.min(Math.max(n, 0), 4);
        }
        // Restore persisted step on mount (clamp to valid range 0-4)
        const persisted = loadOnboardingState();
        if (persisted && persisted.step >= 0 && persisted.step <= 4) {
            return persisted.step;
        }
        // If user has Strava, start at step 1 (sync), otherwise step 0 (platform selection)
        return hasStrava ? 1 : 0;
    });

    const [skipHistory, setSkipHistory] = useState(() => loadOnboardingState()?.skipHistory ?? false);
    const [intervalsConnectedLocal, setIntervalsConnectedLocal] = useState(false);

    function continueWithoutHistory() {
        setSkipHistory(true);
        setStep(3);
    }

    const [experienceLevel, setExperienceLevel] = useState<string>(() => {
        const persisted = loadOnboardingState();
        return persisted?.experienceLevel || 'INTERMEDIATE';
    });
    const [adjustDefaults] = useState<((level: string) => void) | null>(null);

    // Persist step + experience level to localStorage so refresh keeps progress
    useEffect(() => {
        try {
            localStorage.setItem(
                ONBOARDING_STATE_KEY,
                JSON.stringify({ step, experienceLevel, skipHistory })
            );
        } catch {
            // ignore persistence errors
        }
    }, [step, experienceLevel, skipHistory]);

    // Update step when session loads
    useEffect(() => {
        if (session && step === 0 && hasStrava) {
            setSkipHistory(false);
            setStep(1);
        }
    }, [session, hasStrava, step]);

    // Sync Logic (Step 1)
    const { data: syncStatus } = useQuery({
        queryKey: ['sync-status'],
        enabled: step === 1,
        queryFn: async () => { const res = await fetch('/api/sync'); if (!res.ok) throw new Error('Failed to fetch sync status'); return res.json(); },
        refetchInterval: (query) => query.state.data?.syncInProgress ? 1000 : false,
    });

    const [importRange, setImportRange] = useState('ALL');

    const syncMutation = useMutation({
        mutationFn: async () => {
            const res = await fetch('/api/sync', {
                method: 'POST',
                body: JSON.stringify({ range: importRange }),
                headers: { 'Content-Type': 'application/json' }
            });
            if (!res.ok) throw new Error('Failed to start Strava sync');
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['sync-status'] });
        },
        onError: () => {
            toast.error('Failed to sync activities from Strava. You can continue without them or retry.');
        },
    });

    // Auto-advance to step 2 when sync completes
    // Auto-advance logic removed or simplified - we want user to click Continue
    // to confirm they see the result (even if 0 activities)

    // Analysis Logic (Step 2 and 3) - fetch stats for VO2max
    const { data: statsData } = useQuery({
        queryKey: ['analytics-stats'],
        queryFn: async () => {
            const res = await fetch('/api/analytics/stats', athleteRead(session?.user?.id));
            if (!res.ok) throw new Error('Failed to fetch stats');
            return res.json();
        },
        enabled: step >= 2 && !skipHistory,
    });

    // Fetch activities for analysis display
    const { data: activitiesData } = useQuery({
        queryKey: ['activities', 'run'],
        queryFn: async () => { const res = await fetch('/api/activities?limit=100', athleteRead(session?.user?.id)); if (!res.ok) throw new Error('Failed to fetch activities'); return res.json(); },
        enabled: step >= 2 && !skipHistory,
    });

    // Two-metric contract: the performance VDOT (best effort, from the stats
    // API) drives the 'Current VDOT' tile and the plan-setup form. Never use
    // Activity.estimatedVdot here — that is the HR-based per-run aerobic
    // fitness estimate, not VDOT. The HR-based effectiveVO2max only feeds the
    // fitness-based prediction preview.
    const statsVdot = skipHistory ? 0 : statsData?.vdot || 0;
    const effectiveVO2max = statsData?.effectiveVO2max || 0;
    const shapePercent = skipHistory ? 0 : statsData?.marathonShape?.shape || 0;

    // Fetch User Profile for Calibration
    const { data: profile } = useQuery({
        queryKey: ['user-profile'],
        queryFn: async () => { const res = await fetch('/api/settings/profile'); if (!res.ok) throw new Error('Failed to fetch profile'); return res.json(); },
        enabled: !!session,
    });

    // Check Intervals.icu connection status so Intervals-only users can onboard without Strava
    const { data: intervalsStatus } = useQuery({
        queryKey: ['intervals-connection'],
        queryFn: async () => {
            const res = await fetch('/api/integrations/intervals/connection');
            if (!res.ok) return { connected: false };
            return res.json();
        },
        enabled: !!session,
    });

    const hasIntervals = Boolean(intervalsStatus?.connected || intervalsConnectedLocal);
    const connectedPlatforms = [
        ...(hasStrava ? ['strava'] : []),
        ...(hasIntervals ? ['intervals'] : []),
    ];

    return (
        <div className="min-h-screen bg-background text-foreground flex flex-col">
            {/* Progress Bar */}
            <div className="w-full h-1 bg-background-tertiary">
                <div
                    className="h-full bg-accent-orange transition-all duration-500 ease-out"
                    style={{ width: `${((step + 1) / 5) * 100}%` }}
                />
            </div>

            <div className="flex-1 max-w-5xl mx-auto w-full p-6 flex flex-col justify-center">
                {/* Header: Back to Dashboard + step navigation */}
                <div className="flex flex-wrap gap-2 items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                if (typeof window !== 'undefined') {
                                    localStorage.setItem('runflow_onboarding_dismissed', 'true');
                                }
                                clearOnboardingState();
                                router.push('/');
                            }}
                            className="btn-secondary flex items-center gap-2 px-4 py-2"
                            title="Return to Dashboard"
                        >
                            <ArrowLeft className="w-4 h-4" />
                            Dashboard
                        </button>
                        {step > 0 && searchParams.get('step') !== '4' && (
                            <button
                                type="button"
                                onClick={() => setStep(skipHistory && step === 3 ? (hasStrava ? 1 : 0) : step - 1)}
                                className="px-3 py-2 rounded-md text-xs text-foreground-muted hover:text-foreground border border-line hover:bg-surface transition-colors"
                            >
                                Previous Step
                            </button>
                        )}
                    </div>
                    <span className="text-sm text-foreground-muted font-mono tabular-nums whitespace-nowrap">
                        {searchParams.get('step') === '4' ? 'Plan Builder' : `Step ${step + 1} of 5`}
                    </span>
                </div>

                {/* Step 0: Sync Platform Selection (for email users) */}
                {step === 0 && (
                    <div className="max-w-2xl mx-auto animate-fade-in">
                        <div className="w-16 h-16 rounded-md bg-workout-long-run/10 text-workout-long-run flex items-center justify-center mx-auto mb-6">
                            <Link2 className="w-8 h-8" />
                        </div>
                        <SyncPlatformSelector
                            connectedPlatforms={connectedPlatforms}
                            onIntervalsConnected={() => {
                                setIntervalsConnectedLocal(true);
                                setSkipHistory(false);
                                queryClient.invalidateQueries({ queryKey: ['intervals-connection'] });
                                queryClient.invalidateQueries({ queryKey: ['activities'] });
                                queryClient.invalidateQueries({ queryKey: ['analytics-stats'] });
                                setStep(2);
                            }}
                            onSkip={continueWithoutHistory}
                            zoneSettings={profile ? {
                                z1: profile.hrZone1Max,
                                z2: profile.hrZone2Max,
                                z3: profile.hrZone3Max,
                                z4: profile.hrZone4Max,
                                z5: profile.hrZone5Max,
                                z6: profile.hrZone6Max,
                            } : undefined}
                        />
                        {hasIntervals && !hasStrava && (
                            <div className="mt-6 flex justify-center">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSkipHistory(false);
                                        setStep(2);
                                    }}
                                    className="btn-primary py-3 px-8 flex items-center justify-center gap-2"
                                >
                                    Continue with Intervals.icu <ArrowRight className="w-4 h-4" />
                                </button>
                            </div>
                        )}
                    </div>
                )}

                {/* Step 1: Sync */}
                {step === 1 && (
                    <div className="max-w-md mx-auto text-center space-y-6 animate-fade-in">
                        <div className="w-16 h-16 rounded-md bg-accent-blue/10 text-accent-blue flex items-center justify-center mx-auto mb-6">
                            <RefreshCw className={`w-8 h-8 ${syncStatus?.syncInProgress ? 'animate-spin' : ''}`} />
                        </div>

                        <h1 className="text-3xl font-bold">Import your history</h1>
                        <p className="text-foreground-muted">
                            RunFlow needs your Strava history to start your adaptive training plan.
                        </p>

                        <div className="glass-card p-6">
                            <div className="flex justify-between items-center mb-2">
                                <span className="text-foreground-muted">Activities found</span>
                                <span className="text-2xl font-bold font-mono tabular-nums">{syncStatus?.totalActivities || 0}</span>
                            </div>
                            {syncStatus?.syncInProgress && (
                                <p className="text-sm text-accent-blue">
                                    Syncing active... this might take a minute.
                                </p>
                            )}
                        </div>

                        {!syncStatus?.syncInProgress && (
                            <div className="space-y-4">
                                <div className="text-left">
                                    <label className="block text-sm font-medium text-foreground-muted mb-1 ml-1">Import Range</label>
                                    <select
                                        value={importRange}
                                        onChange={(e) => setImportRange(e.target.value)}
                                        className="w-full bg-background-secondary border border-line rounded-md p-3 text-foreground focus:ring-2 focus:ring-accent-orange outline-hidden"
                                    >
                                        <option value="1_MONTH">Last Month</option>
                                        <option value="3_MONTHS">Last 3 Months</option>
                                        <option value="6_MONTHS">Last 6 Months</option>
                                        <option value="1_YEAR">Last Year</option>
                                        <option value="2_YEARS">Last 2 Years</option>
                                        <option value="ALL">All History</option>
                                    </select>
                                </div>
                                <button
                                    onClick={() => syncMutation.mutate()}
                                    disabled={syncMutation.isPending}
                                    className="btn-primary w-full py-3"
                                >
                                    {syncMutation.isPending ? 'Starting...' : (syncStatus?.totalActivities || 0) > 0 ? 'Update Import' : 'Start Import'}
                                </button>
                            </div>
                        )}

                        {!syncStatus?.syncInProgress && (
                            <div className="flex flex-col gap-3">
                                {(syncStatus?.totalActivities || 0) > 0 ? (
                                    <button
                                        onClick={() => {
                                            setSkipHistory(false);
                                            setStep(2);
                                        }}
                                        className="btn-primary w-full py-3 flex items-center justify-center gap-2"
                                    >
                                        Analyze Data <ArrowRight className="w-4 h-4" />
                                    </button>
                                ) : (
                                    <button
                                        onClick={continueWithoutHistory}
                                        className="w-full py-3 flex items-center justify-center gap-2 text-foreground-muted hover:text-foreground transition-colors"
                                    >
                                        Continue without activities <ArrowRight className="w-4 h-4" />
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {/* Step 2: Analyze */}
                {step === 2 && (
                    <div className="space-y-6 animate-fade-in">
                        <div className="text-center mb-8">
                            <h1 className="text-3xl font-bold mb-2">Your Running Profile</h1>
                            {(activitiesData?.activities?.length || 0) > 0 ? (
                                <p className="text-foreground-muted">Based on your last {activitiesData?.activities?.length} activities</p>
                            ) : (
                                <p className="text-foreground-muted">No activities found yet. We&apos;ll use default values to get you started.</p>
                            )}
                        </div>

                        <AnalyticsDashboard
                            currentVdot={statsVdot > 0 ? statsVdot : null}
                            effectiveVO2max={effectiveVO2max || undefined}
                            shapePercent={shapePercent || undefined}
                        />

                        <div className="flex justify-center mt-8">
                            <button
                                onClick={() => setStep(3)}
                                className="btn-primary py-3 px-8 flex items-center justify-center gap-2"
                            >
                                Build My Plan <ArrowRight className="w-4 h-4" />
                            </button>
                        </div>
                    </div>
                )}

                {/* Step 3: Experience Level */}
                {step === 3 && (
                    <div className="max-w-md mx-auto text-center space-y-6 animate-fade-in">
                        <div className="w-16 h-16 rounded-md bg-workout-recovery/10 text-workout-recovery flex items-center justify-center mx-auto mb-6">
                            <Zap className="w-8 h-8" />
                        </div>

                        <h1 className="text-3xl font-bold">Experience Level</h1>
                        <p className="text-foreground-muted">
                            Tell us about your running experience so we can tailor your plan.
                        </p>

                        <div className="space-y-3">
                            {[
                                { value: 'BEGINNER', label: 'Beginner', desc: 'New to running or less than 1 year' },
                                { value: 'INTERMEDIATE', label: 'Intermediate', desc: 'Running 1-3 years, regular training' },
                                { value: 'ADVANCED', label: 'Advanced', desc: '3+ years, experienced racer' },
                            ].map(({ value, label, desc }) => (
                                <button
                                    key={value}
                                    onClick={() => setExperienceLevel(value)}
                                    className={`w-full p-4 rounded-md border text-left transition-all ${
                                        experienceLevel === value
                                            ? 'border-accent-orange bg-accent-orange/10 text-foreground'
                                            : 'border-line bg-background-secondary text-foreground-muted hover:border-line-strong'
                                    }`}
                                >
                                    <div className="font-semibold">{label}</div>
                                    <div className="text-xs mt-1 opacity-70">{desc}</div>
                                </button>
                            ))}
                        </div>

                        <button
                            onClick={() => {
                                if (adjustDefaults) adjustDefaults(experienceLevel);
                                setStep(4);
                            }}
                            className="btn-primary w-full py-3 flex items-center justify-center gap-2"
                        >
                            Continue <ArrowRight className="w-4 h-4" />
                        </button>
                    </div>
                )}

                {/* Step 4: Plan Setup - Using unified PlanSetupForm */}
                {step === 4 && (
                    <div className="max-w-xl mx-auto animate-fade-in">
                        <div className="text-center mb-8">
                            <Calendar className="w-12 h-12 text-accent-orange mx-auto mb-4" />
                            <h1 className="text-3xl font-bold mb-2">Build Your Plan</h1>
                            <p className="text-foreground-muted">Set up your race goal and training preferences.</p>
                        </div>

                        <div className="glass-card p-6">
                            <PlanSetupForm
                                mode="onboarding"
                                onSuccess={() => {
                                    clearOnboardingState();
                                    router.push('/');
                                }}
                                currentVdot={statsVdot}
                                shapePercent={shapePercent}
                                initialExperienceLevel={experienceLevel}
                            />
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
