import { isValidIsoDate } from '@/lib/readiness/serialization';
import { nutritionSnapshot } from '@/lib/health/nutrition';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE, HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export async function POST(request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const userId = session.user.id;

        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const body = await request.json();
        const { date, mealType, quantity, foodItem } = body;

        if (!isValidIsoDate(date) || typeof mealType !== 'string' || !mealType.trim()) {
            return NextResponse.json({ error: 'Invalid date or meal type' }, { status: 400 });
        }

        if (
            typeof quantity !== 'number' ||
            !Number.isFinite(quantity) ||
            quantity <= 0 ||
            quantity > 1000
        ) {
            return NextResponse.json({ error: 'Invalid quantity' }, { status: 400 });
        }

        if (
            !foodItem ||
            typeof foodItem !== 'object' ||
            typeof foodItem.calories !== 'number' ||
            !Number.isFinite(foodItem.calories) ||
            foodItem.calories < 0 ||
            typeof foodItem.protein !== 'number' ||
            !Number.isFinite(foodItem.protein) ||
            foodItem.protein < 0 ||
            typeof foodItem.carbs !== 'number' ||
            !Number.isFinite(foodItem.carbs) ||
            foodItem.carbs < 0 ||
            typeof foodItem.fats !== 'number' ||
            !Number.isFinite(foodItem.fats) ||
            foodItem.fats < 0
        ) {
            return NextResponse.json({ error: 'Invalid food item data' }, { status: 400 });
        }

        const log = await prisma.$transaction(async (tx) => {
            await lockHealthDataUser(tx, userId);
            if (await healthDataConsentWithdrawn(userId, tx)) {
                throw new HealthDataWithdrawnError();
            }
            const existing = foodItem.barcode ? await tx.foodItem.findUnique({
                where: { barcode: String(foodItem.barcode) },
            }) : null;
            const dbFoodItem = existing && (!existing.userId || existing.userId === userId)
                ? existing
                : await tx.foodItem.create({
                    data: {
                        userId,
                        name: foodItem.name,
                        brand: foodItem.brand,
                        barcode: null,
                        servingSize: foodItem.servingSize,
                        ...nutritionSnapshot(foodItem, 1),
                    },
                });

            return tx.nutritionLog.create({
                data: {
                    userId,
                    date,
                    mealType,
                    quantity,
                    ...nutritionSnapshot(dbFoodItem, quantity),
                    foodItemId: dbFoodItem.id,
                },
            });
        });

        return NextResponse.json(log);
    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
