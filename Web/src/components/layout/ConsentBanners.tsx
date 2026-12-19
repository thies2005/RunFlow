'use client';

import { Suspense, useCallback, useState } from 'react';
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
    const [reconsentActive, setReconsentActive] = useState(false);
    const handleActiveChange = useCallback((active: boolean) => setReconsentActive(active), []);

    return (
        <>
            <Suspense fallback={null}>
                <ReconsentBanner key={session?.user?.id} onActiveChange={handleActiveChange} />
            </Suspense>
            {!reconsentActive && <CookieBanner />}
        </>
    );
}
