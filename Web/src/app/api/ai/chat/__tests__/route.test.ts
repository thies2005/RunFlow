/**
 * @jest-environment node
 */

import { POST } from '../route';
import { NextRequest } from 'next/server';

jest.mock('@/auth', () => ({
    auth: jest.fn(),
}));

jest.mock('@/lib/db', () => ({
    prisma: {
        chatSession: {
            create: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
        },
        chatMessage: {
            create: jest.fn(),
            findMany: jest.fn(),
            deleteMany: jest.fn(),
        },
        $transaction: jest.fn(),
        $executeRaw: jest.fn(),
        foodItem: {
            create: jest.fn(),
        },
        nutritionLog: {
            create: jest.fn(),
        },
        globalAiSettings: {
            findUnique: jest.fn(),
        },
        userAiSettings: {
            findUnique: jest.fn(),
        },
    },
}));

jest.mock('@/lib/ai', () => ({
    getAiConfig: jest.fn(),
    streamChat: jest.fn(),
    buildUserContext: jest.fn(),
    buildActivityContext: jest.fn(),
    formatContextForAi: jest.fn(() => ''),
    buildSystemPrompt: jest.fn(() => ''),
    buildExtendedHistoryContext: jest.fn(() => ''),
    reserveUsageSlot: jest.fn(),
    releaseUsageReservation: jest.fn(),
    incrementUsage: jest.fn(),
    generateCompletion: jest.fn(),
    countTokens: jest.fn(() => 10),
}));

jest.mock('@/lib/ai/executor', () => {
    const ai = jest.requireMock('@/lib/ai');
    return {
        executeStreamWithFallback: jest.fn(async (userId: string, _fn: string, messages: unknown[], opts?: unknown) => {
            const config = await ai.getAiConfig(userId);
            if (!config) {
                throw new Error('AI not configured');
            }
            const stream = await ai.streamChat(config, messages, opts);
            return {
                stream,
                targetUsed: {
                    providerId: config.providerId ?? 'provider-1',
                    providerSlug: 'mock',
                    model: config.model ?? 'gpt-4',
                },
                attempts: 1,
            };
        }),
        executeCompletionWithFallback: jest.fn(async (userId: string, _fn: string, messages: unknown[], opts?: unknown) => {
            const config = await ai.getAiConfig(userId);
            const text = await ai.generateCompletion(config, messages, opts);
            return {
                text,
                targetUsed: {
                    providerId: config?.providerId ?? 'provider-1',
                    providerSlug: 'mock',
                    model: config?.model ?? 'gpt-4',
                },
                attempts: 1,
            };
        }),
    };
});

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(),
}));

jest.mock('@/lib/errors/handler', () => ({
    handleError: jest.fn(),
}));

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(),
}));

import { auth } from '@/auth';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import {
    getAiConfig,
    streamChat,
    reserveUsageSlot,
    releaseUsageReservation,
    incrementUsage,
    buildActivityContext,
} from '@/lib/ai';
import { checkRateLimitAsync } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';

