import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import {
    buildUserContext,
    buildActivityContext,
    formatContextForAi,
    formatActivityContextForAi,
    buildSystemPrompt,
    reserveUsageSlot,
    releaseUsageReservation,
    incrementUsage,
    buildExtendedHistoryContext,
    countTokens,
} from '@/lib/ai';
import type { ChatMessage } from '@/lib/ai';
import { executeCompletionWithFallback, executeStreamWithFallback, executeWithToolsFallback } from '@/lib/ai/executor';
import type { AiToolLoopMessage } from '@/lib/ai/providers';
import { diaryWriteKey, executeCoachTool, getAllowedToolsForUser, getToolProgressLabel, type CoachVisualCard } from '@/lib/ai/tools';
import { identifyCoachRequest, claimCoachRequest, type CoachClaim } from './coachReceipt';
import type { Prisma, UserAiSettings } from '@/generated/prisma/client';
import { AiProviderError, toSafeUserError } from '@/lib/ai/errors';
import { checkRateLimitAsync } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';
import { logger } from '@/lib/logging/logger';
import { fenceUntrusted, stripWidgetMarkers } from '@/lib/ai/prompts';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { healthDataConsentWithdrawn } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

const MAX_CHAT_MESSAGE_LENGTH = 4000;
const MAX_CHAT_HISTORY_CHARS = 12000;

interface UserAiSettingsAccess {
    accessAllActivities?: boolean;
    accessActivityHistory?: boolean;
    accessTrainingPlan?: boolean;
    accessActivityLogs?: boolean;
    accessNutritionLogs?: boolean;
    accessHeartRateData?: boolean;
}

const mealWidgetItemSchema = z.object({
    name: z.string().max(120).optional().default('Unknown Food'),
    calories: z.number().finite().min(0).max(5000).optional().default(0),
    protein: z.number().finite().min(0).max(500).optional().default(0),
    carbs: z.number().finite().min(0).max(500).optional().default(0),
    fats: z.number().finite().min(0).max(500).optional().default(0),
    estimatedGrams: z.number().finite().min(0).max(5000).optional(),
});

const mealWidgetSchema = z.object({
    items: z.array(mealWidgetItemSchema).max(20).optional(),
    name: z.string().max(120).optional(),
    mealType: z.string().max(32).optional(),
    calories: z.number().finite().min(0).max(5000).optional(),
    protein: z.number().finite().min(0).max(500).optional(),
    carbs: z.number().finite().min(0).max(500).optional(),
    fats: z.number().finite().min(0).max(500).optional(),
});

const waterWidgetSchema = z.object({
    amount: z.number().finite().min(0).max(5).optional().default(0.25),
});

const VALID_MEAL_TYPES = new Set(['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK']);
export type ValidMealType = 'BREAKFAST' | 'LUNCH' | 'DINNER' | 'SNACK';

export function normalizeMealType(mealType?: string | null): ValidMealType {
    const upper = mealType?.trim().toUpperCase();
    if (upper && VALID_MEAL_TYPES.has(upper)) {
        return upper as ValidMealType;
    }
    return 'SNACK';
}

export function sanitizeHistoryContent(content: string): string {
    const withoutWidgets = content
        .replace(/<!--\s*MEAL_LOGGED_WIDGET[\s\S]*?-->/g, '')
        .replace(/<!--\s*WATER_LOGGED_WIDGET[\s\S]*?-->/g, '');
    return stripWidgetMarkers(withoutWidgets).trim();
}

export function extractWidgetJson(comment: string, marker: string): unknown | null {
    const startIdx = comment.indexOf(marker);
    if (startIdx === -1) return null;

    let i = startIdx + marker.length;
    while (i < comment.length && comment[i] !== '{') i++;
    if (i >= comment.length) return null;

    let depth = 0;
    let inString = false;
    let escaped = false;
    const jsonStart = i;

    for (; i < comment.length; i++) {
        const char = comment[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === '\\') {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === '{') {
            depth++;
        } else if (char === '}') {
            depth--;
            if (depth === 0) {
                const candidate = comment.slice(jsonStart, i + 1);
                try {
                    return JSON.parse(candidate);
                } catch {
                    return null;
                }
            }
        }
    }
    return null;
}

function buildReservationError(reason?: string): AiProviderError {
    const message = reason || 'Usage limit reached';
    if (/add your own api key|not configured/i.test(message)) {
        return new AiProviderError({
            code: 'NOT_CONFIGURED',
            httpStatus: 403,
            userMessage: message,
        });
    }
    if (/not enabled|disabled|admin/i.test(message)) {
        return new AiProviderError({
            code: 'AI_DISABLED',
            httpStatus: 403,
            userMessage: message,
        });
    }
    return new AiProviderError({
        code: 'USER_LIMIT_REACHED',
        httpStatus: 429,
        userMessage: message,
    });
}

function safeJsonErrorResponse(
    error: unknown,
    applyHeaders?: <T extends Response>(_res: T) => T
): NextResponse {
    const safe = toSafeUserError(error);
    const res = NextResponse.json(
        {
            error: safe.message,
            errorCode: safe.code,
            ...(safe.retryAfterSeconds ? { retryAfterSeconds: safe.retryAfterSeconds } : {}),
        },
        { status: safe.httpStatus }
    );
    return applyHeaders ? applyHeaders(res) : res;
}

