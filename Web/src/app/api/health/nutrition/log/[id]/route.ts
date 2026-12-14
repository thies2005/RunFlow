import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE, HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const log = await prisma.nutritionLog.findUnique({
            where: { id }
        });

        if (!log || log.userId !== session.user.id) {
            return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
        }

        await prisma.nutritionLog.delete({
            where: { id }
        });

        return NextResponse.json({ success: true });
    } catch (error) {
        return handleError(error);
    }
}

export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        if (await healthDataConsentWithdrawn(session.user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const body = await request.json();
        const { quantity, mealType } = body;

        if (!quantity || !mealType) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        const newQty = Number(quantity);
        if (!Number.isFinite(newQty) || newQty <= 0 || newQty > 1000) {
            return NextResponse.json({ error: 'Invalid quantity (must be between 0 and 1000)' }, { status: 400 });
        }

        const updatedLog = await prisma.$transaction(async (tx) => {
            await lockHealthDataUser(tx, session.user.id);
            if (await healthDataConsentWithdrawn(session.user.id, tx)) {
                throw new HealthDataWithdrawnError();
            }

            const log = await tx.nutritionLog.findUnique({
                where: { id },
                include: { foodItem: true }
            });

            if (!log || log.userId !== session.user.id) {
                return null;
            }

            const food = log.foodItem;

            return tx.nutritionLog.update({
                where: { id },
                data: {
                    quantity: newQty,
                    mealType,
                    calories: food.calories * newQty,
                    protein: food.protein * newQty,
                    carbs: food.carbs * newQty,
                    fats: food.fats * newQty,
                }
            });
        });

        if (!updatedLog) {
            return NextResponse.json({ error: 'Not found or unauthorized' }, { status: 404 });
        }

        return NextResponse.json(updatedLog);
    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return handleError(error);
    }
}
