/**
 * @jest-environment jsdom
 *
 * The editor's AI chat applies workout cards through one atomic request per
 * click. These tests drive the real panel: SSE reply → cards → bulk apply.
 * react-markdown is ESM-only, so the renderer is stubbed (as in other suites).
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AiChatPanel } from '../AiChatPanel';

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('../EditorMarkdown', () => ({
    EditorMarkdown: ({ children }: { children: string }) => <div data-testid="editor-markdown">{children}</div>,
}));

import { toast } from 'sonner';

const block = (customName: string, scheduledDate = '2026-12-15') => [
    '```workout',
    JSON.stringify({ action: 'add', scheduledDate, workoutType: 'RIDE', customName, targetDuration: 3600 }),
    '```',
].join('\n');

const frame = (token: string) => `data: ${JSON.stringify({ token })}\n\n`;

const reply = `## This week\n\n- Keep it **easy**\n\n${block('Ride A')}\n${block('Ride B', '2026-12-16')}`;

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

/** A streamed reply; with `gate`, the second chunk waits until it is resolved. */
function streamReply(chunks: string[], gate?: Promise<void>) {
    const encoder = new TextEncoder();
    let index = 0;
    return {
        ok: true,
        status: 200,
        body: {
            getReader: () => ({
                read: async () => {
                    if (index === 1 && gate) await gate;
                    return index < chunks.length
                        ? { done: false, value: encoder.encode(chunks[index++]) }
                        : { done: true, value: undefined };
                },
                releaseLock: () => {},
            }),
        },
    };
}

const bulkOk = (added: number) => ({
    ok: true,
    status: 201,
    json: async () => ({ success: true, added, modified: 0, deleted: 0 }),
});

const fetchMock = jest.fn();

function renderPanel() {
    render(
        <QueryClientProvider client={new QueryClient()}>
            <AiChatPanel goalId="goal-1" isOpen onClose={() => {}} />
        </QueryClientProvider>,
    );
    const input = screen.getByPlaceholderText(/Ask or upload a calendar screenshot/);
    fireEvent.change(input, { target: { value: 'Add two rides' } });
    fireEvent.keyDown(input, { key: 'Enter' });
}

const bulkCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/workouts/bulk'));

beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    global.fetch = fetchMock;
});