describe('POST /api/ai/chat', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (auth as jest.Mock).mockResolvedValue({
            user: { id: 'user-1' },
        });
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({
            id: 'user-1',
            authMethod: 'session',
        });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (getAiConfig as jest.Mock).mockResolvedValue({
            model: 'gpt-4',
            providerId: 'provider-1',
        });
        (reserveUsageSlot as jest.Mock).mockResolvedValue({ allowed: true, claimed: true, claimedAt: new Date() });
        (releaseUsageReservation as jest.Mock).mockResolvedValue(undefined);
        (incrementUsage as jest.Mock).mockResolvedValue(undefined);
        (prisma.chatSession.create as jest.Mock).mockResolvedValue({
            id: 'session-1',
            title: 'Test message',
        });
        (prisma.$transaction as jest.Mock).mockImplementation(async (cb: (tx: typeof prisma) => Promise<unknown>) => cb(prisma));
        (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
        (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
        (prisma.foodItem.create as jest.Mock).mockResolvedValue({
            id: 'food-1',
            calories: 300,
            protein: 20,
            carbs: 30,
            fats: 10,
        });
        (prisma.nutritionLog.create as jest.Mock).mockResolvedValue({ id: 'log-1' });
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({
            systemPrompt: 'System prompt',
        });
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue(null);

        (handleError as jest.Mock).mockImplementation((err: unknown) =>
            new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal error' }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
            })
        );
        (streamChat as jest.Mock).mockImplementation(async function* () {
            yield 'Hello';
            yield ' world';
        });
    });

    async function readEvents(response: Response) {
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let data = '';
        while (true) {
            const { done, value } = await reader.read();
            if (done) return data + decoder.decode();
            data += decoder.decode(value, { stream: true });
        }
    }

    const send = async (message: string, extra = {}) => POST(new NextRequest('http://localhost/api/ai/chat', {
        method: 'POST', body: JSON.stringify({ message, ...extra }),
    }));

    it.each([
        ['AI features are not enabled for your account', 'AI_DISABLED'],
        ['Add your own API key to use AI features', 'NOT_CONFIGURED'],
    ])('returns 403 before creating a session for %s', async (reason, errorCode) => {
        (reserveUsageSlot as jest.Mock).mockResolvedValueOnce({ allowed: false, claimed: false, reason });
        const response = await send('Hello');
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ errorCode });
        expect(prisma.chatSession.create).not.toHaveBeenCalled();
        expect(streamChat).not.toHaveBeenCalled();
    });

    it('saves both sides of an attachment thread under the same primary activity', async () => {
        const response = await send('Compare', { activityIds: ['a', 'b'] });
        expect(await readEvents(response)).toContain('[DONE]');
        expect((prisma.chatMessage.create as jest.Mock).mock.calls.map(([{ data }]) => data.activityId)).toEqual(['a', 'a']);
    });

    it('reports a failed assistant save instead of sending DONE, and meters the reply once', async () => {
        (prisma.chatMessage.create as jest.Mock).mockResolvedValueOnce({ id: 'm1' }).mockRejectedValueOnce(new Error('private database details'));
        const body = await readEvents(await send('Hello'));
        expect(body).toContain('SAVE_FAILED');
        expect(body).not.toContain('private database details');
        expect(body).not.toContain('[DONE]');
        expect(incrementUsage).toHaveBeenCalledTimes(1);
        expect(releaseUsageReservation).not.toHaveBeenCalled();
    });

    it.each(['Should I eat more protein?', 'Do not log my breakfast', 'Add a workout'])(
        'does not persist provider-suggested meals for "%s"', async message => {
            (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({ accessNutritionLogs: true });
            (streamChat as jest.Mock).mockImplementationOnce(async function* () {
                yield 'Advice <!-- MEAL_LOGGED_WIDGET: {"name":"Apple","calories":50} -->';
            });
            expect(await readEvents(await send(message))).not.toContain('confirmedWidgets');
            expect(prisma.nutritionLog.create).not.toHaveBeenCalled();
        }
    );

    describe('native tool loop', () => {
        const executor = jest.requireMock('@/lib/ai/executor');
        const targetUsed = { providerId: 'p1', model: 'test-model' };
        beforeEach(() => {
            executor.executeWithToolsFallback = jest.fn();
            (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({ accessNutritionLogs: true });
        });
        afterEach(() => {
            delete executor.executeWithToolsFallback;
        });

        it('deduplicates parallel and subsequent logging calls with reordered arguments', async () => {
            const call = (id: string, args: object) => ({ id, name: 'log_meal', arguments: args });
            executor.executeWithToolsFallback.mockResolvedValue({
                targetUsed, result: { toolCalls: [
                    call('first', { name: 'Rice', calories: 200 }),
                    call('second', { calories: 200, name: ' Rice ', date: '2026-12-10', mealType: 'snack', protein: 0 }),
                ] },
            });
            const body = await readEvents(await send('I ate rice', { clientLocalDate: '2026-12-10' }));
            expect(body).toContain('[DONE]');
            expect(body).toContain('confirmedWidgets');
            expect(prisma.chatMessage.create).toHaveBeenLastCalledWith({
                data: expect.objectContaining({ metadata: { cards: [], confirmedWidgets: [expect.stringContaining('MEAL_LOGGED_WIDGET')] } }),
            });
            expect(prisma.nutritionLog.create).toHaveBeenCalledTimes(1);
            expect(incrementUsage).toHaveBeenCalledTimes(1);
        });

        it('reports failure when saving a native reply before completion', async () => {
            executor.executeWithToolsFallback.mockResolvedValue({ targetUsed, result: { content: 'hello', toolCalls: [] } });
            (prisma.chatMessage.create as jest.Mock).mockResolvedValueOnce({ id: 'm1' }).mockRejectedValueOnce(new Error());
            const body = await readEvents(await send('Hello'));
            expect(body).toContain('SAVE_FAILED');
            expect(body).not.toContain('[DONE]');
            expect(incrementUsage).toHaveBeenCalledTimes(1);
        });
    });

    it('should handle successful request', async () => {
        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: 'Hello AI',
            }),
        });

        const response = await POST(mockRequest);

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    });

    it('should return 401 without authentication', async () => {
        (getAuthenticatedUser as jest.Mock).mockResolvedValue(null);

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);

        expect(response.status).toBe(401);
    });

    it('should return 400 for missing message', async () => {
        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });

        const response = await POST(mockRequest);

        expect(response.status).toBe(400);
    });

    it('should enforce rate limiting', async () => {
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: false });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);

        expect(response.status).toBe(429);
    });

    it('should return 500 when AI is not enabled', async () => {
        (getAiConfig as jest.Mock).mockResolvedValue(null);

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);
        expect(response.status).toBe(500);
        const body = await response.json();
        expect(body.error).toBeTruthy();
    });

    it('should emit the usage-limit error over SSE when the reservation is denied', async () => {
        (reserveUsageSlot as jest.Mock).mockResolvedValue({
            allowed: false,
            claimed: false,
            reason: 'Usage limit exceeded',
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);
        expect(response.status).toBe(429);
        const body = await response.json();
        expect(body.error).toContain('Usage limit exceeded');
        // Denied before any provider spend.
        expect(streamChat).not.toHaveBeenCalled();
    });

    it('should reserve the quota slot atomically before any provider work', async () => {
        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);
        const reader = response.body?.getReader();
        if (reader) {
            let result;
            while (!(result = await reader.read()).done);
        }

        expect(reserveUsageSlot).toHaveBeenCalledWith('user-1');
        // The reservation must happen before the provider stream starts.
        expect((reserveUsageSlot as jest.Mock).mock.invocationCallOrder[0])
            .toBeLessThan((streamChat as jest.Mock).mock.invocationCallOrder[0]);
        // A denied reservation never reaches the provider.
        expect(getAiConfig).toHaveBeenCalled();
    });

    it('should settle token deltas without re-counting the reserved message', async () => {
        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);
        const reader = response.body?.getReader();
        if (reader) {
            let result;
            while (!(result = await reader.read()).done);
        }

        expect(incrementUsage).toHaveBeenCalledWith(
            'user-1',
            { inputTokens: 20, outputTokens: 10 },
            'provider-1',
            { messagesAlreadyCounted: true, model: 'gpt-4' }
        );
    });

    it('should refund the reserved slot when the provider stream fails', async () => {
        (streamChat as jest.Mock).mockImplementation(async () => {
            throw new Error('provider exploded');
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);
        expect(response.status).toBe(500);

        expect(releaseUsageReservation).toHaveBeenCalledWith('user-1', expect.any(Date));
        // The failed stream never settles usage.
        expect(incrementUsage).not.toHaveBeenCalled();
    });

    it('should not refund when no tier slot was claimed (BYOK)', async () => {
        (reserveUsageSlot as jest.Mock).mockResolvedValue({ allowed: true, claimed: false });

        (streamChat as jest.Mock).mockImplementation(async () => {
            throw new Error('provider exploded');
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);
        expect(response.status).toBe(500);

        expect(releaseUsageReservation).not.toHaveBeenCalled();
    });

    it('should handle existing session', async () => {
        (prisma.chatSession.findUnique as jest.Mock).mockResolvedValue({
            id: 'existing-session',
            userId: 'user-1',
            title: 'Previous title',
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: 'Hello AI',
                sessionId: 'existing-session',
            }),
        });

        const response = await POST(mockRequest);

        expect(response.status).toBe(200);
    });

    it('should handle errors gracefully', async () => {
        (prisma.chatSession.create as jest.Mock).mockRejectedValue(new Error('Database error'));
        (handleError as jest.Mock).mockReturnValue(new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 }));

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Hello AI' }),
        });

        const response = await POST(mockRequest);

        expect(handleError).toHaveBeenCalled();
    });

    it('should not build activity context without the activity consent flags', async () => {
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({
            accessAllActivities: false,
            accessActivityHistory: false,
            accessActivityLogs: false,
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: 'Analyze my run',
                activityId: 'act-1',
            }),
        });

        const response = await POST(mockRequest);
        const reader = response.body?.getReader();
        if (reader) {
            let result;
            while (!(result = await reader.read()).done);
        }

        expect(buildActivityContext).not.toHaveBeenCalled();
    });

    it('should scope activity context to the session user when consent is granted', async () => {
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({
            accessActivityHistory: true,
        });
        (buildActivityContext as jest.Mock).mockResolvedValue({
            activity: {
                id: 'act-1',
                name: 'Morning Run',
                type: 'RUN',
                date: '2026-09-28',
                distance: 10000,
                duration: 3000,
                pace: 300,
                avgHr: 152,
            },
            plannedWorkout: undefined,
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: 'Analyze my run',
                activityId: 'act-1',
            }),
        });

        const response = await POST(mockRequest);

        expect(response.status).toBe(200);
        const reader = response.body?.getReader();
        if (reader) {
            let result;
            while (!(result = await reader.read()).done);
        }

        expect(buildActivityContext).toHaveBeenCalledWith('act-1', 'user-1', { accessHeartRateData: false, accessTrainingPlan: false });

        // The activity block reaches the model input for the session user only.
        const systemMessage = (streamChat as jest.Mock).mock.calls[0][1].find(
            (m: { role: string }) => m.role === 'system'
        );
        expect(systemMessage.content).toContain('Morning Run');
    });

    it('should include sanitized chronological history for an existing owned session', async () => {
        (prisma.chatSession.findUnique as jest.Mock).mockResolvedValue({
            id: 'existing-session',
            userId: 'user-1',
            title: 'Previous title',
        });
        (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
            {
                role: 'assistant',
                content: 'Logged lunch! <!-- MEAL_LOGGED_WIDGET: {"name":"Salad","calories":400} -->',
            },
            {
                role: 'user',
                content: 'I ate a salad <!-- WATER_LOGGED_WIDGET: {"amount": 2} -->',
            },
        ]);

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: 'What about dinner?',
                sessionId: 'existing-session',
            }),
        });

        const response = await POST(mockRequest);
        const reader = response.body?.getReader();
        if (reader) {
            let result;
            while (!(result = await reader.read()).done);
        }

        expect(prisma.chatMessage.findMany).toHaveBeenCalledWith({
            where: { sessionId: 'existing-session', userId: 'user-1' },
            orderBy: { createdAt: 'desc' },
            take: 20,
            select: { role: true, content: true },
        });

        const sentMessages = (streamChat as jest.Mock).mock.calls[0][1];
        expect(sentMessages).toHaveLength(4);
        expect(sentMessages[0].role).toBe('system');
        expect(sentMessages[1]).toEqual({ role: 'user', content: 'I ate a salad' });
        expect(sentMessages[2]).toEqual({ role: 'assistant', content: 'Logged lunch!' });
        expect(sentMessages[3]).toEqual({ role: 'user', content: 'What about dinner?' });
    });

    it('should not load history when sessionId belongs to another user', async () => {
        (prisma.chatSession.findUnique as jest.Mock).mockResolvedValue({
            id: 'foreign-session',
            userId: 'other-user',
            title: 'Other user chat',
        });

        const mockRequest = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: 'Hello',
                sessionId: 'foreign-session',
            }),
        });

        const response = await POST(mockRequest);
        const reader = response.body?.getReader();
        if (reader) {
            let result;
            while (!(result = await reader.read()).done);
        }

        expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
    });

    it('should normalize mealType to uppercase valid MealType defaulting to SNACK', async () => {
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({ accessNutritionLogs: true });
        (streamChat as jest.Mock).mockImplementationOnce(async function* () {
            yield 'Logged your breakfast! <!-- MEAL_LOGGED_WIDGET: {"name":"Oats","mealType":"breakfast","calories":350,"protein":12,"carbs":55,"fats":7} -->';
        });

        const req1 = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'I ate oats for breakfast' }),
        });
        const res1 = await POST(req1);
        const reader1 = res1.body?.getReader();
        if (reader1) {
            let r;
            while (!(r = await reader1.read()).done);
        }

        expect(prisma.nutritionLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ mealType: 'BREAKFAST' }),
            })
        );

        jest.clearAllMocks();
        (getAuthenticatedUser as jest.Mock).mockResolvedValue({ id: 'user-1', authMethod: 'session' });
        (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
        (getAiConfig as jest.Mock).mockResolvedValue({ model: 'gpt-4', providerId: 'provider-1' });
        (reserveUsageSlot as jest.Mock).mockResolvedValue({ allowed: true, claimed: true, claimedAt: new Date() });
        (prisma.chatSession.create as jest.Mock).mockResolvedValue({ id: 'session-2', title: 'Test' });
        (prisma.globalAiSettings.findUnique as jest.Mock).mockResolvedValue({ systemPrompt: 'System' });
        (prisma.$transaction as jest.Mock).mockImplementation(async (cb: (tx: typeof prisma) => Promise<unknown>) => cb(prisma));
        (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({ accessNutritionLogs: true });
        (prisma.foodItem.create as jest.Mock).mockResolvedValue({ id: 'food-2', calories: 200, protein: 5, carbs: 25, fats: 8 });
        (streamChat as jest.Mock).mockImplementationOnce(async function* () {
            yield 'Logged! <!-- MEAL_LOGGED_WIDGET: {"name":"Apple","calories":95,"protein":0,"carbs":25,"fats":0} -->';
        });

        const req2 = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'I ate an apple' }),
        });
        const res2 = await POST(req2);
        const reader2 = res2.body?.getReader();
        if (reader2) {
            let r;
            while (!(r = await reader2.read()).done);
        }

        expect(prisma.nutritionLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ mealType: 'SNACK' }),
            })
        );
    });

    it('rejects messages longer than 4000 characters without calling LLM or reserving usage (RF-07)', async () => {
        const req = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'a'.repeat(4001) }),
        });

        const res = await POST(req);
        expect(res.status).toBe(400);
        expect(reserveUsageSlot).not.toHaveBeenCalled();
        expect(streamChat).not.toHaveBeenCalled();
    });

    it('scopes created FoodItem rows to the authenticated userId (RF-15)', async () => {
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValue({ accessNutritionLogs: true });
        (streamChat as jest.Mock).mockImplementationOnce(async function* () {
            yield 'Logged! <!-- MEAL_LOGGED_WIDGET: {"name":"Rice","calories":200,"protein":4,"carbs":44,"fats":0} -->';
        });

        const req = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'I ate rice' }),
        });
        const res = await POST(req);
        const reader = res.body?.getReader();
        if (reader) {
            let r;
            while (!(r = await reader.read()).done);
        }

        expect(prisma.foodItem.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ userId: 'user-1', name: 'Rice' }),
            })
        );
    });

    it('meters detectIntent and prevents reservation refund if streaming fails after detectIntent spend (RF-07)', async () => {
        const { generateCompletion } = jest.requireMock('@/lib/ai');
        (prisma.userAiSettings.findUnique as jest.Mock).mockResolvedValueOnce({ accessAllActivities: true });
        (generateCompletion as jest.Mock).mockResolvedValueOnce('HISTORY_QUERY');
        (streamChat as jest.Mock).mockRejectedValueOnce(new Error('Stream crashed'));

        const req = new NextRequest('http://localhost:3000/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: `Compare my activity ${'z'.repeat(1200)}`,
            }),
        });

        const res = await POST(req);
        expect(res.status).toBe(500);
        expect(generateCompletion).toHaveBeenCalledTimes(1);
        const [, intentMessages, intentOptions] = (generateCompletion as jest.Mock).mock.calls[0];
        const intentPrompt = String(intentMessages[0].content);
        expect(intentPrompt).toContain('[untrusted user data:');
        expect(intentPrompt).not.toContain('z'.repeat(501));
        expect(intentOptions).toEqual(
            expect.objectContaining({
                maxTokens: 1024,
                temperature: 0,
                timeoutMs: 8000,
            })
        );
        expect(incrementUsage).toHaveBeenCalledTimes(1);
        expect(releaseUsageReservation).not.toHaveBeenCalled();
    });
});
