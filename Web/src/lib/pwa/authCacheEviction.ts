// Evict personal data cached by older workers before navigating on sign-out.
// The current worker uses network-only routes for private APIs and documents.

/**
 * Cache Storage buckets that can hold personalized (auth-bound) content.
 * Must stay in sync with the runtimeCaching cacheName entries in
 * next.config.mjs and public/sw-auth-guard.js. Static asset caches are
 * account-independent.
 */
export const AUTH_BOUND_RUNTIME_CACHES = ['apis', 'pages', 'next-data', 'start-url'];

/** Message type understood by the sw-auth-guard.js service-worker script. */
export const EVICT_AUTH_CACHES_MESSAGE = 'RUNFLOW_EVICT_AUTH_CACHES';

export async function evictAuthBoundCaches(): Promise<void> {
    if (typeof window === 'undefined' || typeof caches === 'undefined') {
        return;
    }
    try {
        const keys = await caches.keys();
        await Promise.all(
            keys
                .filter((key) => AUTH_BOUND_RUNTIME_CACHES.includes(key))
                .map((key) => caches.delete(key))
        );
        // Belt and braces: ask the controlling service worker to evict from
        // its own context too (covers browsers where the document lost
        // controller state mid-logout). Handled by Web/public/sw-auth-guard.js.
        navigator.serviceWorker?.controller?.postMessage({
            type: EVICT_AUTH_CACHES_MESSAGE,
        });
    } catch {
        // Best effort: cache eviction must never block sign-out.
    }
}
