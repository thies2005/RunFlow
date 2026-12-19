import path from "node:path";
import { fileURLToPath } from "node:url";
import withPWA from "@ducanh2912/next-pwa";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const withPWAConfig = withPWA({
    dest: "public",
    // Both the home document and the App Router layout include the signed-in session.
    cacheStartUrl: false,
    dynamicStartUrl: false,
    cacheOnFrontEndNav: false,
    aggressiveFrontEndNavCaching: false,
    // Avoid wiping unsaved form edits or hijacking in-flight navigations on network flaps.
    reloadOnOnline: false,
    disable: process.env.NODE_ENV === "development",
    extendDefaultRuntimeCaching: true,
    publicExcludes: ["!index.html"],
    fallbacks: {
        document: "/offline.html",
    },
    workboxOptions: {
        // Keep private API responses out of runtime caches, even during upgrades.
        importScripts: ["/push-sw.js", "/sw-auth-guard.js"],
        skipWaiting: true,
        clientsClaim: true,
        disableDevLogs: true,
        runtimeCaching: [
            {
                urlPattern: ({ request, url }) => request.mode === "navigate"
                    && url.origin === self.origin && !url.pathname.startsWith("/api/"),
                handler: "NetworkOnly",
                options: { precacheFallback: { fallbackURL: "/offline.html" } },
            },
            {
                urlPattern: /^https:\/\/fonts\.(?:gstatic)\.com\/.*/i,
                handler: "CacheFirst",
                options: {
                    cacheName: "google-fonts-webfonts",
                    expiration: {
                        maxEntries: 4,
                        maxAgeSeconds: 365 * 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /^https:\/\/fonts\.(?:googleapis)\.com\/.*/i,
                handler: "StaleWhileRevalidate",
                options: {
                    cacheName: "google-fonts-stylesheets",
                    expiration: {
                        maxEntries: 4,
                        maxAgeSeconds: 7 * 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /\.(?:eot|otf|ttc|ttf|woff|woff2|font.css)$/i,
                handler: "StaleWhileRevalidate",
                options: {
                    cacheName: "static-font-assets",
                    expiration: {
                        maxEntries: 4,
                        maxAgeSeconds: 7 * 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /\.(?:jpg|jpeg|gif|png|svg|ico|webp)$/i,
                handler: "StaleWhileRevalidate",
                options: {
                    cacheName: "static-image-assets",
                    expiration: {
                        maxEntries: 64,
                        maxAgeSeconds: 30 * 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /\/_next\/image\?url=.+$/i,
                handler: "StaleWhileRevalidate",
                options: {
                    cacheName: "next-image",
                    expiration: {
                        maxEntries: 64,
                        maxAgeSeconds: 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /\.(?:mp3|wav|ogg)$/i,
                handler: "CacheFirst",
                options: {
                    rangeRequests: true,
                    cacheName: "static-audio-assets",
                    expiration: {
                        maxEntries: 32,
                        maxAgeSeconds: 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /\.(?:js)$/i,
                handler: "StaleWhileRevalidate",
                options: {
                    cacheName: "static-js-assets",
                    expiration: {
                        maxEntries: 32,
                        maxAgeSeconds: 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /\.(?:css|less)$/i,
                handler: "StaleWhileRevalidate",
                options: {
                    cacheName: "static-style-assets",
                    expiration: {
                        maxEntries: 32,
                        maxAgeSeconds: 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: /\/_next\/data\/.+\/.+\.json$/i,
                handler: "NetworkOnly",
            },
            {
                urlPattern: /\.(?:json|xml|csv)$/i,
                handler: "NetworkFirst",
                options: {
                    cacheName: "static-data-assets",
                    expiration: {
                        maxEntries: 32,
                        maxAgeSeconds: 24 * 60 * 60,
                    },
                },
            },
            {
                urlPattern: ({ url }) => {
                    const isSameOrigin = self.origin === url.origin;
                    if (!isSameOrigin) {
                        return false;
                    }

                    return url.pathname.startsWith("/api/");
                },
                handler: "NetworkOnly",
            },
            {
                urlPattern: ({ url }) => {
                    const isSameOrigin = self.origin === url.origin;
                    if (!isSameOrigin) {
                        return false;
                    }

                    return !url.pathname.startsWith("/api/");
                },
                handler: "NetworkOnly",
            },
        ],
    },
});

const skipBuildChecks = process.env.NEXT_SKIP_TYPECHECK === "1";

/** @type {import('next').NextConfig} */
const nextConfig = {
    output: "standalone",
    outputFileTracingRoot: __dirname,
    compress: true,
    eslint: {
        ignoreDuringBuilds: skipBuildChecks,
    },
    typescript: {
        ignoreBuildErrors: skipBuildChecks,
    },
    experimental: {
        webpackBuildWorker: true,
        parallelServerBuildTraces: true,
        cpus: Number(process.env.NEXT_BUILD_CPUS) || 2,
        optimizePackageImports: [
            "lucide-react",
            "date-fns",
            "@tanstack/react-query",
            "recharts",
            "framer-motion",
            "react-markdown",
            "dompurify",
            "rehype-raw",
            "rehype-sanitize",
            "remark-gfm",
            "sonner",
            "js-tiktoken",
        ],
    },
    images: {
        remotePatterns: [
            {
                protocol: "https",
                hostname: "dgalywyr863hv.cloudfront.net",
                pathname: "/pictures/**",
            },
            {
                protocol: "https",
                hostname: "*.strava.com",
            },
            {
                protocol: "https",
                hostname: "lh3.googleusercontent.com",
            },
            {
                protocol: "https",
                hostname: "avatars.githubusercontent.com",
            },
        ],
    },
    async headers() {
        return [
            {
                source: "/(.*)",
                headers: [
                    { key: "X-Content-Type-Options", value: "nosniff" },
                    { key: "X-Frame-Options", value: "DENY" },
                    { key: "X-XSS-Protection", value: "1; mode=block" },
                    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
                    { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
                    { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
                    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
                    { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
                    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
                ],
            },
        ];
    },
    async rewrites() {
        return [
            { source: '/api/mobile/v1/health/daily', destination: '/api/health/daily' },
            { source: '/api/mobile/v1/health/daily/:path*', destination: '/api/health/daily/:path*' },
            { source: '/api/mobile/v1/nutrition/:path*', destination: '/api/health/nutrition/:path*' },
            { source: '/api/mobile/v1/supplements/:path*', destination: '/api/health/supplements/:path*' },
            { source: '/api/mobile/v1/fasting/:path*', destination: '/api/health/fasting/:path*' },
            { source: '/api/mobile/v1/body-composition', destination: '/api/health/body-composition' },
            { source: '/api/mobile/v1/health/sync-batch', destination: '/api/health/sync-batch' },
            { source: '/api/mobile/v1/health/insights/:path*', destination: '/api/health/insights/:path*' },
            { source: '/api/mobile/v1/health/history', destination: '/api/health/history' },
            { source: '/api/mobile/v1/health/nutrition-analytics', destination: '/api/health/nutrition/analytics' },
            { source: '/api/mobile/v1/health/supplement-analytics', destination: '/api/health/supplements/analytics' },
        ];
    },
};

export default withPWAConfig(nextConfig);