async function detectIntent(
    userId: string,
    message: string,
    signal?: AbortSignal,
    onUpstreamSpent?: () => void
): Promise<'HISTORY_QUERY' | 'NORMAL' | null> {
    const systemPrompt = `You are a classifier. Classify user messages as either HISTORY_QUERY or NORMAL.
HISTORY_QUERY: requires accessing the user's entire past activity history (older or deeper than the recent 20 activities context).
Examples: "How many marathons have I run?", "Compare my running volume 2023 vs 2024", "What is my all-time PR?", "List my runs from last month", "Show all runs longer than 20km", "When was my last long run?", "What data can you access?", "Check all my history".
NORMAL: everything else.
Examples: "Help me plan a workout", "What is my current fitness?", "Analyze my last run", "What should I run tomorrow?", "Explain VDOT".
Reply ONLY with "HISTORY_QUERY" or "NORMAL".`;

    const truncatedInput = fenceUntrusted(message.slice(0, 500));
    const prompt = `${systemPrompt}\n\nUser Message to Classify:\n${truncatedInput}`;

    try {
        const { text, targetUsed } = await executeCompletionWithFallback(
            userId,
            'chat',
            [
                {
                    role: 'user',
                    content: prompt,
                },
            ],
            { signal, maxTokens: 1024, temperature: 0, timeoutMs: 8000 }
        );
        onUpstreamSpent?.();

        const model = targetUsed?.model || 'default';
        const inputTokens = countTokens(prompt, model);
        const outputTokens = countTokens(text, model);
        await incrementUsage(
            userId,
            { inputTokens, outputTokens },
            targetUsed?.providerId,
            { skipMessageIncrement: true, model }
        ).catch(() => {});

        return text.trim().toUpperCase().includes('HISTORY_QUERY') ? 'HISTORY_QUERY' : 'NORMAL';
    } catch (error) {
        const safe = toSafeUserError(error);
        logger.error('Intent detection failed', { code: safe.code, error: safe.message });
        return null;
    }
}

// The provider can suggest a write even for an advice request. Require a
// consumption statement or a logging command for the corresponding diary.
function hasExplicitNutritionLogIntent(userMessage: string, kind: 'meal' | 'water'): boolean {
    const text = userMessage.trim();
    if (/\b(?:do not|don['’]t|never|not|didn['’]t|did not|without|avoid)\b/i.test(text)) return false;
    const command = /^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:log|track|record|add)\b/i.test(text);
    const water = /\b(?:water|hydration|fluid|glasses?|bottles?|litres?|liters?)\b|\d\s*(?:ml|oz|l)\b/i.test(text);
    if (kind === 'water') {
        return water && (command || /^(?:i\s+)?(?:just\s+)?(?:drank|had)\b/i.test(text));
    }
    const meal = /\b(?:breakfast|lunch|dinner|snack|meal|food|kcal|calories|protein|carbs|macros)\b|\d\s*(?:g|grams?)\b/i.test(text);
    return /^(?:i\s+)?(?:just\s+)?ate\b/i.test(text) ||
        (meal && (command || /^(?:i\s+)?(?:just\s+)?had\b/i.test(text))) ||
        (/^(?:please\s+)?log\b/i.test(text) && !water && !/\b(?:workout|run|ride|race|training|activity|sleep|weight)\b/i.test(text));
}

