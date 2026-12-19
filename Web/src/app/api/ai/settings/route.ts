/**
 * User AI Settings API
 * GET/PUT /api/ai/settings
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { getUsageStats } from '@/lib/ai';
import { z } from 'zod';
import { getAvailableModelsForUser } from '@/lib/ai/routing';
import { validateBaseUrl } from '@/lib/ai/providers';
import { encryptToken } from '@/lib/crypto';
import { handleError } from '@/lib/errors/handler';
import { enqueueFeedbackJobsForActivities } from '@/lib/ai/feedback';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const PRINTABLE_ASCII_RE = /^[\x21-\x7E]+$/;

const aiSettingsUpdateSchema = z.object({
    aiEnabled: z.boolean().optional(),
    feedbackMode: z.enum(['off', 'on_demand', 'auto', 'both']).optional(),
    accessFitnessMetrics: z.boolean().optional(),
    accessActivityHistory: z.boolean().optional(),
    accessHeartRateData: z.boolean().optional(),
    accessGoals: z.boolean().optional(),
    accessTrainingPlan: z.boolean().optional(),
    accessPerformance: z.boolean().optional(),
    accessBiometrics: z.boolean().optional(),
    accessAllActivities: z.boolean().optional(),
    accessActivityLogs: z.boolean().optional(),
    accessNutritionLogs: z.boolean().optional(),
    customPromptAddition: z.string().max(2000).nullable().optional(),
    customApiKey: z.string().max(1024).nullable().optional(),
    customBaseUrl: z.string().max(512).nullable().optional(),
    customModel: z.string().max(128).nullable().optional(),
}).strict();

/**
 * GET - Get user's AI settings
 */
export async function GET(request: NextRequest) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = user.id;

        // Get user settings
        const settings = await prisma.userAiSettings.findUnique({
            where: { userId },
        });

        // Never expose ciphertext slices for encrypted API keys
        const safeSettings = settings ? {
            ...settings,
            customApiKey: settings.customApiKey ? '••••••••' : null,
            hasCustomApiKey: Boolean(settings.customApiKey),
        } : null;

        // Get usage stats
        const usage = await getUsageStats(userId);

        // Get global limits & tier-allowed models in parallel
        const [globalSettings, availableModelsInfo] = await Promise.all([
            prisma.globalAiSettings.findUnique({
                where: { id: 'singleton' },
            }),
            getAvailableModelsForUser(userId),
        ]);

        return NextResponse.json({
            settings: safeSettings,
            usage,
            limits: {
                daily: globalSettings?.dailyMessageLimit || 50,
                monthly: globalSettings?.monthlyMessageLimit || 500,
            },
            availableModels: availableModelsInfo.models,
            modeDefaults: availableModelsInfo.modeDefaults,
            isByok: availableModelsInfo.isByok,
        });
    } catch (error) {
        return handleError(error);
    }
}

/**
 * PUT - Update user's AI settings
 */
