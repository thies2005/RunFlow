'use client';

import { SessionProvider } from 'next-auth/react';
import type { Session } from 'next-auth';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';

import { UserMetricsProvider } from '@/components/providers/UserMetricsProvider';
import { NotificationProvider } from '@/components/providers/NotificationProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { UnitProvider } from '@/lib/units';
import { CoachDrawerProvider } from '@/components/providers/CoachDrawerProvider';

export function Providers({ children, session }: { children: React.ReactNode; session?: Session | null }) {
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
        <SessionProvider session={session} refetchOnWindowFocus={false} refetchWhenOffline={false}>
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
        </SessionProvider>
    );
}
