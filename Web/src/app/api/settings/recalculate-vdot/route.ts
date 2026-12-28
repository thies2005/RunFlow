import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { loadTrainingVdot, withVdotWrite } from '@/lib/services/training-vdot';
import { HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { updateFitnessCache } from '@/lib/metrics/fitnessCache';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

/**
 * POST /api/settings/recalculate-vdot
 * Refreshes the DailyFitness cache, recalculates VDOT from the best recent
 * effort (>= 5 km runs, last 90 days, Daniels-Gilbert) and updates the active
 * goal when one exists. Works without an active goal so it can also serve as
 * the analytics "Refresh" action. Rate-limited because a full-history cache
 * rebuild is expensive for long activity histories.
 */
export async function POST(request: NextRequest) {
    const clientId = getClientIdentifier(request);
    const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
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

    // Rebuild the fitness cache from the first activity so the PMC/CTL/ATL
    // series pick up stored trimp/bikeTss/runningTss values.
    const firstActivity = await prisma.activity.findFirst({
        where: { userId },
        orderBy: { startDate: 'asc' },
        select: { startDate: true },
    });
    if (firstActivity) {
        await updateFitnessCache(userId, [{ startDate: firstActivity.startDate }]);
    }

    // Refreshing analytics must not replace the race prediction with training VDOT.
    try {
        const result = await withVdotWrite(userId, async tx => {
            const { goal, training } = await loadTrainingVdot(userId, tx);
            const goalUpdated = !!goal && training.vdotSource !== 'GOAL_FALLBACK';
            if (goal && goalUpdated) {
                await tx.goal.update({
                    where: { id: goal.id, userId, isActive: true, deletedAt: null },
                    data: { currentVdot: training.vdot },
                });
            }
            return { success: true, ...training, goalUpdated };
        });
        await invalidateUserDashboardCache(userId);
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof HealthDataWithdrawnError) return NextResponse.json({ error: error.message }, { status: 403 });
        throw error;
    }
}
