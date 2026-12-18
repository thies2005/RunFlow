import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { IntervalsScheduleConflict, pushUpcomingWorkoutsToIntervals, pushWorkoutToIntervals } from '@/lib/integrations/intervals';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { handleError } from '@/lib/errors/handler';

export async function POST(request: NextRequest) {
    try {
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
        }

        const record = body as Record<string, unknown>;
        const { expectedPlanRevision, expectedWorkoutRevision, goalId } = record;
        const validRevision = (value: unknown) => value === undefined ||
            (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647);
        const upcoming = record.mode === 'upcoming';
        const mobile = user.authMethod === 'jwt';
        const incompatible = upcoming
            ? record.workoutId !== undefined || expectedWorkoutRevision !== undefined || (mobile && expectedPlanRevision === undefined)
            : record.mode !== undefined || goalId !== undefined || expectedPlanRevision !== undefined ||
                (mobile && expectedWorkoutRevision === undefined);
        if (incompatible || !validRevision(expectedPlanRevision) || !validRevision(expectedWorkoutRevision) ||
            (goalId !== undefined && (typeof goalId !== 'string' || !goalId.trim())) ||
            (expectedPlanRevision !== undefined && !goalId)) {
            return NextResponse.json({ error: 'Invalid plan or workout revision.' }, { status: 400 });
        }
        if (record.mode === 'upcoming') {
            const daysAhead = typeof record.daysAhead === 'number' && Number.isFinite(record.daysAhead)
                ? record.daysAhead
                : 14;
            const result = await pushUpcomingWorkoutsToIntervals(user.id, daysAhead, {
                goalId: typeof goalId === 'string' ? goalId : undefined,
                expectedPlanRevision: typeof expectedPlanRevision === 'number' ? expectedPlanRevision : undefined,
            });
            return NextResponse.json(result);
        }

        const rawWorkoutId = record.workoutId;
        const workoutId = typeof rawWorkoutId === 'string' ? rawWorkoutId.trim() : '';
        if (!workoutId) {
            return NextResponse.json({ error: 'workoutId is required.' }, { status: 400 });
        }

        const result = await pushWorkoutToIntervals(user.id, workoutId,
            typeof expectedWorkoutRevision === 'number' ? expectedWorkoutRevision : undefined);
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof IntervalsScheduleConflict) {
            return NextResponse.json({ error: error.message }, { status: 409 });
        }
        if (error instanceof Error && error.message.includes('Workout not found')) {
            return NextResponse.json({ error: error.message }, { status: 404 });
        }
        if (error instanceof Error && error.message.includes('not configured')) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        if (error instanceof Error && error.message.startsWith('Intervals.icu')) {
            const isAuthErr = error.message.includes('HTTP 401') || error.message.includes('HTTP 403');
            return NextResponse.json({ error: error.message }, { status: isAuthErr ? 400 : 502 });
        }
        return handleError(error);
    }
}
