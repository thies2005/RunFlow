/**
 * Sentry Edge Configuration
 * 
 * This file configures the Sentry SDK for edge runtime (middleware).
 */

import * as Sentry from "@sentry/nextjs";
import { scrubSentryEvent } from "@/lib/monitoring/sentryScrub";

Sentry.init({
    dsn: process.env.SENTRY_DSN || undefined,

    enabled: process.env.NODE_ENV === 'production' && !!process.env.SENTRY_DSN,

    // Lower sample rate for edge (middleware runs on every request)
    tracesSampleRate: 0.05, // 5% of transactions

    // Environment tag
    environment: process.env.NODE_ENV,

    beforeSend(event) {
        return scrubSentryEvent(event);
    },
});
