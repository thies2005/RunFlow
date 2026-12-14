import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { lockGoalForWorkoutWrite, revisionRequired } from '@/lib/plans/revisioned-move';
import { invalidateUserDashboardCache } from '@/lib/redis';

// PATCH - Reorder workouts (update scheduledDate)
export async function PATCH(request: NextRequest) {
    try {
        // Rate limiting check (async for Redis support)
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

        const body = await request.json();
        const { workoutId, newDate } = body;

        if (!workoutId || !newDate) {
            return NextResponse.json(
                { error: 'Missing required fields: workoutId and newDate' },
                { status: 400 }
            );
        }

        // Verify workout belongs to user's goal
        const workout = await prisma.workout.findUnique({
            where: { id: workoutId },
            include: { goal: true },
        });

        if (!workout || workout.goal.userId !== session.user.id || Boolean(workout.goal.deletedAt)) {
            return NextResponse.json(
                { error: 'Workout not found or unauthorized' },
                { status: 404 }
            );
        }

        if (workout.goal.requireWorkoutRevisions) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        const parsedDate = new Date(newDate);
        if (Number.isNaN(parsedDate.getTime())) {
            return NextResponse.json(
                { error: 'Invalid newDate' },
                { status: 400 }
            );
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const goal = await lockGoalForWorkoutWrite(tx, workout.goalId, { userId: session.user.id });
            if (!goal) {
                return { status: 404 as const };
            }
            if (goal.requireWorkoutRevisions) {
                return { status: 428 as const };
            }

            const updatedWorkout = await tx.workout.update({
                where: { id: workoutId },
                data: {
                    scheduledDate: parsedDate,
                    scheduledDateLocal: new Date(Date.UTC(parsedDate.getUTCFullYear(), parsedDate.getUTCMonth(), parsedDate.getUTCDate())),
                },
            });
            return { status: 200 as const, workout: updatedWorkout };
        });

        if (txResult.status === 404) {
            return NextResponse.json(
                { error: 'Workout not found or unauthorized' },
                { status: 404 }
            );
        }
        if (txResult.status === 428) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        await invalidateUserDashboardCache(session.user.id);
        return NextResponse.json({ success: true, workout: txResult.workout });
    } catch (error) {
        console.error('Workout reorder error:', error);
        return NextResponse.json(
            { error: 'Failed to reorder workout' },
            { status: 500 }
        );
    }
}
