/**
 * @jest-environment node
 */
import { scrubSentryEvent } from '../sentryScrub';

describe('scrubSentryEvent (RF-36)', () => {
    it('scrubs sensitive headers, cookies, query params, and user PII', () => {
        const event = scrubSentryEvent({
            request: {
                url: 'https://runflow.schuelken.uk/api/cron?secret=mysecret&foo=bar&access_token=tok123',
                query_string: 'secret=mysecret&foo=bar&token=abc',
                headers: {
                    Authorization: 'Bearer secret-jwt',
                    cookie: 'next-auth.session-token=xyz',
                    'x-internal-secret': 'cron-123',
                    'x-goog-api-key': 'AIzaSy123',
                    'user-agent': 'Mozilla/5.0',
                },
                cookies: {
                    session: 'secret-cookie',
                },
            },
            user: {
                id: 'user-1',
                email: 'runner@example.com',
                ip_address: '203.0.113.5',
                username: 'runner',
            },
        });

        expect(event.request?.headers?.Authorization).toBe('[Filtered]');
        expect(event.request?.headers?.cookie).toBe('[Filtered]');
        expect(event.request?.headers?.['x-internal-secret']).toBe('[Filtered]');
        expect(event.request?.headers?.['x-goog-api-key']).toBe('[Filtered]');
        expect(event.request?.headers?.['user-agent']).toBe('Mozilla/5.0');
        expect(event.request?.cookies?.session).toBe('[Filtered]');
        expect(event.request?.query_string).toBe('secret=[Filtered]&foo=bar&token=[Filtered]');
        expect(event.request?.url).toBe('https://runflow.schuelken.uk/api/cron?secret=[Filtered]&foo=bar&access_token=[Filtered]');
        expect(event.user).toEqual({ id: 'user-1' });
    });
});