export async function PUT(request: NextRequest) {
    const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.settings);
    if (!rateLimitResult.allowed) {
        return NextResponse.json(
            { error: 'Too many requests' },
            { status: 429, headers: rateLimitHeaders(rateLimitResult) }
        );
    }

    const user = await getAuthenticatedUser(request);
    if (!user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = user.id;

    try {
        const rawBody = await request.json();
        const parsedBody = aiSettingsUpdateSchema.safeParse(rawBody);
        if (!parsedBody.success) {
            return NextResponse.json(
                { error: 'Invalid AI settings payload', details: parsedBody.error.issues[0]?.message },
                { status: 400 }
            );
        }
        const body = parsedBody.data;

        if (body.customApiKey) {
            const trimmedKey = body.customApiKey.trim();
            if (trimmedKey.length < 10 || /[\r\n]/.test(trimmedKey) || !PRINTABLE_ASCII_RE.test(trimmedKey)) {
                return NextResponse.json({ error: 'Invalid API key format' }, { status: 400 });
            }
        }
        if (typeof body.customBaseUrl === 'string' && body.customBaseUrl.trim().length > 0) {
            if (!validateBaseUrl(body.customBaseUrl.trim())) {
                return NextResponse.json({ error: 'Invalid or disallowed customBaseUrl' }, { status: 400 });
            }
        }
        if (typeof body.customModel === 'string' && body.customModel.trim().length > 0) {
            if (/[\r\n\x00-\x1F\x7F]/.test(body.customModel) || body.customModel.includes('..')) {
                return NextResponse.json({ error: 'Invalid customModel format' }, { status: 400 });
            }
        }

        const updateData: Record<string, unknown> = {
            ...(body.aiEnabled !== undefined && { aiEnabled: body.aiEnabled }),
            ...(body.feedbackMode !== undefined && { feedbackMode: body.feedbackMode }),
            ...(body.accessFitnessMetrics !== undefined && { accessFitnessMetrics: body.accessFitnessMetrics }),
            ...(body.accessActivityHistory !== undefined && { accessActivityHistory: body.accessActivityHistory }),
            ...(body.accessHeartRateData !== undefined && { accessHeartRateData: body.accessHeartRateData }),
            ...(body.accessGoals !== undefined && { accessGoals: body.accessGoals }),
            ...(body.accessTrainingPlan !== undefined && { accessTrainingPlan: body.accessTrainingPlan }),
            ...(body.accessPerformance !== undefined && { accessPerformance: body.accessPerformance }),
            ...(body.accessBiometrics !== undefined && { accessBiometrics: body.accessBiometrics }),
            ...(body.accessAllActivities !== undefined && { accessAllActivities: body.accessAllActivities }),
            ...(body.accessActivityLogs !== undefined && { accessActivityLogs: body.accessActivityLogs }),
            ...(body.accessNutritionLogs !== undefined && { accessNutritionLogs: body.accessNutritionLogs }),
            ...(body.customPromptAddition !== undefined && { customPromptAddition: body.customPromptAddition }),
        };

        // Get current settings to check adminAllowed
        const currentSettings = await prisma.userAiSettings.findUnique({
            where: { userId }
        });

        // Enforce adminAllowed
        if (body.aiEnabled === true && (!currentSettings || !currentSettings.adminAllowed)) {
            return NextResponse.json({
                error: 'AI access not allowed by administrator. Please contact support.'
            }, { status: 403 });
        }

        // A saved secret belongs to the provider endpoint it was entered for.
        if (body.customApiKey === undefined && body.customBaseUrl !== undefined && currentSettings?.customApiKey) {
            const defaultUrl = 'https://api.openai.com/v1';
            const savedUrl = currentSettings.customBaseUrl?.trim() || defaultUrl;
            if ((body.customBaseUrl?.trim() || defaultUrl) !== savedUrl) {
                return NextResponse.json({
                    error: 'Enter the API key for the new provider URL or remove your saved key first.',
                }, { status: 400 });
            }
            // Avoid overwriting a concurrent key rotation with the old URL.
            delete body.customBaseUrl;
        }

        // Only update API key if provided (encrypt it)
        if (body.customApiKey !== undefined) {
            if (body.customApiKey) {
                const trimmedKey = body.customApiKey.trim();
                updateData.customApiKey = encryptToken(trimmedKey);
                updateData.customBaseUrl = body.customBaseUrl;
                updateData.customModel = body.customModel;
            } else {
                updateData.customApiKey = null;
                updateData.customBaseUrl = null;
                updateData.customModel = null;
            }
        } else {
            // If just updating settings and not API key, we might still want to update URL/Model
            if (body.customBaseUrl !== undefined) updateData.customBaseUrl = body.customBaseUrl;
            if (body.customModel !== undefined) updateData.customModel = body.customModel;
        }

        const settings = await prisma.userAiSettings.upsert({
            where: { userId },
            create: {
                userId,
                ...updateData,
            },
            update: updateData,
        });

        // Trigger backfill if mode changed to auto or both
        if ((body.feedbackMode === 'auto' || body.feedbackMode === 'both') && 
            currentSettings?.feedbackMode !== body.feedbackMode) {
            
            // Find activities that don't have feedback yet (using subquery avoidance via NOT IN)
            const activitiesWithoutFeedback = await prisma.activity.findMany({
                where: {
                    userId,
                    aiFeedback: { is: null }
                },
                orderBy: { startDate: 'desc' },
                take: 30, // Limit backfill to last 30 activities
                select: { id: true }
            });

            if (activitiesWithoutFeedback.length > 0) {
                await enqueueFeedbackJobsForActivities(
                    userId,
                    activitiesWithoutFeedback.map((activity) => activity.id),
                    10
                );
            }
        }

        const safeSettings = settings ? {
            ...settings,
            customApiKey: settings.customApiKey ? '••••••••' : null,
            hasCustomApiKey: Boolean(settings.customApiKey),
        } : null;

        return NextResponse.json({ success: true, settings: safeSettings });
    } catch (error) {
        return handleError(error);
    }
}
