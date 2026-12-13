import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { generateMealSuggestion, mealSuggestErrorResponse } from '@/lib/ai/mealSuggest';
import { checkRateLimitAsync, rateLimitHeaders } from '@/lib/rateLimit';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';

export async function POST(request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        if (await healthDataConsentWithdrawn(session.user.id)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const rateLimitResult = await checkRateLimitAsync(session.user.id, {
            limit: 20,
            windowSeconds: 60,
            prefix: 'nutrition-suggest',
        });
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please wait before requesting another meal suggestion.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const rawBody = await readBodyWithLimit(request);
        if (rawBody === null) {
            return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }

        let body: unknown;
        try {
            body = rawBody ? JSON.parse(rawBody) : null;
        } catch {
            return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
        }

        if (!body || typeof body !== 'object') {
            return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
        }

        const { remainingCalories, remainingProtein, remainingCarbs, remainingFats } = body as {
            remainingCalories?: number;
            remainingProtein?: number;
            remainingCarbs?: number;
            remainingFats?: number;
        };

        if (
            remainingCalories === undefined ||
            remainingCalories === null ||
            !Number.isFinite(Number(remainingCalories))
        ) {
            return NextResponse.json({ error: 'Missing remaining macro data' }, { status: 400 });
        }

        const suggestion = await generateMealSuggestion({
            userId: session.user.id,
            remainingCalories: Number(remainingCalories),
            remainingProtein: Number(remainingProtein ?? 0),
            remainingCarbs: Number(remainingCarbs ?? 0),
            remainingFats: Number(remainingFats ?? 0),
            logPrefix: '[AI Meal Suggester]',
        });

        return NextResponse.json(suggestion);
    } catch (error) {
        return mealSuggestErrorResponse(error, '[AI Meal Suggester]');
    }
}
