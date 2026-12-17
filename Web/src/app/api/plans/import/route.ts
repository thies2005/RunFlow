import { invalidateUserDashboardCache } from '@/lib/redis';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses, handleApiError } from '@/lib/api/apiResponse';
import { createSnapshot } from '@/lib/plans/snapshot';
import { WorkoutType, PlanPhase } from '@/generated/prisma/client';
import type { Prisma } from '@/generated/prisma/client';
import { z } from 'zod';
import { createHash, randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { ImportPlanSchema, ImportWorkoutSchema } from '@/lib/plans/import-schema';

const IMPORT_WORKOUT_BATCH_SIZE = 500;

export const dynamic = 'force-dynamic';

// ─── POST /api/plans/import ───
//
// Creates a plan from an EXPLICIT workout list — no generation, no VDOT
// resolution, no phase math. This is the server side of the mobile app's
// offline-plan upload: the device generates a plan with the ported web
// engine and pushes it verbatim (raw web enum values included) so
// "local == server" holds in both directions.

const replayGoalSelect = {
    id: true, importIdMap: true, userId: true, deletedAt: true,
    // Older versions could bind distinct payloads to one goal. Any disagreement
    // makes the original import ambiguous, even for an already-bound key.
    importRequests: { select: { payloadHash: true }, distinct: 'payloadHash', take: 2 },
} as const;

function matchesImportFields(row: Record<string, unknown>, data: Record<string, unknown>) {
    return Object.entries(data).every(([key, value]) => isDeepStrictEqual(row[key], value ?? null));
}

// Bound recursion and sorting work even for unknown fields discarded by Zod.
function withinImportLimits(root: unknown): boolean {
    let remaining = 1_000_000;
    function visit(value: unknown, depth: number): boolean {
        if (depth > 32 || --remaining < 0) return false;
        if (Array.isArray(value)) return value.length <= remaining && value.every(child => visit(child, depth + 1));
        if (value && typeof value === 'object') {
            for (const key in value) {
                if (!visit((value as Record<string, unknown>)[key], depth + 1)) return false;
            }
        }
        return true;
    }
    return visit(root, 0);
}

function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(',')}]`;
    }
    if (value !== null && typeof value === 'object') {
        return `{${Object.entries(value)
            .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
            .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

export async function POST(request: NextRequest) {
    try {
        // Dual auth: NextAuth session (web) or mobile JWT Bearer (app).
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return errorResponses.unauthorized();
        }

        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(rateLimitResult.retryAfter);
        }

        const requestKey = request.headers.get('Idempotency-Key');
        if (requestKey !== null && !/^[a-zA-Z0-9._:-]{1,128}$/.test(requestKey)) {
            return errorResponses.badRequest('Invalid Idempotency-Key');
        }
        const raw = await readBodyWithLimit(request, 16 * 1024 * 1024);
        if (raw === null) return NextResponse.json({ error: 'Import exceeds 16 MiB' }, { status: 413 });
        let body: unknown;
        try {
            body = JSON.parse(raw);
        } catch {
            return errorResponses.badRequest('Invalid JSON');
        }
        if (!withinImportLimits(body)) return errorResponses.badRequest('Import too complex');
        const payloadHash = createHash('sha256').update(canonicalJson(body)).digest('hex');
        const binding = requestKey === null ? null : {
            userId: user.id,
            key: requestKey,
            payloadHash,
        };
        const headers = rateLimitHeaders(rateLimitResult);
        function importConflict() {
            return NextResponse.json({
                error: 'These workout IDs were already imported with different plan data',
                code: 'PLAN_IMPORT_CONFLICT',
            }, { status: 409, headers });
        }
        function replay(goal: Prisma.GoalGetPayload<{ select: typeof replayGoalSelect }>) {
            if (goal.deletedAt) {
                return errorResponses.conflict('Imported plan has been deleted');
            }
            if (goal.importRequests.some(request => request.payloadHash !== payloadHash)) {
                return importConflict();
            }
            if (!goal.importIdMap) {
                throw new Error(`Imported plan ${goal.id} is missing its id map`);
            }
            return NextResponse.json({ goalId: goal.id, idMap: goal.importIdMap, replayed: true }, { headers });
        }

        const importPlan = async (tx: Prisma.TransactionClient) => {
            if (binding) {
                const bound = await tx.planImportRequest.findUnique({
                    where: { userId_key: { userId: binding.userId, key: binding.key } },
                    select: { payloadHash: true, goal: { select: replayGoalSelect } },
                });
                if (bound) {
                    if (bound.goal.userId !== user.id) {
                        return errorResponses.notFound('Plan');
                    }
                    if (bound.payloadHash !== binding.payloadHash) {
                        return NextResponse.json({
                            error: 'Idempotency-Key was already used with a different payload',
                            code: 'IDEMPOTENCY_KEY_REUSED',
                        }, { status: 422, headers });
                    }
                    return replay(bound.goal);
                }
            }

            const parsed = ImportPlanSchema.safeParse(body);
            if (!parsed.success) {
                return errorResponses.validation('Validation failed', parsed.error.flatten());
            }

            const input = parsed.data;

            // The idMap contract needs distinct keys; a duplicate localId would
            // silently overwrite an entry and orphan the device-side remap.
            const localIds = new Set<string>();
            for (const w of input.workouts) {
                if (localIds.has(w.localId)) {
                    return errorResponses.badRequest(`Duplicate localId: ${w.localId}`);
                }
                localIds.add(w.localId);
            }

            // Unit guard, same as PlanCreateInputSchema: weeklyMileageGoal is
            // stored in meters; values below 200 were almost certainly sent in km.
            let weeklyMileageGoal = input.weeklyMileageGoal && input.weeklyMileageGoal > 0
                ? input.weeklyMileageGoal
                : null;
            if (weeklyMileageGoal !== null && weeklyMileageGoal > 0 && weeklyMileageGoal < 200) {
                weeklyMileageGoal = weeklyMileageGoal * 1000;
            }

            // Idempotency: the import must be replayable. If the response is lost
            // after the server committed (flaky mobile network), the app retries
            // with the SAME client-minted workout localIds — so a key derived
            // from them identifies the plan without any extra client contract.
            // Keep the legacy digest so existing imports remain replayable.
            const importKey = createHash('sha256')
                .update(user.id + '\0' + [...localIds].sort().join('\n'))
                .digest('hex');

            const goalData = {
                userId: user.id,
                name: input.name.trim(),
                sport: input.sport ?? 'RUN',
                raceType: input.raceType ?? null,
                customDistanceM: input.customDistanceM ?? null,
                raceDate: input.raceDate ? new Date(input.raceDate) : null,
                planStartDate: input.planStartDate ? new Date(input.planStartDate) : null,
                targetTime: input.targetTime ?? null,
                currentVdot: input.currentVdot ?? null,
                weeklyMileageGoal,
                planWeeks: input.planWeeks ?? 12,
                taperWeeks: input.taperWeeks ?? 2,
                peakWeeks: input.peakWeeks ?? 4,
                buildWeeks: input.buildWeeks ?? 4,
                runsPerWeek: input.runsPerWeek ?? 4,
                ridesPerWeek: input.ridesPerWeek ?? 0,
                swimsPerWeek: input.swimsPerWeek ?? 0,
                strengthPerWeek: input.strengthPerWeek ?? 0,
                longRunDay: input.longRunDay ?? 0,
                workoutDay: input.workoutDay ?? 3,
                restDays: input.restDays ?? [1, 5],
                creationMode: input.creationMode,
                planSource: 'mobile-import',
                importKey,
            };
            const workoutData = (w: z.infer<typeof ImportWorkoutSchema>, index: number) => ({
                scheduledDate: new Date(w.scheduledDate),
                workoutType: w.workoutType as WorkoutType,
                description: w.description ?? w.customName ?? w.workoutType,
                phase: w.phase as PlanPhase,
                order: w.order ?? index,
                displayDesc: w.displayDesc ?? null,
                intensityZone: w.intensityZone ?? null,
                sport: w.sport ?? 'RUN',
                customName: w.customName ?? null,
                targetDistance: w.targetDistance ?? null,
                targetDuration: w.targetDuration ?? null,
                targetPace: w.targetPace ?? null,
                targetHrZone: w.targetHrZone ?? null,
                targetHrMinBpm: w.targetHrMinBpm ?? null,
                targetHrMaxBpm: w.targetHrMaxBpm ?? null,
                targetPaceMinSecondsPerKm: w.targetPaceMinSecondsPerKm ?? null,
                targetPaceMaxSecondsPerKm: w.targetPaceMaxSecondsPerKm ?? null,
                targetPowerWatts: w.targetPowerWatts ?? null,
                targetPowerMinWatts: w.targetPowerMinWatts ?? null,
                targetPowerMaxWatts: w.targetPowerMaxWatts ?? null,
                targetPowerZone: w.targetPowerZone ?? null,
                targetFtpPercent: w.targetFtpPercent ?? null,
                targetCadenceRpm: w.targetCadenceRpm ?? null,
                targetRpe: w.targetRpe ?? null,
                plannedTss: w.plannedTss ?? null,
                structuredSteps: (w.structuredSteps ?? undefined) as Prisma.InputJsonValue | undefined,
            });

            // Store a hash for keyless imports too. "/" cannot occur in a client key.
            const sourceBinding = binding ?? { userId: user.id, key: `source/${importKey}`, payloadHash };
            const existing = await tx.goal.findFirst({
                where: { importKey, userId: user.id },
                select: replayGoalSelect,
            });
            if (existing) {
                const response = replay(existing);
                if (!response.ok) return response;

                // Pre-binding imports have no original body hash. Only replay if
                // every field we would write still matches the mapped rows.
                if (existing.importRequests.length === 0) {
                    const stored = await tx.goal.findUnique({
                        where: { id: existing.id, userId: user.id },
                        include: { workouts: { take: input.workouts.length + 1 } },
                    });
                    if (!stored || !matchesImportFields(stored, goalData) || stored.workouts.length !== input.workouts.length) {
                        return importConflict();
                    }
                    const rows = new Map(stored.workouts.map(w => [w.id, w]));
                    const ids = existing.importIdMap as Record<string, string>;
                    for (const [index, w] of input.workouts.entries()) {
                        const row = rows.get(ids[w.localId]);
                        if (!row || !matchesImportFields(row, workoutData(w, index))) return importConflict();
                    }
                }
                if (binding || existing.importRequests.length === 0) {
                    await tx.planImportRequest.create({ data: { ...sourceBinding, goalId: existing.id } });
                }
                return response;
            }

            const goal = await tx.goal.create({ data: goalData });
            await tx.planImportRequest.create({ data: { ...sourceBinding, goalId: goal.id } });

            // Pre-mint server workout IDs and batch createMany inserts so large
            // multi-sport offline plans (up to MAX_PERSISTED_WORKOUTS) commit in
            // a handful of SQL statements while returning the exact idMap.
            const idEntries: Array<[string, string]> = [];
            const workoutRows = input.workouts.map((w, index) => {
                const id = randomUUID();
                idEntries.push([w.localId, id]);
                return { id, goalId: goal.id, ...workoutData(w, index) };
            });
            for (let offset = 0; offset < workoutRows.length; offset += IMPORT_WORKOUT_BATCH_SIZE) {
                await tx.workout.createMany({
                    data: workoutRows.slice(offset, offset + IMPORT_WORKOUT_BATCH_SIZE),
                });
            }

            const idMap = Object.fromEntries(idEntries);
            // Persist the id map so a lost-response retry can be replayed
            // with the original localId -> serverId mapping.
            await tx.goal.update({
                where: { id: goal.id },
                data: { importIdMap: idMap as Prisma.InputJsonValue },
            });

            await createSnapshot(goal.id, 'Initial snapshot of imported plan', 'plan_import', tx);
            return NextResponse.json({ goalId: goal.id, idMap }, { status: 201, headers });
        };

        // A competing import can win either the request-key or source-ID
        // uniqueness race. Re-read both bindings after its transaction commits.
        async function importWithRetry(): Promise<NextResponse> {
            for (let retries = 0; ; retries++) {
                try {
                    return await prisma.$transaction(importPlan, { timeout: 30_000 });
                } catch (error) {
                    if ((error as { code?: string })?.code !== 'P2002' || retries >= 2) throw error;
                }
            }
        }
        const response = await importWithRetry();
        if (response.status === 201) {
            await invalidateUserDashboardCache(user.id);
        }
        return response;
    } catch (error) {
        return handleApiError(error, { path: '/api/plans/import' });
    }
}
