import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

const MAX_BATCH_NUTRITION_ITEMS = 50;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidNonNegativeNumber(v: unknown, max: number): v is number {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
}

export async function POST(request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        
        const userId = session.user.id;
        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json(
                { error: HEALTH_DATA_WITHDRAWN_MESSAGE },
                { status: 403 }
            );
        }

        const body = await request.json();
        const { date, mealType, items } = body;

        if (typeof date !== 'string' || !DATE_PATTERN.test(date) || typeof mealType !== 'string' || !mealType.trim() || !Array.isArray(items) || items.length === 0) {
            return NextResponse.json({ error: 'Missing required fields or empty items list' }, { status: 400 });
        }

        if (items.length > MAX_BATCH_NUTRITION_ITEMS) {
            return NextResponse.json({ error: `Batch size exceeds maximum of ${MAX_BATCH_NUTRITION_ITEMS} items` }, { status: 400 });
        }

        for (const item of items) {
            if (
                !item ||
                typeof item.foodItemId !== 'string' ||
                !item.foodItemId.trim() ||
                !isValidNonNegativeNumber(item.quantity, 1000) ||
                item.quantity <= 0 ||
                !isValidNonNegativeNumber(item.calories, 25000) ||
                !isValidNonNegativeNumber(item.protein, 2000) ||
                !isValidNonNegativeNumber(item.carbs, 2000) ||
                !isValidNonNegativeNumber(item.fats, 2000)
            ) {
                return NextResponse.json({ error: 'Invalid nutrition item values in batch' }, { status: 400 });
            }
        }

        const distinctFoodItemIds = Array.from(new Set(items.map((item: { foodItemId: string }) => item.foodItemId)));

        const txResult = await prisma.$transaction(async (tx) => {
            if (typeof tx.$executeRaw === 'function') {
                await lockHealthDataUser(tx, userId);
            }
            if (await healthDataConsentWithdrawn(userId, tx)) {
                return { status: 403 as const, payload: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
            }

            // Verify every distinct foodItemId exists and is accessible (global or owned by user)
            const accessibleFoods = await tx.foodItem.findMany({
                where: {
                    id: { in: distinctFoodItemIds },
                    OR: [{ userId: null }, { userId }],
                },
                select: { id: true },
            });
            if (accessibleFoods.length !== distinctFoodItemIds.length) {
                return {
                    status: 404 as const,
                    payload: { error: 'One or more food items were not found or are inaccessible' },
                };
            }

            const createOperations = items.map((item: any) => ({
                userId,
                date,
                mealType,
                quantity: item.quantity,
                calories: item.calories,
                protein: item.protein,
                carbs: item.carbs,
                fats: item.fats,
                foodItemId: item.foodItemId,
                // Include optional micronutrients if present
                fiber: item.fiber,
                sugar: item.sugar,
                saturatedFat: item.saturatedFat,
                sodium: item.sodium,
                potassium: item.potassium,
                cholesterol: item.cholesterol,
                calcium: item.calcium,
                iron: item.iron,
            }));

            const result = await tx.nutritionLog.createMany({
                data: createOperations,
            });

            return { status: 200 as const, payload: { success: true, count: result.count } };
        });

        return NextResponse.json(txResult.payload, { status: txResult.status });

    } catch (error) {
        console.error("Error in batch logging food:", error);
        return NextResponse.json({ error: 'Failed to batch log foods' }, { status: 500 });
    }
}
