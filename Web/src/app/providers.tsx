'use client';

import { SessionProvider, useSession } from 'next-auth/react';
import type { Session } from 'next-auth';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';

import { UserMetricsProvider } from '@/components/providers/UserMetricsProvider';
import { NotificationProvider } from '@/components/providers/NotificationProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { UnitProvider } from '@/lib/units';
import { CoachDrawerProvider } from '@/components/providers/CoachDrawerProvider';

export function Providers({ children, session }: { children: React.ReactNode; session?: Session | null }) {
    return (
        <SessionProvider session={session} refetchOnWindowFocus={false} refetchWhenOffline={false}>
            <AccountBoundary>{children}</AccountBoundary>
        </SessionProvider>
    );
}

function AccountBoundary({ children }: { children: React.ReactNode }) {
    const { data: session } = useSession();
    // Reset the cache and its consumers in the same render. Even a minimized
    // Coach drawer may hold a pending prompt that must never follow an account.
    return <AccountProviders key={session?.user?.id ?? 'guest'}>{children}</AccountProviders>;
}

function AccountProviders({ children }: { children: React.ReactNode }) {
    const [queryClient] = useState(() => new QueryClient({
        defaultOptions: {
            queries: {
                staleTime: 5 * 60 * 1000, // 5 minutes - prevents re-fetching during navigation
                gcTime: 10 * 60 * 1000,   // 10 minutes garbage collection
                refetchOnWindowFocus: false,
                refetchOnReconnect: false,
            },
        },
    }));

    return (
        <QueryClientProvider client={queryClient}>
            <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
                <UnitProvider>
                    <NotificationProvider>
                        <UserMetricsProvider>
                            <CoachDrawerProvider>
                                {children}
                            </CoachDrawerProvider>
                        </UserMetricsProvider>
                    </NotificationProvider>
                </UnitProvider>
            </ThemeProvider>
        </QueryClientProvider>
    );
}
