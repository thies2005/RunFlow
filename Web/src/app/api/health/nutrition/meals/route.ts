import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';

const MAX_MEALS_BODY_BYTES = 64 * 1024;
const MAX_MEAL_ITEMS = 50;

const mealItemSchema = z.object({
    name: z.string().trim().min(1).max(200),
    estimatedGrams: z.number().finite().min(0).max(50_000).optional().default(0),
    calories: z.number().finite().min(0).max(50_000).optional().default(0),
    protein: z.number().finite().min(0).max(5_000).optional().default(0),
    carbs: z.number().finite().min(0).max(5_000).optional().default(0),
    fats: z.number().finite().min(0).max(5_000).optional().default(0),
});

const createMealSchema = z.object({
    name: z.string().trim().min(1).max(200),
    items: z.array(mealItemSchema).min(1).max(MAX_MEAL_ITEMS),
    totalCalories: z.number().finite().min(0).max(100_000).optional().default(0),
    totalProtein: z.number().finite().min(0).max(10_000).optional().default(0),
    totalCarbs: z.number().finite().min(0).max(10_000).optional().default(0),
    totalFats: z.number().finite().min(0).max(10_000).optional().default(0),
});

// GET /api/health/nutrition/meals
// Meals are always scoped to the authenticated session user; any client-supplied
// userId is ignored (mirrors /api/mobile/v1/health/nutrition/meals).
export async function GET() {
    const session = await auth();
    if (!session?.user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = session.user.id;

    try {
        const meals = await prisma.savedMeal.findMany({
            where: { userId },
            include: { items: true },
            orderBy: { updatedAt: 'desc' },
        });

        return NextResponse.json(meals);
    } catch {
        return NextResponse.json({ error: 'Failed to fetch meals' }, { status: 500 });
    }
}

// POST /api/health/nutrition/meals
export async function POST(request: Request) {
    const clientId = getClientIdentifier(request);
    const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);
    if (!rateLimitResult.allowed) {
        return NextResponse.json(
            { error: 'Too many requests. Please try again later.' },
            { status: 429, headers: rateLimitHeaders(rateLimitResult) }
        );
    }

    const session = await auth();
    if (!session?.user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userId = session.user.id;

    if (await healthDataConsentWithdrawn(userId)) {
        return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
    }

    try {
        const rawBody = await readBodyWithLimit(request, MAX_MEALS_BODY_BYTES);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }

        let rawJson: unknown;
        try {
            rawJson = JSON.parse(rawBody);
        } catch {
            return NextResponse.json({ error: 'Malformed JSON payload' }, { status: 400 });
        }

        const parsed = createMealSchema.safeParse(rawJson);
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid meal payload', details: parsed.error.issues.map((i) => i.message) },
                { status: 400 }
            );
        }

        const { name, items, totalCalories, totalProtein, totalCarbs, totalFats } = parsed.data;

        // userId derives from the session only; a body-supplied userId is never trusted.
        const txResult = typeof prisma.$transaction === 'function'
            ? await prisma.$transaction(async (tx) => {
                if (typeof tx.$executeRaw === 'function') {
                    await lockHealthDataUser(tx, userId);
                }
                if (await healthDataConsentWithdrawn(userId, tx)) {
                    return { withdrawn: true as const };
                }
                const meal = await tx.savedMeal.create({
                    data: {
                        userId,
                        name,
                        totalCalories,
                        totalProtein,
                        totalCarbs,
                        totalFats,
                        items: {
                            create: items.map((item) => ({
                                name: item.name,
                                estimatedGrams: item.estimatedGrams,
                                calories: item.calories,
                                protein: item.protein,
                                carbs: item.carbs,
                                fats: item.fats,
                            })),
                        },
                    },
                    include: { items: true },
                });
                return { withdrawn: false as const, meal };
            })
            : {
                withdrawn: false as const,
                meal: await prisma.savedMeal.create({
                    data: {
                        userId,
                        name,
                        totalCalories,
                        totalProtein,
                        totalCarbs,
                        totalFats,
                        items: {
                            create: items.map((item) => ({
                                name: item.name,
                                estimatedGrams: item.estimatedGrams,
                                calories: item.calories,
                                protein: item.protein,
                                carbs: item.carbs,
                                fats: item.fats,
                            })),
                        },
                    },
                    include: { items: true },
                }),
            };

        if (txResult.withdrawn) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        return NextResponse.json(txResult.meal, { headers: rateLimitHeaders(rateLimitResult) });
    } catch {
        return NextResponse.json({ error: 'Failed to save meal' }, { status: 500 });
    }
}

// DELETE /api/health/nutrition/meals?id=...
export async function DELETE(request: Request) {
    const session = await auth();
    if (!session?.user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
        return NextResponse.json({ error: 'Meal id is required' }, { status: 400 });
    }

    try {
        // Owner-bound lookup: a meal id belonging to another user is treated as not found.
        const existing = await prisma.savedMeal.findFirst({
            where: { id, userId: session.user.id },
        });

        if (!existing) {
            return NextResponse.json({ error: 'Not found' }, { status: 404 });
        }

        await prisma.savedMeal.delete({ where: { id } });
        return NextResponse.json({ success: true });
    } catch {
        return NextResponse.json({ error: 'Failed to delete meal' }, { status: 500 });
    }
}
