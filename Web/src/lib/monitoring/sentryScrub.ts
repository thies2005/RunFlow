/**
 * Shared Sentry PII and credential scrubbing helper across client, server, and edge runtimes.
 */

const SENSITIVE_HEADER_NAMES = new Set([
    'authorization',
    'cookie',
    'set-cookie',
    'x-csrf-token',
    'x-api-key',
    'x-internal-secret',
    'x-goog-api-key',
    'proxy-authorization',
]);

const SENSITIVE_QUERY_KEYS = /(?:^|&)(token|secret|key|code|password|access_token|refresh_token)=([^&]*)/gi;

export interface ScrubbableSentryEvent {
    request?: {
        headers?: Record<string, string>;
        cookies?: Record<string, string>;
        query_string?: string | Record<string, unknown> | Array<[string, string]>;
        url?: string;
    };
    user?: {
        id?: string | number;
        email?: string | null;
        ip_address?: string | null;
        username?: string | null;
    };
}

export function scrubSentryEvent<T extends ScrubbableSentryEvent>(event: T): T {
    if (event.request?.headers) {
        for (const key of Object.keys(event.request.headers)) {
            if (SENSITIVE_HEADER_NAMES.has(key.toLowerCase())) {
                event.request.headers[key] = '[Filtered]';
            }
        }
    }

    if (event.request?.cookies) {
        for (const key of Object.keys(event.request.cookies)) {
            event.request.cookies[key] = '[Filtered]';
        }
    }

    if (typeof event.request?.query_string === 'string') {
        event.request.query_string = event.request.query_string.replace(
            SENSITIVE_QUERY_KEYS,
            (_match, k) => `${_match.startsWith('&') ? '&' : ''}${k}=[Filtered]`
        );
    } else if (event.request?.query_string && typeof event.request.query_string === 'object' && !Array.isArray(event.request.query_string)) {
        const qsObj = event.request.query_string as Record<string, unknown>;
        for (const k of Object.keys(qsObj)) {
            if (/^(token|secret|key|code|password|access_token|refresh_token)$/i.test(k)) {
                qsObj[k] = '[Filtered]';
            }
        }
    }

    if (typeof event.request?.url === 'string' && event.request.url.includes('?')) {
        const [base, qs] = event.request.url.split('?', 2);
        event.request.url = `${base}?${qs.replace(
            SENSITIVE_QUERY_KEYS,
            (_match, k) => `${_match.startsWith('&') ? '&' : ''}${k}=[Filtered]`
        )}`;
    }

    if (event.user) {
        delete event.user.email;
        delete event.user.ip_address;
        delete event.user.username;
    }

    return event;
}
