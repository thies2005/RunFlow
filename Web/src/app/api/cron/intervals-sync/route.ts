import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret } from '@/lib/cronAuth';
import { runScheduledIntervalsAutoPush } from '@/lib/integrations/intervals';

/**
 * Cron endpoint to automatically push the next 14 days of planned workouts
 * to Intervals.icu for connected users with autoPushWorkouts enabled.
 * Throttled per-connection (default 6h) so frequent cron ticks stay lightweight.
 * Protected by CRON_SECRET via Authorization header.
 */
export async function POST(request: NextRequest) {
    if (!verifyCronSecret(request)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const now = new Date();
        const force = request.nextUrl.searchParams.get('force') === 'true';
        const results = await runScheduledIntervalsAutoPush({ daysAhead: 14, force });

        return NextResponse.json({
            success: true,
            timestamp: now.toISOString(),
            ...results,
        });
    } catch (error) {
        console.error('Cron intervals-sync error:', error);
        return NextResponse.json(
            { error: 'Failed to run scheduled Intervals.icu sync' },
            { status: 500 }
        );
    }
}
