import { activityAccountChanged } from '@/lib/activities/account';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses, handleApiError } from '@/lib/api/apiResponse';
import { createPlanWithWorkouts, PlanCreateInputSchema, normalizePlanInput } from '@/lib/services/plan-creation';
import { enrichWorkoutForResponse } from '@/lib/api/workoutSerializer';
import { goalScheduleFields } from '@/lib/plans/revisioned-move';
import { invalidateUserDashboardCache } from '@/lib/redis';

async function authenticate(request: NextRequest): Promise<string | null> {
    const user = await getAuthenticatedUser(request);
    return user?.id ?? null;
}

export async function GET(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(rateLimitResult.retryAfter);
        }

        const userId = await authenticate(request);
        if (!userId) {
            return errorResponses.unauthorized();
        }

        if (activityAccountChanged(request, userId)) {
            return NextResponse.json({ error: 'Account changed. Reload to continue.' }, { status: 409 });
        }

        const url = new URL(request.url);
        const includeDeleted = url.searchParams.get('includeDeleted') === 'true';
        const planSource = url.searchParams.get('planSource');
        const parentOnly = url.searchParams.get('parentOnly') === 'true';

        const goals = await prisma.$transaction(tx => tx.goal.findMany({
            where: {
                userId,
                ...(includeDeleted ? {} : { deletedAt: null }),
                ...(planSource && { planSource }),
                ...(parentOnly && { parentGoalId: null }),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            include: {
                workouts: {
                    orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }],
                },
                subGoals: {
                    where: { deletedAt: null },
                    orderBy: { createdAt: 'asc' },
                },
                _count: {
                    select: { workouts: true, snapshots: true },
                },
            },
        }), { isolationLevel: 'RepeatableRead' });

        const enrichedGoals = goals.map(goal => ({
            ...goal,
            ...goalScheduleFields(goal),
            workouts: goal.workouts.map(enrichWorkoutForResponse),
            workoutCoverage: { complete: true, returned: goal.workouts.length, total: goal._count.workouts },
        }));

        return NextResponse.json({ goals: enrichedGoals }, { headers: rateLimitHeaders(rateLimitResult) });
    } catch (error) {
        return handleApiError(error, { path: '/api/plans' });
    }
}

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(rateLimitResult.retryAfter);
        }

        const userId = await authenticate(request);
        if (!userId) {
            return errorResponses.unauthorized();
        }

        const body = await request.json();
        const parsed = PlanCreateInputSchema.safeParse(body);
        if (!parsed.success) {
            return errorResponses.validation('Validation failed', parsed.error.flatten());
        }

        const normalized = normalizePlanInput(parsed.data, userId);
        const userProfile = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                hrMax: true,
                hrRest: true,
                thresholdHeartRate: true,
                hrZone1Max: true,
                hrZone2Max: true,
                hrZone3Max: true,
                hrZone4Max: true,
                hrZone5Max: true,
                hrZone6Max: true,
            },
        });

        const { goal } = await createPlanWithWorkouts({
            ...normalized,
            thresholdHeartRate: normalized.thresholdHeartRate ?? userProfile?.thresholdHeartRate ?? null,
            hrZoneMethod: normalized.hrZoneMethod ?? 'CUSTOM',
            hrZone1Max: normalized.hrZone1Max ?? userProfile?.hrZone1Max ?? null,
            hrZone2Max: normalized.hrZone2Max ?? userProfile?.hrZone2Max ?? null,
            hrZone3Max: normalized.hrZone3Max ?? userProfile?.hrZone3Max ?? null,
            hrZone4Max: normalized.hrZone4Max ?? userProfile?.hrZone4Max ?? null,
            hrZone5Max: normalized.hrZone5Max ?? userProfile?.hrZone5Max ?? null,
            hrZone6Max: normalized.hrZone6Max ?? userProfile?.hrZone6Max ?? null,
            hrMax: normalized.maxHeartRate ?? userProfile?.hrMax ?? null,
            hrRest: normalized.restingHeartRate ?? userProfile?.hrRest ?? null,
        });

        const enrichedGoal = {
            ...goal,
            ...goalScheduleFields(goal),
            ...(goal.workouts && { workouts: goal.workouts.map(enrichWorkoutForResponse) }),
        };

        await invalidateUserDashboardCache(userId);

        // Return aliased as both goal and plan for backward compatibility
        return NextResponse.json({ goal: enrichedGoal, plan: enrichedGoal }, {
            status: 201,
            headers: rateLimitHeaders(rateLimitResult),
        });
    } catch (error) {
        return handleApiError(error, { path: '/api/plans' });
    }
}
