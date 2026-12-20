'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clearAccountPreferences, privacySource } from '@/lib/pwa/authCacheEviction';
import { useSession } from 'next-auth/react';
import ReconsentBanner from '@/components/layout/ReconsentBanner';
import CookieBanner from '@/components/CookieBanner';

/**
 * Both banners anchor to the bottom of the viewport, so rendering them at the
 * same time makes them stack on top of each other. While the GDPR reconsent
 * banner is up, it wins and the cookie notice waits.
 */
export default function ConsentBanners() {
    const { data: session } = useSession();
    const queryClient = useQueryClient();
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        if (!session?.user?.id || typeof BroadcastChannel === 'undefined') return;
        let channel: BroadcastChannel;
        try { channel = new BroadcastChannel('runflow-privacy'); } catch { return; }
        channel.onmessage = ({ data }) => {
            if (data?.source === privacySource) return;
            if (data?.type === 'signout') {
                clearAccountPreferences();
                queryClient.clear();
                return;
            }
            if (data?.type !== 'withdrawal' || data.userId !== session.user.id) return;
            clearAccountPreferences();
            setRevision(value => value + 1);
            // Refresh active views without destroying unrelated in-memory drafts.
            void queryClient.invalidateQueries();
        };
        return () => channel.close();
    }, [session?.user?.id, queryClient]);
    const [reconsentActive, setReconsentActive] = useState(false);
    const handleActiveChange = useCallback((active: boolean) => setReconsentActive(active), []);

    return (
        <>
            <Suspense fallback={null}>
                <ReconsentBanner key={session?.user?.id + '-' + revision} onActiveChange={handleActiveChange} />
            </Suspense>
            {!reconsentActive && <CookieBanner />}
        </>
    );
}
