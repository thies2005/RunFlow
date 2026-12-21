import { activityAccountChanged } from '@/lib/activities/account';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { getCyclingAnalytics } from '@/lib/metrics/cyclingAnalytics';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const userId = (await getAuthenticatedUser(request))?.id;
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (activityAccountChanged(request, userId)) {
            return NextResponse.json({ error: 'Account changed. Reload to continue.' }, { status: 409 });
        }

        const rawRange = request.nextUrl.searchParams.get('range') || '90d';
        const allowedRanges = ['1w', '1m', '3m', '6m', '42d', '90d', '180d', '365d', '1y', 'all'];
        const range = allowedRanges.includes(rawRange.toLowerCase()) ? rawRange.toLowerCase() : '90d';
        const analytics = await getCyclingAnalytics(userId, range);

        return NextResponse.json(analytics);
    } catch (error) {
        console.error('Failed to get cycling analytics:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
