import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { encryptToken } from '@/lib/crypto';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE, HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { calculateMifflinStJeorBmr } from '@/lib/health/bmr';

const nutritionTargetSchema = z.object({
    userId: z.string().min(1).optional(),
    dailyCalories: z.number().finite().int().min(500).max(15000),
    proteinPercent: z.number().finite().min(0).max(100),
    carbsPercent: z.number().finite().min(0).max(100),
    fatsPercent: z.number().finite().min(0).max(100),
    exerciseCalorieFactor: z.number().finite().min(0).max(2).optional(),
    exerciseCalorieSource: z.enum(['strava', 'health_connect']).optional(),
    waterTrackingEnabled: z.boolean().optional(),
    waterGoalMl: z.number().finite().int().min(0).max(20000).optional(),
    aiInsightProvider: z.string().trim().min(1).max(64).optional(),
    aiInsightApiKey: z.string().max(512).nullable().optional(),
    fastingEnabled: z.boolean().optional(),
    fastingGoalHours: z.number().finite().int().min(1).max(72).optional(),
}).strict().refine(
    (data) => Math.abs((data.proteinPercent + data.carbsPercent + data.fatsPercent) - 100) <= 1,
    { message: 'Macro percentages must sum to 100%' }
);

export async function GET(request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const userId = searchParams.get('userId');

        // Only allow fetching own targets
        if (userId && userId !== session.user.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }

        const effectiveUserId = userId || session.user.id;

        const target = await prisma.userNutritionTarget.findUnique({
            where: { userId: effectiveUserId }
        });

        // Fetch User profile to help calculate BMR
        const user = await prisma.user.findUnique({
            where: { id: effectiveUserId },
            select: {
                weight: true,
                height: true,
                birthDate: true,
                sex: true
            }
        });

        // 30 days ago
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        // Fetch activities from the last 30 days to get avg active calories
        const activities = await prisma.activity.findMany({
            where: {
                userId: effectiveUserId,
                startDate: { gte: thirtyDaysAgo }
            },
            select: { calories: true }
        });

        let totalActiveCals = 0;
        let _countWithCals = 0;
        for (const act of activities) {
            if (act.calories) {
                totalActiveCals += act.calories;
                _countWithCals++;
            }
        }
        // Daily average active calories (divided by 30 days, not just days with workouts, to get daily TDEE addition)
        const avgActiveCalories = totalActiveCals / 30;

        // Default target if none exists
        const returnTarget = target || {
            dailyCalories: 2000,
            proteinPercent: 30,
            carbsPercent: 40,
            fatsPercent: 30,
            exerciseCalorieFactor: 0.5,
            exerciseCalorieSource: 'strava',
            waterTrackingEnabled: false,
            waterGoalMl: 2500,
            aiInsightProvider: 'gemini',
            aiInsightApiKey: null,
            fastingEnabled: false,
            fastingGoalHours: 16
        };

        const estimatedBmr = calculateMifflinStJeorBmr(user);
        const { aiInsightApiKey: _redactedKey, ...safeTarget } = returnTarget;
        return NextResponse.json({
            ...safeTarget,
            hasAiInsightApiKey: Boolean(returnTarget.aiInsightApiKey),
            userProfile: user,
            estimatedBmr,
            avgActiveCalories,
            isDefault: !target
        });
    } catch (error) {
        console.error("Error fetching nutrition target:", error);
        return NextResponse.json({ error: 'Failed to fetch nutrition target' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (await healthDataConsentWithdrawn(session.user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        let rawBody: unknown;
        try {
            rawBody = await request.json();
        } catch {
            return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
        }

        const parsed = nutritionTargetSchema.safeParse(rawBody);
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid nutrition target payload', details: parsed.error.flatten() },
                { status: 400 }
            );
        }

        const {
            userId,
            dailyCalories,
            proteinPercent,
            carbsPercent,
            fatsPercent,
            exerciseCalorieFactor,
            exerciseCalorieSource,
            waterTrackingEnabled,
            waterGoalMl,
            aiInsightProvider,
            aiInsightApiKey,
            fastingEnabled,
            fastingGoalHours
        } = parsed.data;

        // Encrypt API key before storage if provided
        const encryptedApiKey = aiInsightApiKey ? encryptToken(aiInsightApiKey) : undefined;

        // Use session userId, but allow body userId if it matches (backwards compat)
        const effectiveUserId = session.user.id;
        if (userId && userId !== effectiveUserId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }

        const target = await prisma.$transaction(async (tx) => {
            await lockHealthDataUser(tx, effectiveUserId);
            if (await healthDataConsentWithdrawn(effectiveUserId, tx)) {
                throw new HealthDataWithdrawnError();
            }
        const target = return tx.userNutritionTarget.upsert({
            where: { userId: effectiveUserId },
            update: {
                dailyCalories,
                proteinPercent,
                carbsPercent,
                fatsPercent,
                ...(exerciseCalorieFactor !== undefined && { exerciseCalorieFactor }),
                ...(exerciseCalorieSource !== undefined && { exerciseCalorieSource }),
                ...(waterTrackingEnabled !== undefined && { waterTrackingEnabled }),
                ...(waterGoalMl !== undefined && { waterGoalMl }),
                ...(aiInsightProvider !== undefined && { aiInsightProvider }),
                ...(encryptedApiKey !== undefined && { aiInsightApiKey: encryptedApiKey }),
                ...(fastingEnabled !== undefined && { fastingEnabled }),
                ...(fastingGoalHours !== undefined && { fastingGoalHours })
            },
            create: {
                userId: effectiveUserId,
                dailyCalories,
                proteinPercent,
                carbsPercent,
                fatsPercent,
                ...(exerciseCalorieFactor !== undefined && { exerciseCalorieFactor }),
                ...(exerciseCalorieSource !== undefined && { exerciseCalorieSource }),
                ...(waterTrackingEnabled !== undefined && { waterTrackingEnabled }),
                ...(waterGoalMl !== undefined && { waterGoalMl }),
                ...(aiInsightProvider !== undefined && { aiInsightProvider }),
                ...(encryptedApiKey !== undefined && { aiInsightApiKey: encryptedApiKey }),
                ...(fastingEnabled !== undefined && { fastingEnabled }),
                ...(fastingGoalHours !== undefined && { fastingGoalHours })
            }
        });

        });

        const { aiInsightApiKey: _redactedKey, ...safeTarget } = target;
        return NextResponse.json({
            ...safeTarget,
            hasAiInsightApiKey: Boolean(target.aiInsightApiKey),
        });
    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        console.error("Error updating nutrition target:", error);
        return NextResponse.json({ error: 'Failed to update nutrition target' }, { status: 500 });
    }
}
