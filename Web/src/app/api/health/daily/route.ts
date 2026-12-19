import { isValidIsoDate } from '@/lib/readiness/serialization';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { upsertDailyHealthLog, type DailyHealthWeightSource } from '@/lib/health/dailyHealth';
import { parseUtcDayKey, toUtcDayKey } from '@/lib/health/dates';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        // e.g. ?date=2023-10-01
        const { searchParams } = new URL(request.url);
        const dateStr = searchParams.get('date');
        if (!isValidIsoDate(dateStr)) return NextResponse.json({ error: 'Invalid date' }, { status: 400 });

        const requestedDayKey = dateStr;
        const date = parseUtcDayKey(requestedDayKey);

        const dailyHealth = await prisma.dailyHealthLog.findUnique({
            where: {
                userId_date: {
                    userId: session.user.id,
                    date
                }
            }
        });

        // Determine the exercise calorie source preference
        const userTarget = await prisma.userNutritionTarget.findUnique({
            where: { userId: session.user.id },
            select: { exerciseCalorieSource: true }
        });
        const calorieSource = userTarget?.exerciseCalorieSource || 'strava';

        let exerciseCalories = 0;

        if (calorieSource === 'health_connect') {
            // Use active calories from Health Connect (synced to DailyHealthLog)
            exerciseCalories = dailyHealth?.activeCalories || 0;
        } else {
            // Use Strava activity calories (default)
            const endOfDay = new Date(date);
            endOfDay.setUTCDate(endOfDay.getUTCDate() + 1);

            const todayActivities = await prisma.activity.findMany({
                where: {
                    userId: session.user.id,
                    startDate: {
                        gte: date,
                        lt: endOfDay
                    }
                },
                select: { calories: true, movingTime: true, type: true }
            });

            // Sum calories, using a fallback estimation for activities without calorie data
            exerciseCalories = todayActivities.reduce((sum, a) => {
                if (a.calories && a.calories > 0) return sum + a.calories;
                // Fallback: estimate ~7 kcal/min for moderate exercise if Strava didn't provide calories
                if (a.movingTime > 0) return sum + Math.round((a.movingTime / 60) * 7);
                return sum;
            }, 0);
        }

        // Get the latest weight if not in dailyHealth
        let effectiveWeightLog = dailyHealth?.weight != null ? dailyHealth : null;
        if (effectiveWeightLog?.weight == null) {
            effectiveWeightLog = await prisma.dailyHealthLog.findFirst({
                where: {
                    userId: session.user.id,
                    weight: { not: null },
                    date: { lte: date }
                },
                orderBy: {
                    date: 'desc'
                }
            });
        }

        const weightMeasurementDate = effectiveWeightLog?.date ? toUtcDayKey(effectiveWeightLog.date) : null;

        const hasStepHistory = !!(await prisma.dailyHealthLog.findFirst({
            where: {
                userId: session.user.id,
                steps: { not: null }
            },
            select: { id: true }
        }));

        // Get supplement logs for this date (for this user's supplements)
        const supplementLogs = await prisma.supplementLog.findMany({
            where: {
                date,
                supplement: {
                    userId: session.user.id
                }
            },
            include: { supplement: true }
        });

        // Get nutrition logs for this date (using the string date formatted as yyyy-MM-dd)
        const dStrForFood = requestedDayKey;
        const foodLogs = await prisma.nutritionLog.findMany({
            where: {
                userId: session.user.id,
                date: dStrForFood,
            },
            include: { foodItem: true },
            orderBy: { createdAt: 'desc' }
        });

        return NextResponse.json({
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
                hasStepHistory,
                requestedDayKey,
            }
        });
    } catch (error) {
        return handleError(error);
    }
}

