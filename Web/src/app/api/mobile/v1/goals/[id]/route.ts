import { invalidateUserDashboardCache } from '@/lib/redis';
/**
 * Mobile Goal Detail Endpoint
 * 
 * GET /api/mobile/v1/goals/[id] - Get goal details
 * PUT /api/mobile/v1/goals/[id] - Update goal
 * DELETE /api/mobile/v1/goals/[id] - Delete goal
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses, handleApiError } from '@/lib/api/apiResponse';
import { z } from 'zod';
import { serializeWorkoutDates } from '@/lib/api/workoutSerializer';
import { goalScheduleFields } from '@/lib/plans/revisioned-move';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE, HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(
                rateLimitResult.retryAfter
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return errorResponses.unauthorized();
        }

        const goal = await prisma.goal.findFirst({
            where: { id, userId: user.id, deletedAt: null },
            include: {
                workouts: {
                    orderBy: { scheduledDate: 'asc' }
                }
            }
        });

        if (!goal) {
            return errorResponses.notFound('Goal');
        }

        const serialized = {
            ...goal,
            ...goalScheduleFields(goal),
            raceDate: goal.raceDate?.toISOString() ?? null,
            createdAt: goal.createdAt.toISOString(),
            updatedAt: goal.updatedAt.toISOString(),
            completedAt: goal.completedAt?.toISOString() || null,
            workouts: goal.workouts.map(serializeWorkoutDates)
        };

        return NextResponse.json({ goal: serialized }, { headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return handleApiError(error, {
            path: `/api/mobile/v1/goals/${id}`
        });
    }
}

export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(
                rateLimitResult.retryAfter
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return errorResponses.unauthorized();
        }

        const existingGoal = await prisma.goal.findFirst({
            where: { id, userId: user.id, deletedAt: null }
        });

        if (!existingGoal) {
            return errorResponses.notFound('Goal');
        }

        const goalUpdateSchema = z.object({
            name: z.string().min(1).max(255).optional(),
            targetTime: z.number().int().positive().optional(),
            isActive: z.boolean().optional(),
            currentVdot: z.number().positive().optional(),
        });

        const body = await request.json();
        
        try {
            goalUpdateSchema.parse(body);
        } catch (validationError) {
            return NextResponse.json(
                { error: 'Invalid input data', details: validationError },
                { status: 400 }
            );
        }

        const { name, targetTime, isActive, currentVdot } = body;

        if (currentVdot !== undefined && await healthDataConsentWithdrawn(user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const goal = await prisma.$transaction(async (tx) => {
            await lockHealthDataUser(tx, user.id);
            if (currentVdot !== undefined && await healthDataConsentWithdrawn(user.id, tx)) {
                throw new HealthDataWithdrawnError();
            }
            const liveGoal = await tx.goal.findFirst({
                where: { id, userId: user.id, deletedAt: null },
                select: { id: true },
            });
            if (!liveGoal) {
                return null;
            }
            if (isActive === true) {
                await tx.goal.updateMany({
                    where: { userId: user.id, id: { not: id }, isActive: true, deletedAt: null },
                    data: { isActive: false },
                });
            }
            return tx.goal.update({
                where: { id, userId: user.id },
                data: {
                    name: name !== undefined ? name : undefined,
                    targetTime: targetTime !== undefined ? targetTime : undefined,
                    isActive: isActive !== undefined ? isActive : undefined,
                    currentVdot: currentVdot !== undefined ? currentVdot : undefined,
                }
            });
        });

        if (!goal) {
            return errorResponses.notFound('Goal');
        }

        await invalidateUserDashboardCache(user.id);

        return NextResponse.json({
            goal: {
                ...goal,
                ...goalScheduleFields(goal),
                raceDate: goal.raceDate?.toISOString() ?? null,
                createdAt: goal.createdAt.toISOString(),
                updatedAt: goal.updatedAt.toISOString(),
                completedAt: goal.completedAt?.toISOString() || null
            }
        }, { headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return handleApiError(error, {
            path: `/api/mobile/v1/goals/${id}`
        });
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(
                rateLimitResult.retryAfter
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return errorResponses.unauthorized();
        }

        const goal = await prisma.goal.findFirst({
            where: { id, userId: user.id, deletedAt: null }
        });

        if (!goal) {
            return errorResponses.notFound('Goal');
        }

        await prisma.goal.update({
            where: { id },
            data: { deletedAt: new Date(), isActive: false },
        });

        await invalidateUserDashboardCache(user.id);
        return NextResponse.json({ success: true }, { headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return handleApiError(error, {
            path: `/api/mobile/v1/goals/${id}`
        });
    }
}