async function persistWidgetLogs(
    tx: Prisma.TransactionClient,
    userId: string,
    sessionId: string,
    fullResponse: string,
    clientLocalDate?: string,
    accessNutritionLogs = false,
    userMessage = ''
): Promise<string[]> {
    const confirmed: string[] = [];
    if (!accessNutritionLogs || await healthDataConsentWithdrawn(userId, tx)) return confirmed;

    if (fullResponse.includes('<!-- MEAL_LOGGED_WIDGET:') && hasExplicitNutritionLogIntent(userMessage, 'meal')) {
        const parsedRaw = extractWidgetJson(fullResponse, '<!-- MEAL_LOGGED_WIDGET:');
        if (parsedRaw != null) {
            const result = mealWidgetSchema.safeParse(parsedRaw);
            if (!result.success) {
                logger.warn('AI Chat: MEAL_LOGGED_WIDGET payload failed validation', {
                    userId,
                    sessionId,
                    issues: result.error.issues,
                });
            } else {
                const parsed = result.data;
                const todayStr =
                    clientLocalDate && /^\d{4}-\d{2}-\d{2}$/.test(clientLocalDate)
                        ? clientLocalDate
                        : new Date().toISOString().split('T')[0];

                const normalizedMealType = normalizeMealType(parsed.mealType);

                const saved = await (async () => {
                    await lockHealthDataUser(tx, userId);
                    if (await healthDataConsentWithdrawn(userId, tx)) {
                        return false;
                    }
                    if (parsed.items && parsed.items.length > 0) {
                        for (const item of parsed.items) {
                            const dbFoodItem = await tx.foodItem.create({
                                data: {
                                    userId,
                                    name: item.name,
                                    calories: item.calories,
                                    protein: item.protein,
                                    carbs: item.carbs,
                                    fats: item.fats,
                                    servingSize: item.estimatedGrams ? `${item.estimatedGrams}g` : '100g',
                                },
                            });
                            await tx.nutritionLog.create({
                                data: {
                                    userId,
                                    date: todayStr,
                                    mealType: normalizedMealType,
                                    quantity: 1.0,
                                    calories: dbFoodItem.calories,
                                    protein: dbFoodItem.protein,
                                    carbs: dbFoodItem.carbs,
                                    fats: dbFoodItem.fats,
                                    foodItemId: dbFoodItem.id,
                                },
                            });
                        }
                    } else {
                        const dbFoodItem = await tx.foodItem.create({
                            data: {
                                userId,
                                name: parsed.name || 'Logged Meal',
                                calories: parsed.calories ?? 0,
                                protein: parsed.protein ?? 0,
                                carbs: parsed.carbs ?? 0,
                                fats: parsed.fats ?? 0,
                                servingSize: '1 serving',
                            },
                        });
                        await tx.nutritionLog.create({
                            data: {
                                userId,
                                date: todayStr,
                                mealType: normalizedMealType,
                                quantity: 1.0,
                                calories: dbFoodItem.calories,
                                protein: dbFoodItem.protein,
                                carbs: dbFoodItem.carbs,
                                fats: dbFoodItem.fats,
                                foodItemId: dbFoodItem.id,
                            },
                        });
                    }
                    return true;
                })();
                if (saved) {
                    confirmed.push(`<!-- MEAL_LOGGED_WIDGET: ${JSON.stringify(parsed)} -->`);
                    logger.info('AI Chat: Handled conversational food logging successfully', { userId, sessionId });
                }
            }
        }
    }

    if (fullResponse.includes('<!-- WATER_LOGGED_WIDGET:') && hasExplicitNutritionLogIntent(userMessage, 'water')) {
        const parsedRaw = extractWidgetJson(fullResponse, '<!-- WATER_LOGGED_WIDGET:');
        if (parsedRaw != null) {
            const result = waterWidgetSchema.safeParse(parsedRaw);
            if (!result.success) {
                logger.warn('AI Chat: WATER_LOGGED_WIDGET payload failed validation', {
                    userId,
                    sessionId,
                    issues: result.error.issues,
                });
            } else {
                const amountLiters = result.data.amount ?? 0.25;
                const amountMl = Math.min(Math.round(amountLiters * 1000), 8000);
                let date: Date;
                if (clientLocalDate && /^\d{4}-\d{2}-\d{2}$/.test(clientLocalDate)) {
                    const [yr, mo, dy] = clientLocalDate.split('-').map(Number);
                    date = new Date(Date.UTC(yr, mo - 1, dy));
                } else {
                    const today = new Date();
                    date = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
                }

                const newAmount = await (async () => {
                    await lockHealthDataUser(tx, userId);
                    if (await healthDataConsentWithdrawn(userId, tx)) {
                        return null;
                    }
                    const existing = await tx.dailyHealthLog.findUnique({
                        where: {
                            userId_date: { userId, date },
                        },
                    });

                    const previous = existing?.waterIntake ?? 0;
                    if (previous >= 8000 || amountMl < 1) return null;
                    const computedAmount = Math.min(8000, previous + amountMl);

                    await tx.dailyHealthLog.upsert({
                        where: {
                            userId_date: { userId, date },
                        },
                        update: {
                            waterIntake: computedAmount,
                        },
                        create: {
                            userId,
                            date,
                            waterIntake: computedAmount,
                        },
                    });
                    return computedAmount - previous;
                })();
                if (newAmount !== null) {
                    confirmed.push(`<!-- WATER_LOGGED_WIDGET: ${JSON.stringify({ amount: newAmount / 1000 })} -->`);
                    logger.info('AI Chat: Handled conversational water logging successfully', {
                        userId,
                        sessionId,
                        amount: newAmount,
                    });
                }
            }
        }
    }
    return confirmed;
}

export interface ChatPipelineOptions {
    request: NextRequest;
    userId: string;
    applyHeaders?: <T extends Response>(_response: T) => T;
    useHandleErrorOnUnknown?: boolean;
}

