import { auth } from '@/auth';
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { prisma } from '@/lib/db';
import { RaceType, PlanSport } from '@/generated/prisma/browser';
import {
    resolvePhaseBudget,
    getPhase,
    getDefaultRunTaperWeeks,
    ULTRA_RACE_TYPES,
    TRIATHLON_RACE_TYPES,
    type PlanConfig,
} from '@/lib/plans';
import { regenerateGoalPlan } from '@/lib/services/plan-creation';
import { createSnapshot } from '@/lib/plans/snapshot';
import { replacementStart } from '@/lib/plans/replacement-scope';
import { lockGoalForWorkoutWrite, revisionRequired, WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';

type RouteContext = { params: Promise<{ goalId: string }> };
const MAX_REGENERATE_WEEKS = 104;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function weekNumberFromDate(date: Date, startDate: Date): number {
    return Math.max(1, Math.ceil((date.getTime() - startDate.getTime()) / WEEK_MS));
}

/**
 * Builds the per-week phase map using the canonical resolvers
 * ({@link resolvePhaseBudget} + {@link getPhase}) so the regenerated phases
 * match the plan generator exactly. Previously this route re-implemented phase
 * computation inline, which diverged from the generator (e.g. it invented a
 * `RECOVERY` phase the generator does not tag for standard plans, contained a
 * dead `cyclePos === cycleLength ? 'BASE' : 'BASE'` branch, and used different
 * phase fractions).
 *
 * The phase set here is the generator's: BASE / BUILD / PEAK / TAPER /
 * RACE_WEEK (plus MAINTAIN for no-race plans). Sub-goal focus overrides below
 * still re-tag weeks to TUNE_UP / RECOVERY to preserve the existing
 * multi-goal behavior.
 */
function buildPhaseMap(goal: {
    raceType: RaceType | null;
    raceDate: Date | null;
    planStartDate: Date | null;
    planWeeks: number | null;
    taperWeeks: number | null;
    peakWeeks: number | null;
    buildWeeks: number | null;
    customDistanceM?: number | null;
    sport?: string | null;
}): Record<number, string> {
    const phaseMap: Record<number, string> = {};
    const { raceType, raceDate } = goal;

    const startDate = goal.planStartDate || new Date();

    if (!raceType || !raceDate) {
        // No-race plan: the generator (generateNoRacePlan) ramps then builds
        // then maintains. Reproduce that BASE/BUILD/MAINTAIN split here so
        // regenerated phases align with what the generator originally tagged.
        const totalWeeks = goal.planWeeks || 12;
        const rampWeeks = Math.max(4, Math.ceil(totalWeeks * 0.4));
        const buildWeeks = Math.max(2, Math.ceil(totalWeeks * 0.3));

        for (let weekNum = 1; weekNum <= totalWeeks; weekNum++) {
            const weekIndex = weekNum - 1;
            if (weekIndex < rampWeeks) phaseMap[weekNum] = 'BASE';
            else if (weekIndex < rampWeeks + buildWeeks) phaseMap[weekNum] = 'BUILD';
            else phaseMap[weekNum] = 'MAINTAIN';
        }
        return phaseMap;
    }

    const raceMs = new Date(raceDate).getTime();
    const startMs = new Date(startDate).getTime();
    const totalWeeks = Math.max(1, Math.ceil((raceMs - startMs) / WEEK_MS));

    const isTriathlon = goal.sport === 'TRIATHLON' || (raceType ? TRIATHLON_RACE_TYPES.includes(raceType) : false);
    const isUltra = raceType ? ULTRA_RACE_TYPES.includes(raceType) : false;

    // resolvePhaseBudget only reads taperWeeks/peakWeeks/buildWeeks, so a
    // minimal config is enough. customDistanceM feeds the default-taper
    // selection below (via getDefaultRunTaperWeeks) but not resolvePhaseBudget.
    const config: Pick<PlanConfig, 'taperWeeks' | 'peakWeeks' | 'buildWeeks'> = {
        taperWeeks: goal.taperWeeks ?? undefined,
        peakWeeks: goal.peakWeeks ?? undefined,
        buildWeeks: goal.buildWeeks ?? undefined,
    };

    const defaultTaper = getDefaultRunTaperWeeks(raceType, goal.customDistanceM ?? null);
    const budget = resolvePhaseBudget(totalWeeks, config, { isTriathlon, isUltra, defaultTaper });

    for (let weekNum = 1; weekNum <= totalWeeks; weekNum++) {
        const weeksUntilRace = totalWeeks - weekNum + 1;
        phaseMap[weekNum] = getPhase(weeksUntilRace, {
            taperWeeks: budget.taperWeeks,
            peakWeeks: budget.peakWeeks,
            buildWeeks: budget.buildWeeks,
        });
    }

    return phaseMap;
}

export async function POST(req: Request, ctx: RouteContext) {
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
            where: { id: goalId, userId: session.user.id },
            include: {
                subGoals: {
                    where: { deletedAt: null },
                    orderBy: { raceDate: 'asc' },
                },
            },
        });

        if (!goal) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        let body: Record<string, unknown> = {};
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            body = {};
        }

        const hasEngineParams =
            typeof body.sport === 'string' ||
            typeof body.raceType === 'string' ||
            typeof body.runsPerWeek === 'number' ||
            typeof body.ridesPerWeek === 'number' ||
            typeof body.swimsPerWeek === 'number';

        if (hasEngineParams) {
            const isCycling = body.sport === 'CYCLING';
            const nextRaceType = isCycling
                ? null
                : ((typeof body.raceType === 'string' ? body.raceType : goal.raceType) as RaceType | null);
            const isTri =
                !isCycling &&
                (body.sport === 'TRIATHLON' ||
                    (nextRaceType != null && TRIATHLON_RACE_TYPES.includes(nextRaceType)));
            const nextSport: PlanSport = isCycling || isTri ? 'TRIATHLON' : 'RUN';
            const nextRaceDate =
                typeof body.raceDate === 'string' && body.raceDate
                    ? new Date(body.raceDate)
                    : goal.raceDate || new Date(Date.now() + 12 * WEEK_MS);
            const startDate = goal.planStartDate || new Date();
            if (isNaN(nextRaceDate.getTime())) {
                return NextResponse.json({ error: 'Invalid raceDate' }, { status: 400 });
            }
            const totalWeeks = Math.min(
                MAX_REGENERATE_WEEKS,
                Math.max(4, Math.ceil((nextRaceDate.getTime() - startDate.getTime()) / WEEK_MS)),
            );

            const nextVdot = typeof body.currentVdot === 'number' && body.currentVdot > 0 ? body.currentVdot : (goal.currentVdot || 45);
            const nextFtp = typeof body.ftpWatts === 'number' && body.ftpWatts > 0 ? body.ftpWatts : (goal.ftpAtCreation || 220);
            const nextCss = typeof body.swimCssSecPer100m === 'number' && body.swimCssSecPer100m > 0 ? body.swimCssSecPer100m : (goal.swimCssAtCreation || 115);
            const nextRuns = isCycling ? 0 : (typeof body.runsPerWeek === 'number' ? body.runsPerWeek : goal.runsPerWeek);
            const nextRides = isCycling
                ? Math.max(1, typeof body.ridesPerWeek === 'number' ? body.ridesPerWeek : (goal.ridesPerWeek || 4))
                : (typeof body.ridesPerWeek === 'number' ? body.ridesPerWeek : (isTri ? Math.max(2, goal.ridesPerWeek) : goal.ridesPerWeek));
            const nextSwims = isCycling ? 0 : (typeof body.swimsPerWeek === 'number' ? body.swimsPerWeek : (isTri ? Math.max(2, goal.swimsPerWeek) : goal.swimsPerWeek));
            const nextStrength = typeof body.strengthPerWeek === 'number' ? body.strengthPerWeek : goal.strengthPerWeek;
            const rawMileage = typeof body.weeklyMileageGoal === 'number' ? body.weeklyMileageGoal : (goal.weeklyMileageGoal || 40000);
            const nextMileageMeters = rawMileage < 500 ? rawMileage * 1000 : rawMileage;
            const nextBuild = typeof body.buildWeeks === 'number' ? body.buildWeeks : (goal.buildWeeks ?? 4);
            const nextPeak = typeof body.peakWeeks === 'number' ? body.peakWeeks : (goal.peakWeeks ?? 3);
            const nextTaper = typeof body.taperWeeks === 'number' ? body.taperWeeks : (goal.taperWeeks ?? 2);
            const matchToMyWhoosh = typeof body.matchToMyWhoosh === 'boolean' ? body.matchToMyWhoosh : true;
            const mywhooshPlanId = typeof body.mywhooshPlanId === 'string' && body.mywhooshPlanId ? body.mywhooshPlanId : null;

            const planConfig: PlanConfig = {
                vdot: nextVdot,
                raceType: nextRaceType,
                raceDate: nextRaceDate,
                startDate,
                sport: nextSport,
                runsPerWeek: nextRuns,
                ridesPerWeek: nextRides,
                swimsPerWeek: nextSwims,
                strengthPerWeek: nextStrength,
                weeklyMileageGoal: nextMileageMeters,
                buildWeeks: nextBuild,
                peakWeeks: nextPeak,
                taperWeeks: nextTaper,
                weeksTotal: totalWeeks,
                ftpWatts: nextFtp,
                swimCssSecPer100m: nextCss,
                matchToMyWhoosh,
                mywhooshPlanId,
                longRunDay: goal.longRunDay,
                workoutDay: goal.workoutDay,
                swimDay: goal.swimDay ?? undefined,
                restDays: Array.isArray(goal.restDays) ? (goal.restDays as number[]) : undefined,
            };

            // Calendar schedules are stored as UTC dates. Keep past and linked history.
            const cutoff = replacementStart();

            // Enrolled plans only accept the revisioned editing contract. The
            // snapshot shares the replacement's transaction, so a refusal
            // (also the one under the Goal lock) leaves neither behind.
            if (goal.requireWorkoutRevisions) {
                return NextResponse.json(revisionRequired, { status: 428 });
            }

            let insertedCount: number;
            try {
                insertedCount = (await prisma.$transaction(async (tx) => {
                    await createSnapshot(goalId, 'Before plan regeneration', 'engine_regenerate', tx);

                    return regenerateGoalPlan({
                        goalId,
                        planConfig,
                        preserveAfterCutoff: cutoff,
                        db: tx,
                    });
                }, { timeout: 30_000 })).insertedCount;
            } catch (error) {
                if (error instanceof WorkoutRevisionRequiredError) {
                    return NextResponse.json(revisionRequired, { status: 428 });
                }
                throw error;
            }

            return NextResponse.json({
                success: true,
                regeneratedWorkouts: insertedCount,
                sport: nextSport,
                raceType: nextRaceType,
                totalWeeks,
            });
        }

        const startDate = goal.planStartDate || new Date();
        const raceDate = goal.raceDate;
        const raceType = goal.raceType;
        const totalWeeks = goal.planWeeks || 12;

        const phaseMap = buildPhaseMap({
            raceType,
            raceDate,
            planStartDate: goal.planStartDate,
            planWeeks: goal.planWeeks,
            taperWeeks: goal.taperWeeks,
            peakWeeks: goal.peakWeeks,
            buildWeeks: goal.buildWeeks,
            customDistanceM: goal.customDistanceM,
            sport: goal.sport,
        });

        const subGoalsWithPhases = goal.subGoals.map((sg) => {
            if (!sg.raceDate || !raceDate) return { subGoalId: sg.id, affectedWeeks: [] };
            const sgRaceMs = new Date(sg.raceDate).getTime();
            const sgWeek = Math.ceil((sgRaceMs - new Date(startDate).getTime()) / WEEK_MS);
            const priority = sg.priority as string;
            const focusWeeks = priority === 'SECONDARY' ? 3 : priority === 'TUNE_UP' ? 1 : 0;
            const affectedWeeks: number[] = [];
            for (let w = Math.max(1, sgWeek - Math.floor(focusWeeks / 2)); w <= Math.min(totalWeeks, sgWeek + Math.ceil(focusWeeks / 2)); w++) {
                affectedWeeks.push(w);
                if (priority === 'SECONDARY' || priority === 'TUNE_UP') {
                    if (w === sgWeek) phaseMap[w] = 'TUNE_UP';
                    else if (w > sgWeek && priority === 'SECONDARY') phaseMap[w] = 'RECOVERY';
                }
            }
            return { subGoalId: sg.id, affectedWeeks };
        });

        const phaseStatus = await prisma.$transaction(async (tx) => {
            const locked = await lockGoalForWorkoutWrite(tx, goalId, { userId: session.user.id });
            if (!locked) return 404 as const;
            if (locked.requireWorkoutRevisions) return 428 as const;

            await tx.workout.updateMany({
                where: { goalId, scheduledDate: { gte: startDate } },
                data: { phase: 'BASE' as never },
            });

            const workouts = await tx.workout.findMany({
                where: { goalId, scheduledDate: { gte: startDate } },
                orderBy: { scheduledDate: 'asc' },
            });

            for (const workout of workouts) {
                const d = new Date(workout.scheduledDate);
                const weekNum = weekNumberFromDate(d, startDate);
                const phase = phaseMap[weekNum] || 'BASE';
                await tx.workout.update({
                    where: { id: workout.id },
                    data: { phase: phase as never },
                });
            }
            return 200 as const;
        });

        if (phaseStatus === 404) {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }
        if (phaseStatus === 428) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }

        return NextResponse.json({
            success: true,
            phases: phaseMap,
            subGoals: subGoalsWithPhases,
            totalWeeks,
        });
    } catch (error) {
        console.error('Regenerate error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
