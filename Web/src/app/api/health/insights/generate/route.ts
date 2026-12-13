import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { reserveUsageSlot, releaseUsageReservation, incrementUsage, countTokens } from '@/lib/ai';
import { executeCompletionWithFallback } from '@/lib/ai/executor';
import { toSafeUserError } from '@/lib/ai/errors';
import { logger } from '@/lib/logging/logger';
import { auth } from '@/auth';
import { subDays, format } from 'date-fns';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export async function POST(_request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = session.user.id;

        // Re-ingestion gate for withdrawn HEALTH_DATA consent (p3:
        // HEALTH_DATA_WITHDRAWN_INCOMPLETE_CASCADE): withdrawal deletes the
        // user's health insights, so generating and storing new ones must be
        // refused.
        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const userSettings = await prisma.userAiSettings.findUnique({
            where: { userId },
        });

        if (!userSettings?.adminAllowed) {
            return NextResponse.json(
                { error: 'AI access is not enabled for your account. Contact an administrator.', errorCode: 'AI_DISABLED' },
                { status: 403 }
            );
        }

        if (!userSettings.aiEnabled) {
            return NextResponse.json(
                { error: 'AI features are currently disabled. Enable them in your AI settings.', errorCode: 'AI_DISABLED' },
                { status: 403 }
            );
        }

        if (!userSettings.accessNutritionLogs) {
            return NextResponse.json(
                { error: 'Nutrition log access is disabled in AI Settings.' },
                { status: 403 }
            );
        }

        const target = await prisma.userNutritionTarget.findUnique({
            where: { userId }
        });

        if (!target) {
            return NextResponse.json({ error: 'Nutrition targets not set.' }, { status: 400 });
        }

        // Calculate last 7 days range
        const endDateObj = new Date();
        const startDateObj = subDays(endDateObj, 7);
        const endDateStr = format(endDateObj, 'yyyy-MM-dd');
        const startDateStr = format(startDateObj, 'yyyy-MM-dd');

        // Fetch logs
        const foodLogs = await prisma.nutritionLog.findMany({
            where: {
                userId,
                date: { gte: startDateStr, lte: endDateStr }
            }
        });

        // Group by day to get daily averages
        const dailyTotals: Record<string, { cals: number, pro: number, carbs: number, fat: number }> = {};
        for (const log of foodLogs) {
            const dateStr = log.date;
            if (!dailyTotals[dateStr]) dailyTotals[dateStr] = { cals: 0, pro: 0, carbs: 0, fat: 0 };
            
            dailyTotals[dateStr].cals += log.calories || 0;
            dailyTotals[dateStr].pro += log.protein || 0;
            dailyTotals[dateStr].carbs += log.carbs || 0;
            dailyTotals[dateStr].fat += log.fats || 0;
        }

        const daysLogged = Object.keys(dailyTotals).length;
        if (daysLogged === 0) {
            return NextResponse.json({ error: 'Not enough data in the last 7 days to generate insights.' }, { status: 400 });
        }

        let sumCals = 0, sumPro = 0, sumCarbs = 0, sumFat = 0;
        for (const day of Object.values(dailyTotals)) {
            sumCals += day.cals; sumPro += day.pro; sumCarbs += day.carbs; sumFat += day.fat;
        }

        const avgCals = Math.round(sumCals / daysLogged);
        const avgPro = Math.round(sumPro / daysLogged);
        const avgCarbs = Math.round(sumCarbs / daysLogged);
        const avgFat = Math.round(sumFat / daysLogged);

        const prompt = `You are an expert nutrition and fitness coach. I am providing you with my nutritional data from the last 7 days (logged across ${daysLogged} days).

MY TARGETS:
- Calories: ${target.dailyCalories} kcal/day
- Protein: ${target.proteinPercent}%
- Carbs: ${target.carbsPercent}%
- Fats: ${target.fatsPercent}%

MY AVERAGES OVER THE LAST 7 DAYS:
- Calories: ${avgCals} kcal/day
- Protein: ${avgPro}g/day
- Carbs: ${avgCarbs}g/day
- Fats: ${avgFat}g/day

Please provide a short, actionable weekly insight report (max 3 short paragraphs). 
1. Acknowledge my consistency or point out what I'm doing well.
2. Highlight the biggest gap between my target and my actual intake.
3. Suggest one concrete, actionable tip to improve my nutrition next week based on this data.

Write directly to me (e.g., "You did a great job..."). Use markdown formatting. Keep it encouraging but data-driven.`;

        const reservation = await reserveUsageSlot(userId);
        if (!reservation.allowed) {
            const reason = reservation.reason || 'AI usage limit reached';
            if (reason === 'AI not configured' || reason.includes('Add your own API key')) {
                return NextResponse.json(
                    { error: reason, errorCode: 'NOT_CONFIGURED' },
                    { status: 403 }
                );
            }
            if (reason.includes('not enabled')) {
                return NextResponse.json(
                    { error: reason, errorCode: 'AI_DISABLED' },
                    { status: 403 }
                );
            }
            return NextResponse.json(
                { error: reason, errorCode: 'USER_LIMIT_REACHED' },
                { status: 429 }
            );
        }

        let result;
        try {
            result = await executeCompletionWithFallback(userId, 'healthInsights', [
                { role: 'user', content: prompt },
            ]);
        } catch (genError) {
            if (reservation.claimed) {
                await releaseUsageReservation(userId, reservation.claimedAt).catch(() => undefined);
            }
            throw genError;
        }

        const insightContent = result.text;

        try {
            const inputTokens = countTokens(prompt, result.targetUsed.model);
            const outputTokens = countTokens(insightContent, result.targetUsed.model);

            await incrementUsage(
                userId,
                { inputTokens, outputTokens },
                result.targetUsed.providerId,
                { skipMessageIncrement: true, model: result.targetUsed.model }
            );
        } catch (usageError) {
            logger.warn('[Insights Generator] Failed to record token usage', {
                userId,
                error: usageError instanceof Error ? usageError.message : String(usageError),
            });
        }

        // Save Insight under health-data user lock so concurrent consent withdrawal cannot race
        const newInsight = await prisma.$transaction(async (tx) => {
            await lockHealthDataUser(tx, userId);
            if (await healthDataConsentWithdrawn(userId, tx)) {
                return null;
            }
            return tx.healthInsight.create({
                data: {
                    userId,
                    date: new Date(),
                    rangeStart: startDateObj,
                    rangeEnd: endDateObj,
                    content: insightContent,
                    metrics: { avgCals, avgPro, avgCarbs, avgFat, daysLogged }
                }
            });
        });

        if (!newInsight) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        return NextResponse.json(newInsight);

    } catch (error) {
        logger.error('[Insights Generator] Unexpected error', {
            error: error instanceof Error ? error.message : String(error),
        });
        const safe = toSafeUserError(error);
        return NextResponse.json(
            {
                error: safe.message,
                errorCode: safe.code,
                ...(safe.retryAfterSeconds !== undefined ? { retryAfterSeconds: safe.retryAfterSeconds } : {}),
            },
            { status: safe.httpStatus }
        );
    }
}
