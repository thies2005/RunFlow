import { prisma } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { NextResponse } from 'next/server';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS } from '@/lib/rateLimit';
import { errorResponses } from '@/lib/api/apiResponse';
export const dynamic = 'force-dynamic';

import {
    calculateProjectedFitness,
    estimateProjectionTss,
} from '@/lib/metrics/plannedTss';

import { ATL_TIME_CONSTANT, CTL_TIME_CONSTANT, decayEwma, stepEwma } from '@/lib/metrics/fitness';
import { DAY_MS } from '@/lib/constants';

type RouteContext = { params: Promise<{ goalId: string }> };

/**
 * GET /api/plan-advanced/[goalId]/planned-fitness
 *
 * Returns a Planned-vs-Actual PMC curve (audit item G3): a combined fitness
 * projection where completed days use actual TSS (from DailyFitness) and future
 * days use planned TSS (estimated from workout targets via
 * `calculateWorkoutPlannedTss`).
 */
export async function GET(req: Request, ctx: RouteContext) {
    try {
        const user = await getAuthenticatedUser(req);
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const rateLimit = await checkRateLimitAsync(getClientIdentifier(req), RATE_LIMITS.general);
        if (!rateLimit.allowed) {
            return errorResponses.rateLimited(rateLimit.retryAfter);
        }

        const { goalId } = await ctx.params;

        const goal = await prisma.goal.findFirst({
            where: { id: goalId, userId: user.id, deletedAt: null },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        // All workouts for the goal, ordered chronologically.
        const workouts = await prisma.workout.findMany({
            where: { goalId },
            orderBy: { scheduledDate: 'asc' },
            select: {
                workoutType: true,
                sport: true,
                scheduledDate: true,
                scheduledDateLocal: true,
                linkedActivityId: true,
                targetPowerWatts: true,
                targetFtpPercent: true,
                targetDistance: true,
                targetDuration: true,
                targetPace: true,
                targetPaceMinSecondsPerKm: true,
                targetPaceMaxSecondsPerKm: true,
                structuredSteps: true,
                isCompleted: true,
                plannedTss: true,
            },
        });

        const raceDate = goal.raceDateLocal ?? goal.raceDate;
        const keyOf = (date: Date) => date.toISOString().slice(0, 10);
        const todayKey = keyOf(new Date());
        const schedule = workouts.map(w => ({ ...w, day: keyOf(w.scheduledDateLocal ?? w.scheduledDate) }));
        const dayKeys = new Set(schedule.map(w => w.day));
        if (raceDate && dayKeys.size) dayKeys.add(keyOf(raceDate));
        const sortedKeys = [...dayKeys].sort();
        if (!sortedKeys.length) {
            return NextResponse.json({
                curve: [],
                summary: { peakPlannedCtl: null, raceWeekPlannedTsb: null, plannedDays: 0, actualDays: 0 },
            });
        }

        // DailyFitness is an end-of-day combined balance. Never replay the first
        // projected load on its own closing state or borrow a later measurement.
        const firstDay = new Date(sortedKeys[0]);
        const lastDay = new Date(sortedKeys[sortedKeys.length - 1]);
        const [baseline, dailyFitnessRecords, athlete] = await Promise.all([
            prisma.dailyFitness.findFirst({
                where: { userId: user.id, date: { lt: firstDay } },
                orderBy: { date: 'desc' },
                select: { date: true, ctl: true, atl: true },
            }),
            prisma.dailyFitness.findMany({
                where: { userId: user.id, date: { gte: firstDay, lte: lastDay } },
                orderBy: { date: 'asc' },
                select: { date: true, atl: true },
            }),
            prisma.user.findUnique({ where: { id: user.id }, select: { ftpWatts: true } }),
        ]);
        const gap = baseline ? (firstDay.getTime() - baseline.date.getTime()) / DAY_MS - 1 : 0;
        const seed = {
            date: sortedKeys[0],
            initialCtl: decayEwma(baseline?.ctl ?? 0, gap, CTL_TIME_CONSTANT),
            initialAtl: decayEwma(baseline?.atl ?? 0, gap, ATL_TIME_CONSTANT),
            sourceDate: baseline ? keyOf(baseline.date) : null,
        };

        const actualByDay = new Map<string, number>();
        // Invert the cache's unrounded ATL step. This recovers the combined load
        // including swims and strength, which have no dedicated daily TSS column.
        let previous: { date: Date; atl: number } | null = baseline;
        const loadWeight = stepEwma(0, 1, ATL_TIME_CONSTANT);
        for (const row of dailyFitnessRecords) {
            const key = keyOf(row.date);
            if (key > todayKey) continue;
            const days = previous ? (row.date.getTime() - previous.date.getTime()) / DAY_MS : 1;
            const carried = decayEwma(previous?.atl ?? 0, days, ATL_TIME_CONSTANT);
            const load = Math.max(0, (row.atl - carried) / loadWeight);
            actualByDay.set(key, Math.round(load * 10) / 10);
            previous = row;
            dayKeys.add(key);
        }
        const plannedByDay = new Map<string, number>();
        for (const w of schedule) {
            // The linked activity already contributes on its recorded date.
            if (w.isCompleted && (w.linkedActivityId || w.day > todayKey)) continue;
            const byDay = w.isCompleted ? actualByDay : plannedByDay;
            byDay.set(w.day, (byDay.get(w.day) ?? 0) + estimateProjectionTss({ ...w, ftpWatts: athlete?.ftpWatts }));
        }
        const loads = [...dayKeys].map(key => ({
            date: new Date(key),
            plannedTss: plannedByDay.get(key) ?? 0,
            openDay: key === todayKey,
            // A missed prescription is not evidence of past training.
            actualTss: actualByDay.get(key) ?? (key < todayKey ? 0 : null),
        }));
        const curve = calculateProjectedFitness(loads, seed);

        // Summary metrics: peak planned CTL across the projection, and the
        // planned TSB on race day (or the final
        // projected point when no race date is set).
        let peakPlannedCtl = 0;
        for (const p of curve) {
            if (p.plannedCtl > peakPlannedCtl) peakPlannedCtl = p.plannedCtl;
        }

        let raceWeekPlannedTsb: number | null = null;
        if (raceDate) {
            const raceKey = keyOf(raceDate);
            const racePoint = curve.find(
                p => p.date.toISOString().split('T')[0] === raceKey
            );
            if (racePoint) raceWeekPlannedTsb = racePoint.plannedTsb;
        }
        if (raceWeekPlannedTsb === null && curve.length > 0) {
            raceWeekPlannedTsb = curve[curve.length - 1].plannedTsb;
        }

        const actualDays = loads.filter(l => (l.actualTss ?? 0) > 0).length;
        const plannedDays = loads.filter(l => l.plannedTss > 0).length;

        return NextResponse.json({
            seed,
            todayKey,
            ftpWatts: athlete?.ftpWatts,
            curve: curve.map(p => ({
                date: p.date.toISOString().split('T')[0],
                plannedCtl: p.plannedCtl,
                plannedAtl: p.plannedAtl,
                plannedTsb: p.plannedTsb,
                actualTss: p.actualTss,
                hasActual: actualByDay.has(keyOf(p.date)),
                plannedTss: p.plannedTss,
            })),
            summary: {
                peakPlannedCtl: Math.round(peakPlannedCtl * 10) / 10,
                raceWeekPlannedTsb:
                    raceWeekPlannedTsb !== null
                        ? Math.round(raceWeekPlannedTsb * 10) / 10
                        : null,
                plannedDays,
                actualDays,
                raceDate,
            },
        });
    } catch (error) {
        console.error('Planned fitness error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