export async function POST(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = session.user.id;

        // Re-ingestion gate for withdrawn HEALTH_DATA consent (p3:
        // HEALTH_DATA_WITHDRAWN_INCOMPLETE_CASCADE): withdrawal deletes the
        // user's health rows, so silently re-upserting them must be refused.
        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 400 });
        }

        const body = await request.json();
        const { date: dateStr, action } = body;

        if (!isValidIsoDate(dateStr)) return NextResponse.json({ error: 'Invalid date' }, { status: 400 });
        const date = parseUtcDayKey(dateStr);

        if (!['toggleSupplement', 'toggleStack', 'updateHealth', 'updateWater'].includes(action)) {
            return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
        }

        if (action === 'updateHealth') {
            const { weight, steps, activeCalories, source } = body;
            if ((weight == null && steps == null && activeCalories == null) ||
                (weight != null && (!Number.isFinite(weight) || weight <= 0)) ||
                (steps !== undefined && (!Number.isInteger(steps) || steps < 0 || steps > 2147483647)) ||
                (activeCalories !== undefined && (!Number.isFinite(activeCalories) || activeCalories < 0)) ||
                (source !== undefined && !['manual', 'health_connect', 'strava'].includes(source))) {
                return NextResponse.json({ error: 'Invalid health measurement' }, { status: 400 });
            }
        }
        if (action === 'updateWater' && !Number.isSafeInteger(body.amount)) {
            return NextResponse.json({ error: 'Expected whole millilitres' }, { status: 400 });
        }
        if ((action === 'toggleSupplement' || action === 'toggleStack') && typeof body.taken !== 'boolean') {
            return NextResponse.json({ error: 'Invalid supplement status' }, { status: 400 });
        }

        const txResult = await prisma.$transaction(async (tx) => {
            if (typeof tx.$executeRaw === 'function') {
                await lockHealthDataUser(tx, userId);
            }
            if (await healthDataConsentWithdrawn(userId, tx)) {
                return { status: 400 as const, payload: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
            }

            if (action === 'toggleSupplement') {
                const { supplementId, taken } = body;

                // Verify ownership
                const supp = await tx.supplement.findUnique({ where: { id: supplementId } });
                if (!supp || supp.userId !== userId) {
                    return { status: 404 as const, payload: { error: 'Supplement not found' } };
                }

                const log = await tx.supplementLog.upsert({
                    where: {
                        supplementId_date: { supplementId, date }
                    },
                    update: { taken },
                    create: { supplementId, date, taken }
                });
                return { status: 200 as const, payload: log };
            }

            if (action === 'toggleStack') {
                const { stackId, taken } = body;

                // Verify ownership
                const stack = await tx.supplementStack.findUnique({
                    where: { id: stackId },
                    include: { supplements: true }
                });

                if (!stack || stack.userId !== userId) {
                    return { status: 404 as const, payload: { error: 'Stack not found' } };
                }

                const dayOfWeek = date.getUTCDay();
                const activeSupplements = stack.supplements.filter(s => {
                    const days = s.daysOfWeek as number[] | null | undefined;
                    if (s.isActive === false) return false;
                    if (!days || days.length === 0) return true;
                    return days.includes(dayOfWeek);
                });

                // Batch upsert logs for all active supplements in the stack
                const supplementIds = activeSupplements.map(s => s.id);
                const existingLogs = await tx.supplementLog.findMany({
                    where: {
                        supplementId: { in: supplementIds },
                        date,
                    }
                });
                const existingLogMap = new Map(existingLogs.map(l => [l.supplementId, l]));

                const results = [];
                for (const supp of activeSupplements) {
                    const existingLog = existingLogMap.get(supp.id);
                    if (existingLog) {
                        const log = await tx.supplementLog.update({
                            where: { id: existingLog.id },
                            data: { taken }
                        });
                        results.push(log);
                    } else {
                        const log = await tx.supplementLog.create({
                            data: { supplementId: supp.id, date, taken }
                        });
                        results.push(log);
                    }
                }

                return { status: 200 as const, payload: results };
            }

            if (action === 'updateHealth') {
                const { steps, weight, activeCalories, source } = body as {
                    steps?: number;
                    weight?: number;
                    activeCalories?: number;
                    source?: DailyHealthWeightSource;
                };

                const health = await upsertDailyHealthLog({
                    db: tx,
                    userId,
                    date,
                    source: source || 'manual',
                    steps,
                    weight,
                    activeCalories,
                });
                return { status: 200 as const, payload: health };
            }

            // action === 'updateWater'
            const { amount } = body; // Can be + or -

            const existing = await tx.dailyHealthLog.findUnique({
                where: {
                    userId_date: { userId, date }
                }
            });

            const newAmount = Math.max(0, (existing?.waterIntake || 0) + amount);

            if (newAmount > 2147483647) {
                return { status: 400 as const, payload: { error: 'Water total out of range' } };
            }

            const health = await tx.dailyHealthLog.upsert({
                where: {
                    userId_date: { userId, date }
                },
                update: {
                    waterIntake: newAmount
                },
                create: {
                    userId,
                    date,
                    waterIntake: newAmount
                }
            });
            return { status: 200 as const, payload: health };
        });

        return NextResponse.json(txResult.payload, { status: txResult.status });

    } catch (error) {
        return handleError(error);
    }
}
