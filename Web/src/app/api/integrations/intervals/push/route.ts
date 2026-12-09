import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { pushWorkoutToIntervals } from '@/lib/integrations/intervals';
import { handleError } from '@/lib/errors/handler';

export async function POST(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const workoutId = typeof body.workoutId === 'string' ? body.workoutId.trim() : '';
        if (!workoutId) {
            return NextResponse.json({ error: 'workoutId is required.' }, { status: 400 });
        }

        const result = await pushWorkoutToIntervals(session.user.id, workoutId);
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof Error && (error.message.includes('not configured') || error.message.includes('Workout not found'))) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        return handleError(error);
    }
}