export async function executeAiChatPipeline({
    request,
    userId,
    applyHeaders,
    useHandleErrorOnUnknown = true,
}: ChatPipelineOptions): Promise<Response> {
    const wrap = <T extends Response>(res: T): T => (applyHeaders ? applyHeaders(res) : res);

    let sessionId: string | undefined;
    let createdNewSession = false;
    let usageReservedAt: Date | undefined;
    let upstreamLlmSpent = false;

    let claim: CoachClaim | undefined;
    const abandonRequest = async () => {
        if (claim) {
            try {
                await prisma.coachReceipt.deleteMany({ where: { ...claim, replyId: null } });
            } catch {
                logger.warn('Failed to release Coach request lease');
            }
        }
        await cleanupEmptySession();
    };

    const cleanupPreFirstToken = async () => {
        const claimedAt = usageReservedAt;
        usageReservedAt = undefined;
        if (claimedAt && !upstreamLlmSpent) {
            try {
                await releaseUsageReservation(userId, claimedAt);
            } catch (refundError) {
                logger.warn('Failed to release usage reservation', {
                    sessionId,
                    error: refundError instanceof Error ? refundError.message : String(refundError),
                });
            }
        }

        await abandonRequest();
    };

    const cleanupEmptySession = async () => {
        if (createdNewSession && sessionId) {
            try {
                await prisma.chatSession.deleteMany({ where: { id: sessionId, userId, messages: { none: {} } } });
                logger.info('Cleaned up empty session after pre-first-token failure', { sessionId });
            } catch (cleanupError) {
                logger.warn('Failed to cleanup empty session', {
                    sessionId,
                    error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
                });
            }
        }

        createdNewSession = false;
    };

    try {
        const rateLimitResult = await checkRateLimitAsync(userId, {
            limit: 10,
            windowSeconds: 60,
            prefix: 'ai_chat',
        });
        if (!rateLimitResult.allowed) {
            return wrap(
                NextResponse.json(
                    {
                        error: 'Too many requests. Please wait before sending another message.',
                        errorCode: 'RATE_LIMITED',
                    },
                    { status: 429 }
                )
            );
        }

        const rawBody = await readBodyWithLimit(request, 64 * 1024);
        if (rawBody === null) {
            return wrap(NextResponse.json({ error: 'Request body too large' }, { status: 413 }));
        }
        const body = JSON.parse(rawBody);
        const {
            message,
            activityId,
            activityIds: rawActivityIds,
            sessionId: requestedSessionId,
            clientLocalDate,
            mode: rawMode,
            modelOverride: rawModelOverride,
        } = body as {
            message: string;
            activityId?: string;
            activityIds?: unknown;
            sessionId?: string;
            clientLocalDate?: string;
            mode?: unknown;
            modelOverride?: unknown;
        };

        const chatMode: 'fast' | 'deep' = rawMode === 'deep' ? 'deep' : 'fast';
        const modelOverride =
            typeof rawModelOverride === 'string' && rawModelOverride.trim().length > 0 && rawModelOverride.trim().length <= 120
                ? rawModelOverride.trim()
                : undefined;

        const attachedActivityIds: string[] = [];
        if (Array.isArray(rawActivityIds)) {
            for (const item of rawActivityIds) {
                if (typeof item === 'string' && item.trim() && !attachedActivityIds.includes(item.trim())) {
                    attachedActivityIds.push(item.trim());
                }
                if (attachedActivityIds.length >= 2) break;
            }
        }
        if (typeof activityId === 'string' && activityId.trim() && !attachedActivityIds.includes(activityId.trim()) && attachedActivityIds.length < 2) {
            attachedActivityIds.unshift(activityId.trim());
        }
        const primaryActivityId = attachedActivityIds[0];

        if (!message || typeof message !== 'string' || !message.trim()) {
            return wrap(NextResponse.json({ error: 'Message is required' }, { status: 400 }));
        }

        if (message.length > MAX_CHAT_MESSAGE_LENGTH) {
            return wrap(
                NextResponse.json(
                    { error: `Message exceeds maximum length of ${MAX_CHAT_MESSAGE_LENGTH} characters` },
                    { status: 400 }
                )
            );
        }

        let key: ReturnType<typeof identifyCoachRequest>;
        try {
            key = identifyCoachRequest(userId, body);
        } catch {
            return wrap(NextResponse.json({ error: 'Check the signed-in account and send again.' }, { status: 409 }));
        }
        if (key) {
            const result = await claimCoachRequest(key);
            if (result instanceof Response) return wrap(result);
            claim = result;
        }
        const reservation = await reserveUsageSlot(userId);
        if (!reservation.allowed) {
            await abandonRequest();
            return safeJsonErrorResponse(buildReservationError(reservation.reason), applyHeaders);
        }
        usageReservedAt = reservation.claimed ? reservation.claimedAt : undefined;

        sessionId = requestedSessionId;
        let isExistingUserSession = false;
        const sessionTitle = message.length > 50 ? message.substring(0, 50) + '...' : message;

        if (!sessionId) {
            const newSession = await prisma.chatSession.create({
                data: {
                    userId,
                    title: sessionTitle,
                },
            });
            sessionId = newSession.id;
            createdNewSession = true;
        } else {
            const existingSession = await prisma.chatSession.findUnique({
                where: { id: sessionId },
            });
            if (!existingSession || existingSession.userId !== userId) {
                const newSession = await prisma.chatSession.create({
                    data: {
                        userId,
                        title: sessionTitle,
                    },
                });
                sessionId = newSession.id;
                createdNewSession = true;
            } else {
                sessionId = existingSession.id;
                isExistingUserSession = true;
            }
        }

        let priorMessages: ChatMessage[] = [];
        if (isExistingUserSession && sessionId && typeof prisma.chatMessage.findMany === 'function') {
            const recentHistory = await prisma.chatMessage.findMany({
                where: {
                    sessionId,
                    userId,
                },
                orderBy: { createdAt: 'desc' },
                take: 20,
                select: {
                    role: true,
                    content: true,
                },
            });
            const normalizedHistory = recentHistory
                .reverse()
                .filter(
                    (m): m is { role: 'user' | 'assistant'; content: string } =>
                        (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
                )
                .map((m) => ({
                    role: m.role,
                    content: sanitizeHistoryContent(m.content).slice(0, MAX_CHAT_MESSAGE_LENGTH),
                }))
                .filter((m) => m.content.length > 0);

            // Enforce cumulative history budget starting from newest messages backwards
            const boundedReversed: ChatMessage[] = [];
            let historyChars = 0;
            for (let i = normalizedHistory.length - 1; i >= 0; i--) {
                const entry = normalizedHistory[i];
                if (historyChars + entry.content.length > MAX_CHAT_HISTORY_CHARS) {
                    break;
                }
                historyChars += entry.content.length;
                boundedReversed.push(entry);
            }
            priorMessages = boundedReversed.reverse();
        }

        const prompt = { userId, role: 'user', content: message, activityId: primaryActivityId, sessionId, createdAt: new Date() };
        const pending: Array<{ id: string; name: string; label: string; args: Record<string, unknown> }> = [];

        const [globalSettings, userSettings] = await Promise.all([
            prisma.globalAiSettings.findUnique({ where: { id: 'singleton' } }),
            prisma.userAiSettings.findUnique({ where: { userId } }),
        ]);

        const userContext = await buildUserContext(userId);
        let contextString = formatContextForAi(userContext);

        const settingsAccess = userSettings as UserAiSettingsAccess | null;
        const allowedTools =
            userSettings && typeof executeWithToolsFallback === 'function'
                ? getAllowedToolsForUser(userSettings as UserAiSettings)
                : [];
        const useNativeTools = allowedTools.length > 0;

        // Retire detectIntent + 1,000-row prompt dump when native tool calling is active.
        // Keep fallback only when native tools are unavailable (e.g. legacy callers or all tools disabled).
        if (!useNativeTools && settingsAccess?.accessAllActivities) {
            const intent = await detectIntent(userId, message, request.signal, () => {
                upstreamLlmSpent = true;
            });
            if (intent === 'HISTORY_QUERY') {
                const extendedHistory = await buildExtendedHistoryContext(userId, {
                    accessHeartRateData: Boolean(settingsAccess?.accessHeartRateData),
                });
                contextString += extendedHistory;
            }
        }

        if (attachedActivityIds.length > 0 && (settingsAccess?.accessActivityHistory || settingsAccess?.accessActivityLogs)) {
            const activityContexts = await Promise.all(
                attachedActivityIds.map((id) =>
                    buildActivityContext(id, userId, {
                        accessTrainingPlan: Boolean(settingsAccess.accessTrainingPlan),
                        accessHeartRateData: Boolean(settingsAccess?.accessHeartRateData),
                    })
                )
            );
            const validContexts = activityContexts.filter((c): c is NonNullable<typeof c> => c !== null);
            if (validContexts.length === 1) {
                const formatted = typeof formatActivityContextForAi === 'function'
                    ? formatActivityContextForAi(validContexts[0])
                    : `${fenceUntrusted(validContexts[0].activity.name)} on ${validContexts[0].activity.date}`;
                contextString += `\n\n--- Focused Activity ---\n${formatted}\n`;
            } else if (validContexts.length === 2) {
                const fmtA = typeof formatActivityContextForAi === 'function'
                    ? formatActivityContextForAi(validContexts[0])
                    : fenceUntrusted(validContexts[0].activity.name);
                const fmtB = typeof formatActivityContextForAi === 'function'
                    ? formatActivityContextForAi(validContexts[1])
                    : fenceUntrusted(validContexts[1].activity.name);
                contextString += `\n\n--- Attached Activities for Comparison ---\n[Activity A]\n${fmtA}\n\n[Activity B]\n${fmtB}\n`;
            }
        }

        const baseSystemPrompt = buildSystemPrompt(
            globalSettings?.systemPrompt || '',
            userSettings?.customPromptAddition
        );
        const biggerChanges = 'For bigger training plan changes (adding or removing workouts, restructuring weeks or phases, changing race dates, adding gym/cross-training sessions, editing distance-based intervals, or more than 14 changes)';
        const editorLink = 'a clickable Markdown link such as [Open Advanced Plan Editor](/plan-advanced/<goalId>) (or [Open Advanced Plan Editor](/plan-advanced) if no active goal exists)';
        const toolGuidance = useNativeTools
            ? `\n\nTOOL CALLING GUIDELINES: You have live tools to query activities, inspect stream-derived per-km splits, compare two workouts 1-to-1, calculate running/cycling aerobic decoupling trends, check fitness/readiness trends, review the training plan, propose simple plan adjustments, and log meals/water. Always use tools for historical lookups, decoupling trends, location ("where did I run"), or 1-to-1 workout comparisons instead of guessing. When logging meals or water, call log_meal or log_water directly instead of writing HTML widget comments. For individual or small-batch workout edits (ADD new workouts, MODIFY workout contents/targets/structuredSteps, MOVE dates, REDUCE durations, or DELETE workouts — up to 14 operations), call get_training_plan followed by propose_plan_change so the athlete gets an Approve/Undo card. When brainstorming a brand-new training plan or next race block, discuss options and call propose_new_plan to show a structured blueprint card. ${biggerChanges} (such as >14 operations or mass multi-week block adaptations), call get_training_plan to get the goal's editorUrl and redirect the athlete to the Advanced Plan Editor with ${editorLink}.`
            : `\n\nPLAN CHANGES: You cannot edit the training plan from this chat. ${biggerChanges}, redirect the athlete to the Advanced Plan Editor with a clickable Markdown link: [Open Advanced Plan Editor](/plan-advanced).`;
        const systemPrompt = `${baseSystemPrompt}${toolGuidance}`;

        const aiMessages: ChatMessage[] = [
            {
                role: 'system',
                content: `${systemPrompt}\n\n--- Athlete Data ---\n${contextString}`,
            },
            ...priorMessages,
            {
                role: 'user',
                content: message,
            },
        ];

        const encoder = new TextEncoder();
        const streamOptionsBase = {
            signal: request.signal,
            modelOverride,
            enforceTierAllowlist: Boolean(modelOverride),
            reasoningMode: chatMode,
        };

        // Clients refresh history as soon as they see [DONE]. Both stream
        // paths must finish saving first, including cards and usage accounting.
        async function finishReply(
            controller: ReadableStreamDefaultController<Uint8Array>,
            content: string,
            usage: { inputTokens: number; outputTokens: number },
            providerId: string | undefined,
            model: string,
            cards: CoachVisualCard[] = []
        ) {
            let saved = false;
            try {
                // Do not hold a DB transaction open while waiting for the provider.
                const { confirmedWidgets, suffix } = await prisma.$transaction(async tx => {
                    request.signal?.throwIfAborted();
                    await tx.chatMessage.create({ data: prompt });
                    const confirmedWidgets = pending.length ? [] : await persistWidgetLogs(
                        tx, userId, sessionId!, content, clientLocalDate, Boolean(settingsAccess?.accessNutritionLogs), message
                    );
                    for (const call of pending) {
                        const out = await executeCoachTool(call.name, call.args, {
                            userId, settings: userSettings!, clientLocalDate, diaryTransaction: tx,
                        });
                        if (!out.widgetMarker) throw new Error('Diary entry was not accepted');
                        confirmedWidgets.push(out.widgetMarker);
                    }
                    const suffix = pending.length ? '\n\n' + confirmedWidgets.join('\n') : '';
                    const reply = await tx.chatMessage.create({
                        data: {
                            userId, role: 'assistant', content: content + suffix, activityId: primaryActivityId, sessionId,
                            metadata: cards.length || confirmedWidgets.length
                                ? { cards, confirmedWidgets } as unknown as Prisma.InputJsonValue : undefined,
                        },
                    });
                    if (claim) {
                        const committed = await tx.coachReceipt.updateMany({
                            where: { ...claim, replyId: null },
                            data: { replyId: reply.id, claimId: null },
                        });
                        if (!committed.count) throw new Error('Coach request lease expired');
                    }
                    await tx.chatSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } });
                    request.signal?.throwIfAborted();
                    return { confirmedWidgets, suffix };
                });
                saved = true;
                try {
                    const emit = (event: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
                    for (const { id, name, label } of pending) emit({ toolStatus: { id, name, label, status: 'done' } });
                    if (suffix) emit({ token: suffix });
                    if (confirmedWidgets.length) emit({ confirmedWidgets });
                } catch {
                    // A retry can recover the committed reply after disconnect.
                }
            } catch {
                await abandonRequest();
                logger.error('Failed to save AI response or update session', { sessionId, saved });
            }
            try {
                await incrementUsage(userId, usage, providerId, { messagesAlreadyCounted: !!usageReservedAt, model });
            } catch {
                logger.error('Failed to finalize chat usage', { sessionId });
            }
            const result = saved ? '[DONE]' : JSON.stringify({
                error: 'Could not save this response. Check your history and any logged items before retrying.',
                errorCode: 'SAVE_FAILED',
            });
            try {
                controller.enqueue(encoder.encode(`data: ${result}\n\n`));
                controller.close();
            } catch {
                // A disconnect after persistence must not charge usage twice.
            }
        }

        // Fast-path when native tools are NOT active: preserve exact pre-stream error behavior for tests & legacy clients
        if (!useNativeTools) {
            logger.debug('Stream starting (direct mode)', { sessionId, userId, chatMode });
            let heartbeat: NodeJS.Timeout | undefined;
            let fullResponse = '';
            let firstTokenSent = false;

            const { stream, targetUsed } = await executeStreamWithFallback(
                userId,
                'chat',
                aiMessages,
                streamOptionsBase
            );

            const activeModel = targetUsed.model;
            const historyTokens = priorMessages.reduce((sum, m) => sum + countTokens(m.content, activeModel), 0);
            const inputTokens =
                countTokens(`${systemPrompt}\n\n--- Athlete Data ---\n${contextString}`, activeModel) +
                historyTokens +
                countTokens(message, activeModel);

            const readableStream = new ReadableStream({
                async start(controller) {
                    logger.info('AI Chat: Starting stream', {
                        userId,
                        sessionId,
                        model: targetUsed.model,
                        providerId: targetUsed.providerId,
                    });
                    try {
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ sessionId })}\n\n`));

                        heartbeat = setInterval(() => {
                            try {
                                controller.enqueue(encoder.encode(': heartbeat\n\n'));
                            } catch {
                                if (heartbeat) clearInterval(heartbeat);
                            }
                        }, 15000);

                        for await (const token of stream) {
                            fullResponse += token;
                            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ token })}\n\n`));
                            if (token.length > 0) {
                                firstTokenSent = true;
                            }
                        }

                        request.signal?.throwIfAborted();
                        await finishReply(controller, fullResponse,
                            { inputTokens, outputTokens: countTokens(fullResponse, activeModel) },
                            targetUsed.providerId, activeModel);
                        if (heartbeat) clearInterval(heartbeat);
                    } catch (error) {
                        const safe = toSafeUserError(error);
                        logger.error('Stream error', {
                            sessionId,
                            code: safe.code,
                            firstTokenSent,
                            error: error instanceof Error ? error.message : String(error),
                        });
                        if (heartbeat) clearInterval(heartbeat);

                        if (!firstTokenSent) {
                            await cleanupPreFirstToken();
                        } else {
                            await abandonRequest();
                            try {
                                const outputTokens = countTokens(fullResponse, targetUsed.model);
                                await incrementUsage(
                                    userId,
                                    { inputTokens, outputTokens },
                                    targetUsed.providerId,
                                    { messagesAlreadyCounted: !!usageReservedAt, model: targetUsed.model }
                                );
                            } catch (usageError) {
                                logger.error('Failed to finalize usage after mid-stream error', {
                                    sessionId,
                                    error: usageError instanceof Error ? usageError.message : String(usageError),
                                });
                            }
                        }

                        try {
                            controller.enqueue(
                                encoder.encode(
                                    `data: ${JSON.stringify({ error: safe.message, errorCode: safe.code })}\n\n`
                                )
                            );
                            controller.close();
                        } catch {
                            // Stream controller already closed
                        }
                    }
                },
            });

            return wrap(
                new Response(readableStream, {
                    headers: {
                        'Content-Type': 'text/event-stream',
                        'Cache-Control': 'no-cache, no-transform',
                        'Connection': 'keep-alive',
                        'X-Accel-Buffering': 'no',
                    },
                })
            );
        }

        // Native tool-calling path: open SSE stream + heartbeat immediately so Android (30s readTimeout)
        // and Coolify Traefik receive sessionId, toolStatus, thinking, and heartbeats from t=0.
        const maxToolRounds = chatMode === 'deep' ? 6 : 2;
        const readableStream = new ReadableStream({
            async start(controller) {
                let heartbeat: NodeJS.Timeout | undefined;
                let fullResponse = '';
                let firstTokenSent = false;
                let totalInputTokens = 0;
                let totalOutputTokens = 0;
                let lastProviderId: string | undefined;
                let lastModel = 'unknown';
                const collectedCards: CoachVisualCard[] = [];
                const diaryWrites = new Set<string>();

                const enqueueEvent = (payload: Record<string, unknown>) => {
                    try {
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
                    } catch {
                        // Stream closed
                    }
                };

                try {
                    enqueueEvent({ sessionId });

                    heartbeat = setInterval(() => {
                        try {
                            controller.enqueue(encoder.encode(': heartbeat\n\n'));
                        } catch {
                            if (heartbeat) clearInterval(heartbeat);
                        }
                    }, 15000);

                    const loopMessages: AiToolLoopMessage[] = aiMessages.map((m) => ({
                        role: m.role,
                        content: m.content,
                    }));

                    let usedTools = false;
                    let directRound0Text: string | null = null;
                    let toolsUnsupportedFallback = false;
                    const allowedToolNames = new Set(allowedTools.map((t) => t.name));

                    for (let round = 0; round < maxToolRounds; round++) {
                        request.signal?.throwIfAborted();

                        try {
                            const { result, targetUsed } = await executeWithToolsFallback(
                                userId,
                                'chat',
                                loopMessages,
                                allowedTools,
                                {
                                    signal: request.signal,
                                    modelOverride,
                                    enforceTierAllowlist: Boolean(modelOverride),
                                    temperature: 0.3,
                                    maxTokens: 4096,
                                }
                            );
                            upstreamLlmSpent = true;
                            lastProviderId = targetUsed.providerId;
                            lastModel = targetUsed.model;
                            totalInputTokens += result.usage?.inputTokens ?? countTokens(JSON.stringify(loopMessages), targetUsed.model);
                            totalOutputTokens += result.usage?.outputTokens ?? countTokens(result.content || '', targetUsed.model);

                            if (!result.toolCalls || result.toolCalls.length === 0) {
                                // Model answered directly without calling tools
                                if (round === 0 && chatMode === 'fast' && result.content) {
                                    directRound0Text = result.content;
                                }
                                break;
                            }

                            usedTools = true;
                            loopMessages.push({
                                role: 'assistant',
                                content: result.content || null,
                                toolCalls: result.toolCalls,
                            });

                            const toolResults = await Promise.all(
                                result.toolCalls.map(async (tc) => {
                                    const label = getToolProgressLabel(tc.name, tc.arguments);
                                    enqueueEvent({
                                        toolStatus: { id: tc.id, name: tc.name, label, status: 'running' },
                                    });
                                    try {
                                        if (!allowedToolNames.has(tc.name)) {
                                            enqueueEvent({
                                                toolStatus: { id: tc.id, name: tc.name, label, status: 'error' },
                                            });
                                            return {
                                                toolCallId: tc.id,
                                                name: tc.name,
                                                content: JSON.stringify({ error: 'Tool is not permitted for this session.' }),
                                            };
                                        }
                                        if (tc.name === 'log_meal' && !hasExplicitNutritionLogIntent(message, 'meal')) {
                                            enqueueEvent({
                                                toolStatus: { id: tc.id, name: tc.name, label, status: 'error' },
                                            });
                                            return {
                                                toolCallId: tc.id,
                                                name: tc.name,
                                                content: JSON.stringify({ error: 'Meal logging requires an explicit user request in the current message.' }),
                                            };
                                        }
                                        if (tc.name === 'log_water' && !hasExplicitNutritionLogIntent(message, 'water')) {
                                            enqueueEvent({
                                                toolStatus: { id: tc.id, name: tc.name, label, status: 'error' },
                                            });
                                            return {
                                                toolCallId: tc.id,
                                                name: tc.name,
                                                content: JSON.stringify({ error: 'Water logging requires an explicit user request in the current message.' }),
                                            };
                                        }
                                        request.signal?.throwIfAborted();
                                        if (tc.name === 'log_meal' || tc.name === 'log_water') {
                                            // Claim before awaiting the write. A model may repeat a call in
                                            // the same parallel batch or in a subsequent tool round.
                                            const key = diaryWriteKey(tc.name, tc.arguments, clientLocalDate);
                                            if (diaryWrites.has(key)) {
                                                enqueueEvent({ toolStatus: { id: tc.id, name: tc.name, label, status: 'error' } });
                                                return {
                                                    toolCallId: tc.id, name: tc.name,
                                                    content: JSON.stringify({ error: 'Duplicate logging request skipped.' }),
                                                };
                                            }
                                            diaryWrites.add(key);
                                            pending.push({ id: tc.id, name: tc.name, label, args: tc.arguments });
                                            return {
                                                toolCallId: tc.id, name: tc.name,
                                                content: JSON.stringify({ pending: true, note: 'Do not claim success or repeat this call. The app will confirm the amount after saving.' }),
                                            };
                                        }
                                        const out = await executeCoachTool(tc.name, tc.arguments, {
                                            userId,
                                            settings: userSettings as UserAiSettings,
                                            clientLocalDate,
                                        });
                                        if (out.card) {
                                            collectedCards.push(out.card);
                                            enqueueEvent({ card: out.card });
                                        }
                                        enqueueEvent({
                                            toolStatus: { id: tc.id, name: tc.name, label, status: out.result.error ? 'error' : 'done' },
                                        });
                                        return {
                                            toolCallId: tc.id,
                                            name: tc.name,
                                            content: JSON.stringify(out.result),
                                        };
                                    } catch {
                                        enqueueEvent({
                                            toolStatus: { id: tc.id, name: tc.name, label, status: 'error' },
                                        });
                                        return {
                                            toolCallId: tc.id,
                                            name: tc.name,
                                            content: JSON.stringify({
                                                error: 'Tool execution failed',
                                            }),
                                        };
                                    }
                                })
                            );

                            for (const tr of toolResults) {
                                loopMessages.push({
                                    role: 'tool',
                                    toolCallId: tr.toolCallId,
                                    name: tr.name,
                                    content: tr.content,
                                });
                            }
                        } catch (toolRoundErr) {
                            // If a custom BYOK endpoint rejects `tools` with 400/422, fall back cleanly to direct streaming
                            if (
                                round === 0 &&
                                toolRoundErr instanceof AiProviderError &&
                                (toolRoundErr.upstreamStatus === 400 || toolRoundErr.upstreamStatus === 422)
                            ) {
                                logger.warn('[AI Chat] Provider rejected tool schema; falling back to direct stream', {
                                    sessionId,
                                    model: toolRoundErr.model,
                                });
                                toolsUnsupportedFallback = true;
                                break;
                            }
                            throw toolRoundErr;
                        }
                    }

                    if (directRound0Text !== null && !usedTools && !toolsUnsupportedFallback) {
                        fullResponse = directRound0Text;
                        enqueueEvent({ token: directRound0Text });
                        firstTokenSent = true;
                    } else {
                        // Build clean synthesis messages containing all retrieved tool findings for final streamed answer.
                        // Merge tool findings into the single leading system message so Anthropic/Gemini/strict OpenAI
                        // providers never drop a trailing second system message.
                        const synthesisMessages: ChatMessage[] = aiMessages.map((m) => ({ ...m }));
                        if (usedTools) {
                            const toolFindingsSummary = loopMessages
                                .filter((m): m is Extract<AiToolLoopMessage, { role: 'tool' }> => m.role === 'tool')
                                .map((m) => `[Tool ${m.name} result]: ${m.content}`)
                                .join('\n\n');
                            const toolContextBlock = `\n\n--- Retrieved Live Athlete Telemetry (use these exact figures in your response) ---\n${toolFindingsSummary}`;
                            const sysIdx = synthesisMessages.findIndex((m) => m.role === 'system');
                            if (sysIdx >= 0) {
                                synthesisMessages[sysIdx] = {
                                    ...synthesisMessages[sysIdx],
                                    content: `${synthesisMessages[sysIdx].content}${toolContextBlock}`,
                                };
                            } else {
                                synthesisMessages.unshift({
                                    role: 'system',
                                    content: toolContextBlock.trim(),
                                });
                            }
                        }

                        const { stream, targetUsed } = await executeStreamWithFallback(
                            userId,
                            'chat',
                            synthesisMessages,
                            {
                                ...streamOptionsBase,
                                onThinking: (chunk) => {
                                    enqueueEvent({ thinking: chunk });
                                },
                            }
                        );
                        upstreamLlmSpent = true;
                        lastProviderId = targetUsed.providerId;
                        lastModel = targetUsed.model;
                        totalInputTokens += countTokens(
                            synthesisMessages.map((m) => m.content).join('\n'),
                            targetUsed.model
                        );

                        try {
                            for await (const token of stream) {
                                fullResponse += token;
                                enqueueEvent({ token });
                                if (token.length > 0) firstTokenSent = true;
                            }
                        } finally {
                            totalOutputTokens += countTokens(fullResponse, targetUsed.model);
                        }
                    }

                    request.signal?.throwIfAborted();
                    await finishReply(controller, fullResponse,
                        { inputTokens: totalInputTokens, outputTokens: totalOutputTokens },
                        lastProviderId, lastModel, collectedCards);
                    if (heartbeat) clearInterval(heartbeat);
                } catch (error) {
                    const safe = toSafeUserError(error);
                    logger.error('Tool-chat stream error', {
                        sessionId,
                        code: safe.code,
                        firstTokenSent,
                        error: error instanceof Error ? error.message : String(error),
                    });
                    if (heartbeat) clearInterval(heartbeat);

                    if (!firstTokenSent && !upstreamLlmSpent) {
                        await cleanupPreFirstToken();
                    } else {
                        await abandonRequest();
                    }
                    if (totalInputTokens > 0 || totalOutputTokens > 0) {
                        try {
                            await incrementUsage(
                                userId,
                                { inputTokens: totalInputTokens, outputTokens: totalOutputTokens },
                                lastProviderId,
                                { messagesAlreadyCounted: !!usageReservedAt, model: lastModel }
                            );
                        } catch (usageError) {
                            logger.error('Failed to finalize usage after tool-chat error', {
                                sessionId,
                                error: usageError instanceof Error ? usageError.message : String(usageError),
                            });
                        }
                    }

                    enqueueEvent({ error: safe.message, errorCode: safe.code });
                    try {
                        controller.close();
                    } catch {
                        // Already closed
                    }
                }
            },
        });

        return wrap(
            new Response(readableStream, {
                headers: {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                    'X-Accel-Buffering': 'no',
                },
            })
        );
    } catch (error) {
        await cleanupPreFirstToken();
        if (error instanceof SyntaxError) {
            return wrap(
                NextResponse.json(
                    { error: 'Invalid request format', errorCode: 'INVALID_RESPONSE' },
                    { status: 400 }
                )
            );
        }
        if (error instanceof AiProviderError) {
            return safeJsonErrorResponse(error, applyHeaders);
        }
        if (useHandleErrorOnUnknown) {
            return wrap(handleError(error));
        }
        logger.error('AI Chat error', {
            error: error instanceof Error ? error.message : String(error),
        });
        return safeJsonErrorResponse(error, applyHeaders);
    }
}
