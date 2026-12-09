'use client';

import { Suspense, useEffect } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { AppTopBar } from '@/components/layout/AppTopBar';
import { AppSettingsSubPage } from '@/components/settings/AppSettingsSubPage';
import { BiometricsSubPage } from '@/components/settings/BiometricsSubPage';
import { ConnectionsSubPage } from '@/components/settings/ConnectionsSubPage';
import { HrZonesSubPage } from '@/components/settings/HrZonesSubPage';
import { GearManager } from '@/components/gear/GearManager';

const tabs = [
    { id: 'biometrics', label: 'Biometrics', Content: BiometricsSubPage },
    { id: 'hr-zones', label: 'Heart Rate & Power Zones', Content: HrZonesSubPage },
    { id: 'gear', label: 'Gear & Shoes', Content: GearManager },
    { id: 'connections', label: 'Connections', Content: ConnectionsSubPage },
    { id: 'app-settings', label: 'App Settings', Content: AppSettingsSubPage },
];

function SettingsWorkspace() {
    const { status } = useSession();
    const router = useRouter();
    const searchParams = useSearchParams();
    const query = searchParams.toString();
    const activeTab = tabs.find(tab => tab.id === searchParams.get('tab')) ?? tabs[0];
    const { Content } = activeTab;

    useEffect(() => {
        if (status === 'unauthenticated') {
            const callbackUrl = query ? `/settings?${query}` : '/settings';
            router.replace(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
        }
    }, [status, router, query]);

    if (status !== 'authenticated') return null;

    function tabHref(id: string) {
        const params = new URLSearchParams(query);
        params.set('tab', id);
        return `/settings?${params}`;
    }

    return (
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
            <h1 className="mb-4 text-2xl font-bold text-foreground">Settings</h1>
            <div className="flex flex-col gap-4 md:flex-row md:items-start">
                <nav aria-label="Settings sections" className="flex gap-1 overflow-x-auto rounded-md border border-line bg-background-secondary p-1 md:w-56 md:shrink-0 md:flex-col">
                    {tabs.map(tab => (
                        <Link
                            key={tab.id}
                            href={tabHref(tab.id)}
                            scroll={false}
                            aria-current={tab.id === activeTab.id ? 'page' : undefined}
                            className={`shrink-0 whitespace-nowrap rounded-sm px-3 py-2 text-sm md:whitespace-normal ${
                                tab.id === activeTab.id
                                    ? 'bg-surface-hover font-semibold text-foreground'
                                    : 'text-foreground-muted hover:bg-surface-hover hover:text-foreground'
                            }`}
                        >
                            {tab.label}
                        </Link>
                    ))}
                </nav>
                <section aria-label={activeTab.label} className="min-w-0 flex-1 rounded-md border border-line bg-background-secondary">
                    <Content key={activeTab.id} onBack={() => router.push(tabHref(tabs[0].id), { scroll: false })} />
                </section>
            </div>
        </div>
    );
}

export default function SettingsPage() {
    return (
        <>
            <AppTopBar />
            <Suspense fallback={null}>
                <SettingsWorkspace />
            </Suspense>
        </>
    );
}
