import type { Metadata, Viewport } from 'next';
import { Archivo, IBM_Plex_Mono } from 'next/font/google';
import './globals.css';
import { Providers } from './providers';
import { auth } from '@/auth';
import AdaptiveLayout from './adaptive-layout';
import ConsentBanners from '@/components/layout/ConsentBanners';
import { PendingConsentHandler } from '@/components/PendingConsentHandler';

const archivo = Archivo({
    subsets: ['latin'],
    display: 'swap',
    preload: true,
    variable: '--font-archivo',
    fallback: ['system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
});

const plexMono = IBM_Plex_Mono({
    subsets: ['latin'],
    weight: ['400', '500', '600'],
    display: 'swap',
    preload: true,
    variable: '--font-plex-mono',
    fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
});

export const metadata: Metadata = {
    title: 'RunFlow | Your Running Performance Dashboard',
    description: 'Runna-style training interface with Runalyze-grade analytics. Track your running performance, cross-training, and race predictions.',
    keywords: ['running', 'training', 'Strava', 'VDOT', 'marathon', 'trimp', 'fitness'],
    appleWebApp: {
        capable: true,
        statusBarStyle: "default",
        title: "RunFlow",
    },
    other: {
        'apple-mobile-web-app-capable': 'yes',
        'mobile-web-app-capable': 'yes',
    },
};

export const viewport: Viewport = {
    colorScheme: 'light dark',
    themeColor: [
        { media: '(prefers-color-scheme: light)', color: '#f3f5f7' },
        { media: '(prefers-color-scheme: dark)', color: '#0d1116' },
    ],
    interactiveWidget: 'resizes-content',
    width: 'device-width',
    initialScale: 1,
    maximumScale: 5,
};

export default async function RootLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const session = await auth().catch(() => null);

    return (
        <html lang="en" suppressHydrationWarning className={`${archivo.variable} ${plexMono.variable}`}>
            <head>
                <link rel="preconnect" href="https://fonts.googleapis.com" />
                <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
                <link rel="dns-prefetch" href="https://www.strava.com" />
                <link rel="dns-prefetch" href="https://dgalywyr863hv.cloudfront.net" />
            </head>
            <body>
                <Providers session={session}>
                    <a
                        href="#main-content"
                        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-white focus:px-4 focus:py-2 focus:text-black"
                    >
                        Skip to content
                    </a>
                    <main id="main-content" role="main">
                        <AdaptiveLayout>{children}</AdaptiveLayout>
                    </main>
                    <PendingConsentHandler />
                    <ConsentBanners />
                </Providers>
            </body>
        </html>
    );
}
