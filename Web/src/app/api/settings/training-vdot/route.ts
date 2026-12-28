import { ACCOUNT_CHANGED, activityAccountChanged } from '@/lib/activities/account';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/auth';
import { trainingVdotFields, trainingVdotPatch } from '@/lib/metrics/trainingVdot';
import { loadTrainingVdot, withVdotWrite } from '@/lib/services/training-vdot';
import { HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { recalculateWorkoutPaces } from '@/lib/plans/recalculate-paces';
import { revisionRequired, WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { invalidateUserDashboardCache } from '@/lib/redis';

const edit = trainingVdotPatch.extend({ recalculatePaces: z.boolean().default(false) }).strict();

async function handle(request: NextRequest) {
    const rate = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.settings);
    if (!rate.allowed) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rate) });
    }
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    if (activityAccountChanged(request, userId)) {
        return NextResponse.json({ error: ACCOUNT_CHANGED }, { status: 409 });
    }
    if (request.method === 'GET') {
        const { training, goal } = await loadTrainingVdot(userId);
        return NextResponse.json({ ...training, hasActiveGoal: !!goal, currentVdot: goal?.currentVdot ?? null },
            { headers: { 'Cache-Control': 'private, no-store' } });
    }

    const input = edit.safeParse(await request.json().catch(() => null));
    if (!input.success) return NextResponse.json({ error: 'Invalid VDOT settings' }, { status: 400 });
    const { recalculatePaces, ...data } = input.data;
    try {
        const result = await withVdotWrite(userId, async tx => {
            const user = await tx.user.update({ where: { id: userId }, data, select: trainingVdotFields });
            if (!user.autoEstimateVdot && !user.manualVdot) throw new RangeError('Enter a VDOT between 20 and 85');
            const { training, goal } = await loadTrainingVdot(userId, tx, user);
            const recalculated = recalculatePaces && goal
                ? await recalculateWorkoutPaces(goal.id, training.vdot, undefined, tx)
                : null;
            return {
                ...training, hasActiveGoal: !!goal,
                currentVdot: recalculated ? training.vdot : goal?.currentVdot ?? null,
                updatedCount: recalculated?.updatedCount ?? 0,
            };
        });
        await invalidateUserDashboardCache(userId);
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof RangeError) return NextResponse.json({ error: error.message }, { status: 400 });
        if (error instanceof HealthDataWithdrawnError) return NextResponse.json({ error: error.message }, { status: 403 });
        if (error instanceof WorkoutRevisionRequiredError) return NextResponse.json(revisionRequired, { status: 428 });
        throw error;
    }
}

export { handle as GET, handle as POST };
