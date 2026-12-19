import { prisma } from '@/lib/db';
import { readFormDataWithLimit } from '@/lib/api/bodyLimit';
import { auth } from '@/auth';
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { createSnapshot } from '@/lib/plans/snapshot';
import { lockGoalForWorkoutWrite, revisionRequired, WorkoutRevisionRequiredError } from '@/lib/plans/revisioned-move';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { WorkoutType, PlanPhase } from '@/generated/prisma/client';
import { parseCsv, isAllowedCsvFormat, MAX_CSV_PARSE_ERRORS, type CsvFormat, type ParsedCsvWorkout } from '@/lib/plans/csv-parser';
import { storePreview, consumePreview } from '@/lib/plans/csv-preview-cache';
import { buildStructuredStepsForWorkout } from '@/lib/plans';
import { resolveWorkoutSport } from '@/lib/plans/structured';
import { calculateWorkoutPlannedTss } from '@/lib/metrics/plannedTss';
import { randomUUID } from 'crypto';

type RouteContext = { params: Promise<{ goalId: string }> };

type PreviewData = {
    goalId: string;
    userId: string;
    workouts: ParsedCsvWorkout[];
    errors: Array<{ row: number; message: string }>;
    skipped: number;
    planName?: string;
    createdAt: number;
};

const VALID_WORKOUT_TYPES = new Set(Object.values(WorkoutType));

/**
 * Upload bounds (p3: uncapped-upload-parse-preview-retention). The route
 * previously read the whole file into memory, parsed it with no row cap and
 * retained the full parsed array in a process-global preview cache —
 * unbounded request size, unbounded row count, unbounded retained state.
 * 5MB / 500 workouts matches the sibling import caps (scan-image 10MB,
 * /api/plans/import 500-workout zod cap).
 */
