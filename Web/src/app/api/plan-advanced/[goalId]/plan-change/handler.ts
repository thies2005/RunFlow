import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { invalidateUserDashboardCache } from '@/lib/redis';

type PlanChangeRequest = {
    userId: string;
    goalId: string;
    body: Record<string, unknown>;
    headers: Headers;
};

export function invalidPlanChange() {
    return { status: 422, error: 'INVALID_PLAN_CHANGE' };
}

export function planChangePost(
    run: (input: PlanChangeRequest) => Promise<{ status: number }>,
    invalidateDashboard = false,
) {
    return async (req: Request, ctx: { params: Promise<{ goalId: string }> }) => {
        try {
            const user = await getAuthenticatedUser(req);
            if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

            const rateLimit = await checkRateLimitAsync(getClientIdentifier(req), RATE_LIMITS.general);
            const headers = rateLimitHeaders(rateLimit);
            if (!rateLimit.allowed) {
                return NextResponse.json(
                    { error: 'Too many requests. Please try again later.' },
                    { status: 429, headers },
                );
            }

            const body = await req.json().catch(() => null);
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
                return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers });
            }

            const { goalId } = await ctx.params;
            const result = await run({ userId: user.id, goalId, body, headers: req.headers });
            if (invalidateDashboard && result.status === 200) {
                await invalidateUserDashboardCache(user.id);
            }
            return NextResponse.json(result, { status: result.status, headers });
        } catch (error) {
            console.error('Plan change request failed:', error);
            return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
        }
    };
}
