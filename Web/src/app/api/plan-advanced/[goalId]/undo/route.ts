import { prisma } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { restoreFromSnapshot, createSnapshot } from '@/lib/plans/snapshot';
import { revisionRequired, WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';

type RouteContext = { params: Promise<{ goalId: string }> };

export async function POST(req: Request, ctx: RouteContext) {
    try {
        const user = await getAuthenticatedUser(req);
        if (!user) {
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
            where: { id: goalId, userId: user.id, deletedAt: null },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        let snapshotId: string | undefined;
        const rawBody = await req.text();
        if (rawBody.trim()) {
            try {
                const value: unknown = JSON.parse(rawBody)?.snapshotId;
                if (value != null && typeof value !== 'string') {
                    return NextResponse.json({ error: 'Invalid snapshotId' }, { status: 400 });
                }
                snapshotId = typeof value === 'string' && value.length > 0 ? value : undefined;
            } catch {
                return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
            }
        }

        const snapshot = await restoreFromSnapshot(goalId, user.id, snapshotId);
        if (!snapshot) {
            return NextResponse.json({ error: 'Corrupt snapshot' }, { status: 400 });
        }

        await createSnapshot(goalId, `Undo to snapshot ${snapshot.id}`, 'undo');

        const restoredWorkouts = await prisma.workout.findMany({
            where: { goalId },
            orderBy: { scheduledDate: 'asc' },
        });

        return NextResponse.json({ success: true, restoredFrom: snapshot.id, workoutCount: restoredWorkouts.length });
    } catch (error) {
        if (error instanceof WorkoutRevisionRequiredError) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }
        console.error('Undo error:', error);
        const message = error instanceof Error ? error.message : 'Internal server error';
        if (message === 'No snapshot found') {
            return NextResponse.json({ error: message }, { status: 404 });
        }
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
