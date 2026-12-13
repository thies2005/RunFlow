import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { lockGoalForWorkoutWrite, revisionRequired } from '@/lib/plans/revisioned-move';
import { invalidateUserDashboardCache } from '@/lib/redis';

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const workout = await prisma.workout.findUnique({
            where: { id },
            include: { goal: true }
        });

        if (!workout || workout.goal.userId !== session.user.id || Boolean(workout.goal.deletedAt)) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }

        if (workout.goal.requireWorkoutRevisions) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const goal = await lockGoalForWorkoutWrite(tx, workout.goalId, { userId: session.user.id });
            if (!goal) {
                return { status: 403 as const };
            }
            if (goal.requireWorkoutRevisions) {
                return { status: 428 as const };
            }

            const updated = await tx.workout.update({
                where: { id },
                data: { isCompleted: true, completedAt: new Date() }
            });
            return { status: 200 as const, workout: updated };
        });

        if (txResult.status === 403) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }
        if (txResult.status === 428) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        await invalidateUserDashboardCache(session.user.id);
        return NextResponse.json(txResult.workout);
    } catch (error) {
        console.error('Complete workout error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