describe('AiChatPanel workout cards', () => {
    it('sends the prose to the Markdown renderer and applies every card in one request', async () => {
        fetchMock.mockResolvedValueOnce(streamReply([frame(reply), 'data: [DONE]\n\n'])).mockResolvedValueOnce(bulkOk(2));
        renderPanel();

        expect(await screen.findByRole('button', { name: 'Apply All (2)' })).toBeEnabled();
        // Prose keeps its Markdown for the renderer; the lifted fences are gone.
        const prose = screen.getByTestId('editor-markdown');
        expect(prose).toHaveTextContent('## This week');
        expect(prose).toHaveTextContent('Keep it **easy**');
        expect(prose).not.toHaveTextContent('```workout');
        expect(screen.getByText('Ride A')).toBeInTheDocument();
        expect(screen.getByText('Ride B')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Apply All (2)' }));

        await screen.findByRole('button', { name: 'All Applied' });
        expect(bulkCalls()).toHaveLength(1);
        const [url, init] = bulkCalls()[0];
        expect(String(url)).toBe('/api/plan-advanced/goal-1/workouts/bulk');
        expect(init.method).toBe('POST');
        expect(init.headers['Idempotency-Key']).toMatch(/^[\w-]{1,128}$/);
        expect(JSON.parse(init.body).actions).toEqual([
            expect.objectContaining({ action: 'add', customName: 'Ride A', workoutType: 'RIDE' }),
            expect.objectContaining({ action: 'add', customName: 'Ride B', scheduledDate: '2026-12-16' }),
        ]);
        // Each card switches to "Applied", so a later click cannot add it twice.
        const applied = screen.getAllByRole('button', { name: 'Applied' });
        expect(applied).toHaveLength(2);
        applied.forEach(button => expect(button).toBeDisabled());
        expect(toast.success).toHaveBeenCalledWith('Plan updated (2 added)');
    });

    it('keeps a card applied while the reply is still streaming once the reply finishes', async () => {
        const gate = deferred();
        const opening = frame(`Here you go:\n${block('Ride A')}\nNext:\n\`\`\`workout\n{"action":"add","scheduledDate":"2026-12-16"`);
        const closing = frame(`,"workoutType":"RIDE","customName":"Ride B"}\n\`\`\`\nDone.`);
        fetchMock
            .mockResolvedValueOnce(streamReply([opening, closing, 'data: [DONE]\n\n'], gate.promise))
            .mockResolvedValueOnce(bulkOk(1));
        renderPanel();

        fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
        expect(await screen.findByRole('button', { name: 'Applied' })).toBeDisabled();

        await act(async () => {
            gate.resolve();
        });

        // The finished message takes the streaming slot without resetting the card.
        expect(await screen.findByText('Ride B')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Applied' })).toBeDisabled();
        expect(screen.getAllByRole('button', { name: 'Add' })).toHaveLength(1);
        expect(screen.getByRole('button', { name: 'Apply All (1)' })).toBeEnabled();
        expect(bulkCalls()).toHaveLength(1);
    });

    it('keeps the cards applicable and surfaces the server error when the apply fails', async () => {
        const tooMany = { ok: false, status: 429, json: async () => ({ error: 'Too many requests. Please try again later.' }) };
        fetchMock
            .mockResolvedValueOnce(streamReply([frame(reply), 'data: [DONE]\n\n']))
            .mockResolvedValueOnce(tooMany)
            .mockResolvedValueOnce(bulkOk(2));
        renderPanel();

        fireEvent.click(await screen.findByRole('button', { name: 'Apply All (2)' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Too many requests. Please try again later.'));
        expect(screen.getByRole('button', { name: 'Apply All (2)' })).toBeEnabled();

        // Retrying re-sends the same key so the server replays instead of applying twice.
        fireEvent.click(screen.getByRole('button', { name: 'Apply All (2)' }));
        await screen.findByRole('button', { name: 'All Applied' });
        const [[, first], [, second]] = bulkCalls();
        expect(second.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key']);
        expect(second.body).toBe(first.body);
    });

    it('explains a revision-locked plan instead of showing a raw error code', async () => {
        fetchMock
            .mockResolvedValueOnce(streamReply([frame(reply), 'data: [DONE]\n\n']))
            .mockResolvedValueOnce({
                ok: false,
                status: 428,
                json: async () => ({ error: 'REVISION_REQUIRED', resolution: 'UPDATE_CLIENT_AND_REVIEW' }),
            });
        renderPanel();

        fireEvent.click(await screen.findByRole('button', { name: 'Apply All (2)' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        expect(jest.mocked(toast.error).mock.calls[0][0]).toContain('revision-checked edits');
        expect(screen.queryByRole('button', { name: 'All Applied' })).toBeNull();
    });

    it('evicts the cached idempotency key on 409 Conflict so retry sends a fresh key', async () => {
        fetchMock
            .mockResolvedValueOnce(streamReply([frame(reply), 'data: [DONE]\n\n']))
            .mockResolvedValueOnce({
                ok: false,
                status: 409,
                json: async () => ({ error: 'Idempotency key already used for a different edit' }),
            })
            .mockResolvedValueOnce(bulkOk(2));
        renderPanel();

        fireEvent.click(await screen.findByRole('button', { name: 'Apply All (2)' }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Idempotency key already used for a different edit'));

        fireEvent.click(screen.getByRole('button', { name: 'Apply All (2)' }));
        await screen.findByRole('button', { name: 'All Applied' });
        const [[, first], [, second]] = bulkCalls();
        expect(second.headers['Idempotency-Key']).not.toBe(first.headers['Idempotency-Key']);
    });

    it('invalidates plan caches and reports partial progress when chunk 2 of >100 cards fails', async () => {
        const queryClient = new QueryClient();
        const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');
        const manyBlocks = Array.from({ length: 102 }, (_, i) => block(`Ride ${i + 1}`)).join('\n');
        fetchMock
            .mockResolvedValueOnce(streamReply([frame(manyBlocks), 'data: [DONE]\n\n']))
            .mockResolvedValueOnce(bulkOk(100))
            .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'DB timeout' }) });

        render(
            <QueryClientProvider client={queryClient}>
                <AiChatPanel goalId="goal-1" isOpen onClose={() => {}} />
            </QueryClientProvider>,
        );
        const input = screen.getByPlaceholderText(/Ask or upload a calendar screenshot/);
        fireEvent.change(input, { target: { value: 'Add 102 rides' } });
        fireEvent.keyDown(input, { key: 'Enter' });

        fireEvent.click(await screen.findByRole('button', { name: 'Apply All (102)' }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Partially updated (100 added), then failed: DB timeout'));
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['plan-advanced', 'goal-1'] });
        expect(screen.getByRole('button', { name: 'Apply All (2)' })).toBeEnabled();
    });
});

it('preserves the draft and textarea while minimized', () => {
    const client = new QueryClient();
    const panel = (isOpen: boolean) => (
        <QueryClientProvider client={client}>
            <AiChatPanel goalId="goal-1" isOpen={isOpen} onClose={() => {}} />
        </QueryClientProvider>
    );
    const { rerender } = render(panel(true));
    const input = screen.getByPlaceholderText(/Ask or upload a calendar screenshot/);
    fireEvent.change(input, { target: { value: 'Plan next week' } });
    rerender(panel(false));
    expect(input).not.toBeVisible();
    rerender(panel(true));
    expect(screen.getByPlaceholderText(/Ask or upload a calendar screenshot/)).toBe(input);
    expect(input).toHaveValue('Plan next week');
});

it('links to new plan setup without claiming to save or clear the current plan', () => {
    render(<QueryClientProvider client={new QueryClient()}>
        <AiChatPanel goalId="goal-1" isOpen onClose={() => {}} />
    </QueryClientProvider>);
    expect(screen.getByRole('link', { name: 'Start New Plan' })).toHaveAttribute('href', '/plan-generator');
    expect(screen.queryByRole('button', { name: 'Save Plan' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
});
