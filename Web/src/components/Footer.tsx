import React from 'react';
import packageInfo from '../../package.json';
import Link from 'next/link';
import { PoweredByStravaLogo } from './StravaLogos';

export const Footer: React.FC = () => {
    return (
        <footer className="border-t border-line mt-12 py-6">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
                    <PoweredByStravaLogo className="h-4" />
                    <span className="text-line-strong text-xs" aria-hidden="true">/</span>
                    <Link href="/support" className="text-foreground-muted hover:text-foreground text-xs transition-colors no-underline hover:underline">
                        Support
                    </Link>
                    <Link href="/privacy" className="text-foreground-muted hover:text-foreground text-xs transition-colors no-underline hover:underline">
                        Privacy
                    </Link>
                    <Link href="/terms" className="text-foreground-muted hover:text-foreground text-xs transition-colors no-underline hover:underline">
                        Terms
                    </Link>
                    <Link href="/impressum" className="text-foreground-muted hover:text-foreground text-xs transition-colors no-underline hover:underline">
                        Impressum
                    </Link>
                </div>
                <span className="text-foreground-muted text-xs font-mono tabular-nums">RunFlow · v{packageInfo.version}</span>
            </div>
        </footer>
    );
};
