'use client';

import { CalendarView } from '@/components/views/CalendarView';
import { Footer } from '@/components/Footer';
import { AppTopBar } from '@/components/layout/AppTopBar';

/**
 * Standalone /calendar route.
 * Renders on both mobile and desktop.
 */
export default function CalendarPage() {
    return (
        <div className="min-h-screen bg-background flex flex-col">
            <AppTopBar />

            <div className="flex-1 flex flex-col">
                <CalendarView showHeader={false} />
            </div>

            <Footer />
        </div>
    );
}
