'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';

export default function CookieBanner() {
    const [isVisible, setIsVisible] = useState(false);

    useEffect(() => {
        // Check local storage to see if the user has already acknowledged the banner
        const hasAcknowledged = localStorage.getItem('cookie_consent_acknowledged');
        if (!hasAcknowledged) {
            setIsVisible(true);
        }
    }, []);

    const handleAcknowledge = () => {
        localStorage.setItem('cookie_consent_acknowledged', 'true');
        setIsVisible(false);
    };

    if (!isVisible) return null;

    return (
        <div className="fixed bottom-0 [body:has([data-mobile-nav])_&]:bottom-[calc(4.25rem+env(safe-area-inset-bottom))] left-0 right-0 sm:left-auto sm:right-4 sm:bottom-4 sm:max-w-lg z-50 p-4 bg-background-secondary border-t sm:border border-line sm:rounded-md">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="flex-1 text-xs sm:text-sm text-foreground-muted">
                    <p>
                        We use strictly necessary cookies to keep you logged in and secure your session.
                        Read our <Link href="/privacy" className="text-accent-orange-text hover:underline">Privacy Policy</Link> to learn more.
                    </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    <button
                        onClick={handleAcknowledge}
                        className="btn-primary py-1.5 px-4 text-xs sm:text-sm whitespace-nowrap"
                    >
                        Got it
                    </button>
                    <button
                        onClick={handleAcknowledge}
                        className="p-1.5 text-foreground-muted hover:text-foreground transition-colors"
                        aria-label="Close banner"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>
            </div>
        </div>
    );
}
