'use client';

import { usePathname } from 'next/navigation';
import { useDeviceType } from '@/hooks/useDeviceType';
import dynamic from 'next/dynamic';

const MobileLayout = dynamic(() => import('./mobile-layout').then(m => ({ default: m.MobileLayout })), {
    ssr: false,
    loading: () => null,
});

interface AdaptiveLayoutProps {
    children: React.ReactNode;
}

// Pages that should use the mobile swipe layout
const SWIPEABLE_PATHS = ['/', '/calendar', '/analytics', '/health', '/chat'];

export function AdaptiveLayout({ children }: AdaptiveLayoutProps) {
    const { isMobile } = useDeviceType();
    const pathname = usePathname();

    // Check if current path is one of the swipeable pages
    const isSwipeablePath = SWIPEABLE_PATHS.includes(pathname);

    // On mobile, use swipe layout for main pages
    if (isMobile && isSwipeablePath) {
        return <MobileLayout />;
    }

    // On desktop or non-swipeable pages, render immediately without a blocking splash screen
    return <>{children}</>;
}

export default AdaptiveLayout;