const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_CSV_ROWS = 500;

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

        const goal = goalId === 'new' ? null : await prisma.goal.findFirst({
            where: { id: goalId, userId: session.user.id, deletedAt: null },
        });

        if (!goal && goalId !== 'new') {
            return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
        }

        const contentType = req.headers.get('content-type') || '';

        if (contentType.includes('multipart/form-data')) {
            const formData = await readFormDataWithLimit(req, MAX_CSV_BYTES + 256 * 1024);
            if (!formData) {
                return NextResponse.json({ error: `CSV file exceeds the ${MAX_CSV_BYTES / (1024 * 1024)}MB limit` }, { status: 413 });
            }
            const file = formData.get('file');
            const formatHint = formData.get('formatHint');

            if (formatHint !== null && typeof formatHint !== 'string') {
                return NextResponse.json({ error: 'Invalid formatHint' }, { status: 400 });
            }
            if (!file || typeof file === 'string') {
                return NextResponse.json({ error: 'file is required' }, { status: 400 });
            }

            // Bound the upload before materializing it as a string
            // (file.size is available on the File object before .text()).
            if (file.size > MAX_CSV_BYTES) {
                return NextResponse.json({ error: `CSV file exceeds the ${MAX_CSV_BYTES / (1024 * 1024)}MB limit` }, { status: 413 });
            }

            const csvText = await file.text();

            if (!csvText.trim()) {
                return NextResponse.json({ error: 'CSV file is empty' }, { status: 400 });
            }

            let format: CsvFormat | undefined;
            if (formatHint !== null && formatHint.trim() !== '') {
                const normalizedHint = formatHint.trim().toLowerCase();
                if (!isAllowedCsvFormat(normalizedHint)) {
                    return NextResponse.json(
                        { error: 'Invalid formatHint. Allowed values: trainingpeaks, finalsurge, runflow' },
                        { status: 400 }
                    );
                }
                format = normalizedHint;
            }
            const { workouts, errors, skipped, truncated, planName } = parseCsv(csvText, format, {
                maxRows: MAX_CSV_ROWS,
                maxErrors: MAX_CSV_PARSE_ERRORS,
            });

            if (truncated) {
                return NextResponse.json({ error: `CSV exceeds ${MAX_CSV_ROWS} workouts` }, { status: 413 });
            }

            const validWorkouts = workouts.filter(w =>
                VALID_WORKOUT_TYPES.has(w.workoutType as WorkoutType) && !isNaN(Date.parse(w.date)));
            const invalidRows = skipped + workouts.length - validWorkouts.length;

            const previewId = randomUUID();
            storePreview(previewId, session.user.id, {
                goalId,
                userId: session.user.id,
                workouts: validWorkouts,
                errors,
                skipped: invalidRows,
                planName,
                createdAt: Date.now(),
            } satisfies PreviewData);

            return NextResponse.json({
                previewId,
                totalRows: workouts.length,
                validRows: validWorkouts.length,
                invalidRows,
                errors,
                skipped,
                planName,
                sampleWorkouts: validWorkouts.slice(0, 5),
            });
        }

        const body = await req.json().catch(() => null);
        const { previewId, confirm } = body ?? {};

        if (confirm === true && typeof previewId === 'string' && previewId) {
            const consumed = consumePreview<PreviewData>(
                previewId,
                (data) => data.goalId === goalId && data.userId === session.user.id
            );

            if (consumed.status === 'not_found') {
                return NextResponse.json({ error: 'Preview expired or not found. Please re-upload the CSV.' }, { status: 404 });
            }

            if (consumed.status === 'forbidden') {
                return NextResponse.json({ error: 'Preview does not match this plan' }, { status: 403 });
            }

            const previewData = consumed.data;

            const mode = body.mode ?? 'merge';
            if (!['new', 'merge', 'replace'].includes(mode) || (!goal && mode !== 'new')) {
                return NextResponse.json({ error: 'Invalid CSV import mode' }, { status: 400 });
            }
            if (!previewData.workouts.length || (mode !== 'merge' && (previewData.skipped || previewData.errors.length))) {
                return NextResponse.json({ error: 'Upload a CSV with valid workouts and fix any skipped rows first.' }, { status: 400 });
            }

            const buildRow = (w: ParsedCsvWorkout, goalId: string, vdot: number, ftpWatts: number) => {
                const scheduledDate = new Date(w.date);
                const wt = w.workoutType as WorkoutType;
                const resolvedSport = resolveWorkoutSport(wt);
                const desc = w.description || w.name || wt;
                const finalSteps = w.structuredSteps ?? buildStructuredStepsForWorkout(
                    {
                        type: wt,
                        description: desc,
                        totalDistance: w.distanceM ?? 0,
                        targetDuration: w.durationS ?? (resolvedSport === 'BIKE' ? 3600 : null),
                        targetPace: w.paceSKm ?? null,
                        targetHrZone: w.hrZone ?? null,
                    } as any,
                    { vdot, ftpWatts },
                );
                const plannedTss = calculateWorkoutPlannedTss({
                    workoutType: wt,
                    sport: resolvedSport,
                    targetDistance: w.distanceM || 0,
                    targetDuration: w.durationS || null,
                    targetPace: w.paceSKm || null,
                    structuredSteps: finalSteps,
                    ftpWatts,
                });

                return {
                    goalId,
                    scheduledDate,
                    workoutType: wt,
                    sport: resolvedSport,
                    description: desc,
                    phase: (w.phase as PlanPhase) || PlanPhase.BASE,
                    order: 0,
                    targetDistance: w.distanceM,
                    targetDuration: w.durationS,
                    targetPace: w.paceSKm,
                    targetHrZone: w.hrZone,
                    plannedTss,
                    customName: w.name || null,
                    structuredSteps: (finalSteps as any) ?? undefined,
                };
            };

            if (mode === 'new') {
                const { createPlanWithWorkouts, normalizePlanInput, PlanCreateInputSchema } = await import('@/lib/services/plan-creation');
                const dates = previewData.workouts.map(w => Date.parse(w.date));
                const start = Math.min(...dates);
                const parsed = PlanCreateInputSchema.safeParse({
                    name: body.plan?.name || previewData.planName || 'Imported plan',
                    sport: body.plan?.sport ?? goal?.sport ?? 'RUN',
                    raceType: body.plan?.raceType,
                    raceDate: body.plan?.raceDate,
                    planStartDate: new Date(start).toISOString(),
                    planWeeks: Math.floor((Math.max(...dates) - start) / 604800000) + 1,
                    planSource: 'advanced',
                    creationMode: 'EXPERT_MANUAL',
                });
                if (!parsed.success) {
                    return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
                }
                const { goal: created } = await createPlanWithWorkouts({
                    ...normalizePlanInput(parsed.data, session.user.id),
                    skipGenerator: true,
                    deactivateExisting: true,
                    customWorkoutRows: previewData.workouts.map(w => (id, vdot, ftp) => buildRow(w, id, vdot, ftp)),
                });
                await invalidateUserDashboardCache(session.user.id).catch(() => {});
                return NextResponse.json({ success: true, created: dates.length, goalId: created.id });
            }

            if (!goal) return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
            if (goal.requireWorkoutRevisions) {
                return NextResponse.json(revisionRequired, { status: 428 });
            }

            const userRecord = prisma.user
                ? await prisma.user.findUnique({
                    where: { id: session.user.id },
                    select: { ftpWatts: true },
                })
                : null;
            const ftpWatts = userRecord?.ftpWatts || goal.ftpAtCreation || 200;
            const vdot = goal.currentVdot || 45;

            let createdCount = 0;
            const txOk = await prisma.$transaction(async (tx) => {
                const lockedGoal = await lockGoalForWorkoutWrite(tx, goalId, { userId: session.user.id });
                if (!lockedGoal) return false;
                if (lockedGoal.requireWorkoutRevisions) {
                    throw new WorkoutRevisionRequiredError();
                }
                await createSnapshot(goalId, 'Before CSV import', 'csv_import', tx);
                if (mode === 'replace') {
                    await tx.workout.deleteMany({
                        where: { goalId, isCompleted: false, completedAt: null, linkedActivityId: null },
                    });
                }
                for (const w of previewData.workouts) {
                    await tx.workout.create({ data: buildRow(w, goalId, vdot, ftpWatts) });
                    createdCount++;
                }
                return true;
            });

            if (!txOk) {
                return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
            }

            await invalidateUserDashboardCache(session.user.id).catch(() => {});

            return NextResponse.json({ success: true, created: createdCount });
        }

        return NextResponse.json({ error: 'Expected multipart/form-data with file field, or JSON { previewId, confirm: true }' }, { status: 400 });
    } catch (error) {
        if (error instanceof WorkoutRevisionRequiredError) {
            return NextResponse.json(revisionRequired, { status: 428 });
        }
        console.error('CSV import error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
