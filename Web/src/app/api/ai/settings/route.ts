/**
 * User AI Settings API
 * GET/PUT /api/ai/settings
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { getUsageStats } from '@/lib/ai';
import { getAvailableModelsForUser } from '@/lib/ai/routing';
import { encryptToken } from '@/lib/crypto';
import { handleError } from '@/lib/errors/handler';
import { enqueueFeedbackJobsForActivities } from '@/lib/ai/feedback';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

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
        const body = await request.json();

        // Validate input
        if (body.customApiKey) {
            // Basic validation
            if (typeof body.customApiKey !== 'string' || body.customApiKey.length < 10) {
                return NextResponse.json({ error: 'Invalid API key format' }, { status: 400 });
            }
        }

        const updateData: any = {
            aiEnabled: body.aiEnabled,
            feedbackMode: body.feedbackMode,
            accessFitnessMetrics: body.accessFitnessMetrics,
            accessActivityHistory: body.accessActivityHistory,
            accessHeartRateData: body.accessHeartRateData,
            accessGoals: body.accessGoals,
            accessTrainingPlan: body.accessTrainingPlan,
            accessPerformance: body.accessPerformance,
            accessBiometrics: body.accessBiometrics,
            accessAllActivities: body.accessAllActivities,
            accessActivityLogs: body.accessActivityLogs,
            accessNutritionLogs: body.accessNutritionLogs,
            customPromptAddition: body.customPromptAddition,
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

        // Only update API key if provided (encrypt it)
        if (body.customApiKey !== undefined) {
            if (body.customApiKey) {
                updateData.customApiKey = encryptToken(body.customApiKey);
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
