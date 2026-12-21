import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { invalidateActivityQueries } from '../invalidate';

it('replaces a pending first fetch and ignores a late pre-save response', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryKey = ['activities', 'calendar', 'this-week'];
    let resolveOld!: (value: string[]) => void;
    const pending = new Promise<string[]>(resolve => { resolveOld = resolve; });
    const queryFn = jest.fn().mockReturnValueOnce(pending).mockResolvedValue(['saved']);
    const observer = new QueryObserver(client, { queryKey, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    try {
        expect(queryFn).toHaveBeenCalledTimes(1);
        const refresh = invalidateActivityQueries(client);
        // Let cancellation and invalidation run before the first request finishes.
        await new Promise(resolve => setTimeout(resolve, 0));
        resolveOld([]);
        await refresh;
        expect(queryFn).toHaveBeenCalledTimes(2);
        expect(client.getQueryData(queryKey)).toEqual(['saved']);
    } finally {
        unsubscribe();
        client.clear();
    }
});
