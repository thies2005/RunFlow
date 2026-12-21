'use client';

import Link from 'next/link';
import { athleteRead } from '@/lib/activities/account';
import { useQuery } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { Trophy, Zap, Calendar, Lock, ChevronRight, Brain, FileSpreadsheet, BarChart3, Layers } from 'lucide-react';

function FeatureCard({ icon: Icon, title, description }: { icon: typeof Zap; title: string; description: string }) {
    return (
        <div className="bg-background-secondary border border-glass-border rounded-md p-4 text-left">
            <div className="w-8 h-8 rounded-md bg-background-tertiary flex items-center justify-center mb-3">
                <Icon className="w-4 h-4 text-accent-orange" />
            </div>
            <h3 className="text-xs font-semibold text-foreground mb-1">{title}</h3>
            <p className="text-[11px] text-foreground-muted leading-relaxed">{description}</p>
        </div>
    );
}

function PremiumUpsell({ isUnauthenticated = false }: { isUnauthenticated?: boolean }) {
    return (
        <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
            <div className="max-w-lg w-full space-y-8">
                <div className="text-center space-y-3">
                    <div className="w-16 h-16 rounded-md bg-accent-orange/10 border border-accent-orange/30 flex items-center justify-center mx-auto">
                        <Lock className="w-8 h-8 text-accent-orange" />
                    </div>
                    <div>
                        <h1 className="text-xl font-bold text-foreground flex items-center justify-center gap-2">
                            <Trophy className="w-5 h-5 text-accent-orange" />
                            Advanced Plan Builder
                        </h1>
                        <p className="text-sm text-foreground-muted mt-2">
                            Premium training planning with AI-powered analysis
                        </p>
                    </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <FeatureCard
                        icon={Layers}
                        title="Full Plan Builder"
                        description="Drag & drop editor with multi-goal timeline, sub-goals, and periodization."
                    />
                    <FeatureCard
                        icon={Brain}
                        title="AI Analysis"
                        description="Get AI-powered plan scoring, risk flags, and personalized suggestions."
                    />
                    <FeatureCard
                        icon={FileSpreadsheet}
                        title="CSV Import/Export"
                        description="Import from TrainingPeaks & FinalSurge. Export in any format."
                    />
                    <FeatureCard
                        icon={BarChart3}
                        title="Progress Tracking"
                        description="Race readiness predictions, volume tracking, and fitness progress."
                    />
                </div>

                <div className="bg-background-secondary border border-glass-border rounded-md p-4 text-left space-y-2.5">
                    <h3 className="text-xs font-semibold text-foreground-secondary">Also includes:</h3>
                    <ul className="space-y-1.5">
                        {[
                            'Interval progression builder with structured steps',
                            'Advanced pace profiles per training phase',
                            'Mass edit operations (scale, shift, move)',
                            'Template system for week patterns',
                            'Keyboard shortcuts for power users',
                            'Plan snapshots and undo history',
                        ].map((f) => (
                            <li key={f} className="flex items-start gap-2 text-xs text-foreground-muted">
                                <ChevronRight className="w-3 h-3 text-accent-orange mt-0.5 shrink-0" />
                                {f}
                            </li>
                        ))}
                    </ul>
                </div>

                <div className="flex flex-col gap-2">
                    <Link
                        href={isUnauthenticated ? '/login' : '/support'}
                        className="w-full px-4 py-2.5 rounded-md bg-accent-orange hover:bg-accent-orange/85 text-white font-medium text-sm transition-colors text-center"
                    >
                        {isUnauthenticated ? 'Sign in to continue' : 'Contact Support for Access'}
                    </Link>
                    <Link
                        href="/plan"
                        className="w-full px-4 py-2 rounded-md border border-foreground/20 text-foreground-secondary hover:text-foreground hover:border-foreground/30 text-xs transition-colors text-center"
                    >
                        Back to Training Plan
                    </Link>
                </div>
            </div>
        </div>
    );
}

export default function PlanAdvancedLayout({ children }: { children: React.ReactNode }) {
    const { data: session, status } = useSession();

    const { data: userTier, isLoading } = useQuery<{ tier: string; isAdmin: boolean }>({
        queryKey: ['user-tier', session?.user?.id],
        queryFn: async ({ signal }) => {
            const res = await fetch('/api/plans?parentOnly=true', athleteRead(session?.user?.id, signal));
            if (res.status === 403) return { tier: 'none', isAdmin: false };
            if (res.ok) return { tier: 'ok', isAdmin: false };
            throw new Error('Failed to check plan access');
        },
        staleTime: 1000 * 60 * 5,
        retry: false,
        enabled: status === 'authenticated',
    });

    if (status === 'loading' || (status === 'authenticated' && isLoading)) {
        return (
            <div className="min-h-screen bg-background flex items-center justify-center">
                <div className="w-6 h-6 border-2 border-foreground/25 border-t-foreground rounded-full animate-spin" />
            </div>
        );
    }

    if (status === 'unauthenticated') {
        return <PremiumUpsell isUnauthenticated />;
    }

    if (!userTier) return <p role="alert">Could not check plan access. Check your account and reload the page.</p>;

    if (userTier.tier === 'none') {
        return <PremiumUpsell />;
    }

    return <>{children}</>;
}
