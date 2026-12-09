import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { getCurrentUtcDayKey, parseUtcDayKey, toUtcDayKey } from '@/lib/health/dates';
import { serializeDailyRecord, parseDateOnly } from '@/lib/readiness/serialization';

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = session.user.id;
        const { searchParams } = new URL(request.url);
        const dateStr = searchParams.get('date') || getCurrentUtcDayKey();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            return NextResponse.json({ error: 'Invalid date' }, { status: 400 });
        }
        const date = parseUtcDayKey(dateStr);
        if (Number.isNaN(date.getTime()) || toUtcDayKey(date) !== dateStr) {
            return NextResponse.json({ error: 'Invalid date' }, { status: 400 });
        }

        const requestedDayKey = dateStr;
        const endOfDay = new Date(date);
        endOfDay.setUTCDate(endOfDay.getUTCDate() + 1);

        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        const readinessDate = parseDateOnly(requestedDayKey);

        const [
            dailyHealth,
            userTarget,
            stepHistoryRow,
            supplementLogs,
            foodLogs,
            supplements,
            stacks,
            userProfile,
            recentActivities,
            currentFastingSession,
            fastingHistory,
            readinessRecord,
        ] = await Promise.all([
            prisma.dailyHealthLog.findUnique({
                where: { userId_date: { userId, date } },
            }),
            prisma.userNutritionTarget.findUnique({
                where: { userId },
            }),
            prisma.dailyHealthLog.findFirst({
                where: { userId, steps: { not: null } },
                select: { id: true },
            }),
            prisma.supplementLog.findMany({
                where: {
                    date,
                    supplement: { userId },
                },
                include: { supplement: true },
            }),
            prisma.nutritionLog.findMany({
                where: { userId, date: requestedDayKey },
                include: { foodItem: true },
                orderBy: { createdAt: 'desc' },
            }),
            prisma.supplement.findMany({
                where: { userId },
                orderBy: [{ timeOfDay: 'asc' }, { order: 'asc' }],
                include: { stack: true },
            }),
            prisma.supplementStack.findMany({
                where: { userId },
                orderBy: [{ timeOfDay: 'asc' }, { order: 'asc' }],
                include: { supplements: true },
            }),
            prisma.user.findUnique({
                where: { id: userId },
                select: {
                    weight: true,
                    height: true,
                    birthDate: true,
                    sex: true,
                },
            }),
            prisma.activity.findMany({
                where: {
                    userId,
                    OR: [
                        { startDate: { gte: thirtyDaysAgo } },
                        { startDate: { gte: date, lt: endOfDay } },
                    ],
                },
                select: {
                    calories: true,
                    movingTime: true,
                    type: true,
                    startDate: true,
                },
                take: 1000,
            }),
            prisma.fastingSession.findFirst({
                where: { userId, endTime: null },
                orderBy: { startTime: 'desc' },
            }),
            prisma.fastingSession.findMany({
                where: { userId, endTime: { not: null } },
                orderBy: { endTime: 'desc' },
                take: 10,
            }),
            prisma.dailyReadinessRecord.findUnique({
                where: { userId_date: { userId, date: readinessDate } },
            }),
        ]);

        // Carried-forward latest weight only if today's log has no weight
        let effectiveWeightLog = dailyHealth?.weight != null ? dailyHealth : null;
        if (effectiveWeightLog?.weight == null) {
            effectiveWeightLog = await prisma.dailyHealthLog.findFirst({
                where: {
                    userId,
                    weight: { not: null },
                    date: { lte: date },
                },
                orderBy: { date: 'desc' },
            });
        }

        const weightMeasurementDate = effectiveWeightLog?.date ? toUtcDayKey(effectiveWeightLog.date) : null;

        // Compute today's exercise calories and 30-day average active calories from the single activity query
        const calorieSource = userTarget?.exerciseCalorieSource || 'strava';
        let exerciseCalories = 0;
        let totalActiveCals30d = 0;

        for (const act of recentActivities) {
            if (act.startDate >= thirtyDaysAgo && act.calories) {
                totalActiveCals30d += act.calories;
            }
            if (calorieSource !== 'health_connect' && act.startDate >= date && act.startDate < endOfDay) {
                if (act.calories && act.calories > 0) {
                    exerciseCalories += act.calories;
                } else if (act.movingTime > 0) {
                    exerciseCalories += Math.round((act.movingTime / 60) * 7);
                }
            }
        }
        if (calorieSource === 'health_connect') {
            exerciseCalories = dailyHealth?.activeCalories || 0;
        }

        const avgActiveCalories = totalActiveCals30d / 30;

        const daily = {
            dailyHealth: dailyHealth
                ? {
                    ...dailyHealth,
                    weight: effectiveWeightLog?.weight ?? null,
                    weightMeasurementDate,
                    isWeightCarriedForward: !!weightMeasurementDate && weightMeasurementDate !== requestedDayKey,
                }
                : {
                    steps: 0,
                    weight: effectiveWeightLog?.weight ?? null,
                    weightMeasurementDate,
                    isWeightCarriedForward: !!weightMeasurementDate && weightMeasurementDate !== requestedDayKey,
                    waterIntake: 0,
                    date,
                },
            exerciseCalories,
            supplementLogs,
            foodLogs,
            meta: {
                hasStepHistory: !!stepHistoryRow,
                requestedDayKey,
            },
        };

        const returnTarget = userTarget || {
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
            fastingGoalHours: 16,
        };
        const { aiInsightApiKey: _redactedKey, ...safeTarget } = returnTarget;
        const target = {
            ...safeTarget,
            hasAiInsightApiKey: Boolean(returnTarget.aiInsightApiKey),
            userProfile,
            avgActiveCalories,
            isDefault: !userTarget,
        };

        const fasting = {
            currentSession: currentFastingSession,
            history: fastingHistory,
            goalHours: userTarget?.fastingGoalHours || 16,
            enabled: userTarget?.fastingEnabled || false,
        };

        const readiness = readinessRecord ? serializeDailyRecord(readinessRecord) : null;

        return NextResponse.json({
            daily,
            supplements,
            stacks,
            target,
            fasting,
            readiness,
        });
    } catch (error) {
        return handleError(error);
    }
}
