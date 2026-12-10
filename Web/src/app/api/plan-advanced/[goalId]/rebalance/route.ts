import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { previewPlanChange } from '@/lib/plans/plan-change';
import { buildRebalanceOperations } from '@/lib/plans/rebalance';
import { handleError } from '@/lib/errors/handler';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ goalId: string }> }
) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { goalId } = await params;
        const body = await request.json().catch(() => ({}));
        const rawToday = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).todayIso : undefined;
        const parsedToday = typeof rawToday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawToday)
            ? new Date(`${rawToday}T00:00:00.000Z`)
            : null;
        const todayIso = parsedToday && Number.isFinite(parsedToday.getTime()) && parsedToday.toISOString().slice(0, 10) === rawToday
            ? rawToday
            : new Date().toISOString().slice(0, 10);

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: session.user.id, deletedAt: null },
            select: {
                id: true,
                name: true,
                raceDate: true,
                raceDateLocal: true,
                workouts: {
                    select: {
                        id: true,
                        scheduledDate: true,
                        scheduledDateLocal: true,
                        workoutType: true,
                        sport: true,
                        isCompleted: true,
                        targetDuration: true,
                        structuredSteps: true,
                    },
                    orderBy: { scheduledDate: 'asc' },
                },
            },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Goal not found' }, { status: 404 });
        }

        const tags = await prisma.calendarStatusTag.findMany({
            where: {
                userId: session.user.id,
                endDate: { gte: new Date(`${todayIso}T00:00:00.000Z`) },
            },
            orderBy: { startDate: 'asc' },
        });

        const proposal = buildRebalanceOperations({
            workouts: goal.workouts.map((w) => ({
                id: w.id,
                scheduledDateLocal: w.scheduledDateLocal
                    ? w.scheduledDateLocal.toISOString().slice(0, 10)
                    : w.scheduledDate.toISOString().slice(0, 10),
                workoutType: w.workoutType,
                sport: w.sport,
                isCompleted: w.isCompleted,
                targetDuration: w.targetDuration,
                structuredSteps: w.structuredSteps,
            })),
            tags: tags.map((t) => ({
                type: t.status,
                startDate: t.startDate.toISOString().slice(0, 10),
                endDate: t.endDate.toISOString().slice(0, 10),
                affectedSports: t.affectedSports,
                volumeReductionPct: t.volumeReductionPct,
            })),
            todayIso,
            raceDateIso: (goal.raceDateLocal ?? goal.raceDate) ? (goal.raceDateLocal ?? goal.raceDate)!.toISOString().slice(0, 10) : null,
        });

        if (proposal.operations.length === 0) {
            return NextResponse.json({
                goalId: goal.id,
                operations: [],
                summary: proposal.summary,
                affectedCount: 0,
                preview: null,
            });
        }

        const preview = await previewPlanChange({
            userId: session.user.id,
            goalId: goal.id,
            operations: proposal.operations,
        });

        if ('error' in preview) {
            return NextResponse.json(
                { error: preview.error, summary: proposal.summary, operations: proposal.operations },
                { status: preview.status }
            );
        }

        return NextResponse.json({
            goalId: goal.id,
            operations: proposal.operations,
            summary: proposal.summary,
            affectedCount: proposal.affectedCount,
            skippedUnsupportedReductions: proposal.skippedUnsupportedReductions,
            preview,
        });
    } catch (error) {
        return handleError(error);
    }
}
