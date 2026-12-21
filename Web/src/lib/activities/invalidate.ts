import type { QueryClient } from '@tanstack/react-query';

// Prefixes cover every range, sport and page of the signed-in athlete's cache.
const summaries = [
    'activities', 'recent-activities', 'all-activities', 'race-activities',
    'chat-picker-activities', 'proactiveActivity', 'coach-dashboard-context',
    'dashboard-data', 'dashboard',
];

export function invalidateActivityQueries(client: QueryClient, change: 'metadata' | 'training' = 'training') {
    const keys = change === 'metadata' ? summaries : [
        ...summaries, 'dashboard-pmc-12w',
        'analytics-stats', 'analytics-history', 'cycling-analytics',
        'calendar-fitness-history', 'plan', 'plans', 'plan-advanced',
    ];
    // React Query reuses a pending first fetch even on invalidation. Retire
    // pre-mutation requests first so their snapshots cannot hide the write.
    return Promise.all(keys.map(async key => {
        const queryKey = [key];
        await client.cancelQueries({ queryKey, predicate: query => query.state.data === undefined });
        await client.invalidateQueries({ queryKey });
    }));
}
