import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { createSnapshot, wholePlanSnapshotFilter } from '@/lib/plans/snapshot';
import { goalScheduleFields } from '@/lib/plans/revisioned-move';
import { dateLabel } from '@/lib/api/workoutSerializer';
import { invalidateUserDashboardCache } from '@/lib/redis';

type RouteContext = { params: Promise<{ goalId: string }> };

export async function GET(req: Request, ctx: RouteContext) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { goalId } = await ctx.params;

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: session.user.id, deletedAt: null },
            include: {
                workouts: {
                    orderBy: { scheduledDate: 'asc' },
                    include: {
                        linkedActivity: {
                            select: {
                                id: true,
                                userId: true,
                                stravaId: true,
                                type: true,
                                name: true,
                                startDate: true,
                                distance: true,
                                movingTime: true,
                                averageSpeed: true,
                                averageHr: true,
                                totalElevation: true,
                                trimp: true,
                                runningTss: true,
                                bikeTss: true,
                                averageWatts: true,
                                weightedAverageWatts: true,
                            },
                        },
                    },
                },
                subGoals: {
                    where: { deletedAt: null },
                    orderBy: { createdAt: 'asc' },
                    include: {
                        _count: { select: { workouts: true } },
                    },
                },
                paceProfile: true,
                snapshots: {
                    where: wholePlanSnapshotFilter,
                    orderBy: { createdAt: 'desc' },
                    take: 5,
                    select: { id: true, description: true, operation: true, createdAt: true },
                },
            },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        const transformedWorkouts = goal.workouts.map(w => {
            let safeLinkedActivity = null;
            if (w.linkedActivity && w.linkedActivity.userId === session.user.id) {
                const { userId: _omitUserId, ...activityFields } = w.linkedActivity;
                safeLinkedActivity = {
                    ...activityFields,
                    stravaId: (activityFields.stravaId?.toString() ?? null),
                };
            }
            return {
                ...w,
                scheduledDateLocal: w.scheduledDateLocal ? dateLabel(w.scheduledDateLocal) : null,
                linkedActivity: safeLinkedActivity,
            };
        });

        return NextResponse.json({
            plan: {
                ...goal,
                ...goalScheduleFields(goal),
                workouts: transformedWorkouts,
            },
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        console.error('Advanced plan get error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function PATCH(req: Request, ctx: RouteContext) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { goalId } = await ctx.params;
        const body = await req.json();
        const { planSource } = body;

        if (!planSource || planSource !== 'advanced') {
            return NextResponse.json({ error: 'Invalid planSource' }, { status: 400 });
        }

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: session.user.id, deletedAt: null },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Goal not found' }, { status: 404 });
        }

        await prisma.goal.update({
            where: { id: goalId },
            data: { planSource: 'advanced' },
        });

        await invalidateUserDashboardCache(session.user.id);

        return NextResponse.json({ success: true, plan: goal });
    } catch (error) {
        console.error('Advanced plan patch error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function DELETE(req: Request, ctx: RouteContext) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const clientId = getClientIdentifier(req);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) },
            );
        }

        const { goalId } = await ctx.params;

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: session.user.id, deletedAt: null },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        await createSnapshot(goalId, 'Before soft delete', 'delete_plan');

        const now = new Date();

        await prisma.$transaction(async (tx) => {
            await tx.workout.deleteMany({
                where: {
                    goalId,
                    isCompleted: false,
                },
            });

            const subGoals = await tx.goal.findMany({
                where: { parentGoalId: goalId, deletedAt: null },
                select: { id: true },
            });

            if (subGoals.length > 0) {
                const subGoalIds = subGoals.map(sg => sg.id);

                await tx.workout.deleteMany({
                    where: {
                        subGoalId: { in: subGoalIds },
                        isCompleted: false,
                    },
                });

                await tx.goal.updateMany({
                    where: { id: { in: subGoalIds } },
                    data: { deletedAt: now, isActive: false },
                });
            }

            await tx.goal.update({
                where: { id: goalId },
                data: {
                    deletedAt: now,
                    isActive: false,
                },
            });
        });

        await invalidateUserDashboardCache(session.user.id);

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Advanced plan delete error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
