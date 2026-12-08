'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { MobileBottomNav } from './MobileBottomNav';
import { Home, CalendarDays, BarChart3, HeartPulse, MessageSquare } from 'lucide-react';
import StravaPoweredFooter from '@/components/StravaPoweredFooter';

interface MobileSwipeLayoutProps {
    children: React.ReactNode[];
    onPageChange?: (_index: number) => void;
    onPathChange?: (_path: string) => void;
}

export function MobileSwipeLayout({ children, onPageChange, onPathChange }: MobileSwipeLayoutProps) {

    const router = useRouter();

    const tabs = useMemo(() => [
        { icon: Home, label: 'Home', path: '/' },
        { icon: CalendarDays, label: 'Calendar', path: '/calendar' },
        { icon: BarChart3, label: 'Analytics', path: '/analytics' },
        { icon: HeartPulse, label: 'Health', path: '/health' },
        { icon: MessageSquare, label: 'Coach', path: '/chat' },
    ], []);

    const paths = useMemo(() => tabs.map(t => t.path), [tabs]);

    const getIndexFromPath = useCallback((_path: string) => {
        const _index = paths.indexOf(_path);
        return _index >= 0 ? _index : 0;
    }, [paths]);

    const pathname = usePathname();

    const [activeIndex, setActiveIndex] = useState(() => getIndexFromPath(typeof window !== 'undefined' ? window.location.pathname : '/'));

    useEffect(() => {
        setActiveIndex(getIndexFromPath(pathname));
    }, [pathname, getIndexFromPath]);

    useEffect(() => {
        if (activeIndex >= paths.length) {
            setActiveIndex(0);
        }
    }, [activeIndex, paths.length]);

    useEffect(() => {
        const currentPath = paths[activeIndex] ?? '/';
        onPathChange?.(currentPath);
    }, [activeIndex, onPathChange, paths]);

    // Listen for browser navigation (like swipe-to-go-back) to update tabs natively
    useEffect(() => {
        const handlePopState = () => {
            const newIndex = getIndexFromPath(window.location.pathname);
            setActiveIndex(newIndex);
        };

        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, [getIndexFromPath]);

    // Simplified navigation - no swiping, no sliding
    const handleTabChange = useCallback((index: number) => {
        if (index >= 0 && index < paths.length && index !== activeIndex) {
            setActiveIndex(index);
            if (pathname !== paths[index]) {
                router.replace(paths[index], { scroll: false });
            }
            onPageChange?.(index);

            // If navigating to Calendar page, scroll to today
            if (paths[index] === '/calendar' || paths[index] === '/plan') {
                // Short timeout to allow React to render the new view
                setTimeout(() => {
                    const todayAnchor = document.getElementById('calendar-today-anchor') || document.getElementById('plan-today-anchor');
                    if (todayAnchor) {
                        todayAnchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                }, 100);
            }
        }
    }, [activeIndex, onPageChange, pathname, paths, router]);

    return (
        <div
            className="fixed inset-0 bg-background"
            style={{ paddingTop: 'env(safe-area-inset-top)' }}
        >
            {/* Content Container - Keeps visited tabs mounted and preserves scroll position */}
            <div className="relative h-full w-full overflow-hidden pb-[calc(80px+env(safe-area-inset-bottom))]">
                {children.map((child, idx) => {
                    const isActive = idx === activeIndex;
                    const isChatSlide = paths[idx] === '/chat';
                    return (
                        <motion.div
                            key={paths[idx] ?? idx}
                            initial={false}
                            animate={{ opacity: isActive ? 1 : 0 }}
                            transition={{ duration: 0.15 }}
                            className={isActive ? 'h-full w-full relative z-10' : 'invisible pointer-events-none absolute inset-x-0 top-0 bottom-[calc(80px+env(safe-area-inset-bottom))] z-0'}
                            aria-hidden={!isActive}
                        >
                            {isChatSlide ? (
                                <div className="h-full w-full flex flex-col overflow-hidden">
                                    {child}
                                </div>
                            ) : (
                                <div className="h-full w-full overflow-y-auto overscroll-y-contain">
                                    <div className="min-h-full">
                                        {child}
                                        {/* Strava footer at bottom */}
                                        <div className="py-6 px-4">
                                            <StravaPoweredFooter />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </motion.div>
                    );
                })}
            </div>

            {/* Bottom Navigation */}
            <MobileBottomNav
                activeIndex={activeIndex}
                onTabChange={handleTabChange}
                tabs={tabs}
            />
        </div>
    );
}

export default MobileSwipeLayout;
