'use client';

import { athleteRead } from '@/lib/activities/account';
import { useQuery } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export default function PlanAdvancedPage() {
    const router = useRouter();

    const { data: session } = useSession();
    const { data, isError } = useQuery<{ goals: Array<{ id: string; isActive: boolean; deletedAt?: string | null }> }>({
        queryKey: ['plans', { parentOnly: true }, session?.user?.id],
        queryFn: async ({ signal }) => {
            const res = await fetch('/api/plans?parentOnly=true', athleteRead(session?.user?.id, signal));
            if (!res.ok) throw new Error('Failed to fetch plans');
            return res.json();
        },
        staleTime: 0,
        gcTime: 0,
        refetchOnMount: 'always',
    });

    useEffect(() => {
        if (data) {
            const activePlan = data.goals?.find((p: any) => p.isActive && !p.deletedAt);
            if (activePlan) {
                router.replace(`/plan-advanced/${activePlan.id}`);
            } else {
                // No active plan — redirect to normal plan creation flow
                router.replace('/onboarding?step=4');
            }
        }
    }, [data, router]);

    if (isError) return <p role="alert">Could not load plans. Check your account and reload the page.</p>;

    return (
        <div className="min-h-screen bg-background flex items-center justify-center">
            <div className="w-6 h-6 border-2 border-foreground/25 border-t-foreground rounded-full animate-spin" />
        </div>
    );
}
