import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export async function GET() {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        
        const userId = session.user.id;

        // Fetch targets to get goal hours
        const target = await prisma.userNutritionTarget.findUnique({
            where: { userId }
        });

        // Fetch the most recent active session (endTime is null)
        const currentSession = await prisma.fastingSession.findFirst({
            where: { userId, endTime: null },
            orderBy: { startTime: 'desc' }
        });

        // Fetch recent completed history (last 10)
        const history = await prisma.fastingSession.findMany({
            where: { userId, endTime: { not: null } },
            orderBy: { endTime: 'desc' },
            take: 10
        });

        return NextResponse.json({ 
            currentSession, 
            history,
            goalHours: target?.fastingGoalHours || 16,
            enabled: target?.fastingEnabled || false
        });

    } catch {
        return NextResponse.json({ error: 'Failed to fetch fasting data' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        
        const userId = session.user.id;

        // Re-ingestion gate for withdrawn HEALTH_DATA consent (p3:
        // HEALTH_DATA_WITHDRAWN_INCOMPLETE_CASCADE): withdrawal deletes the
        // user's health rows, so silently creating new ones must be refused.
        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 400 });
        }

        const body = await request.json();
        const { action } = body; // 'start', 'end', or 'cancel'

        if (!['start', 'end', 'cancel'].includes(action)) {
            return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
        }

        const txResult = await prisma.$transaction(async (tx) => {
            if (typeof tx.$executeRaw === 'function') {
                await lockHealthDataUser(tx, userId);
            }
            if (await healthDataConsentWithdrawn(userId, tx)) {
                return { status: 400 as const, payload: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
            }

            // Check for an existing active session
            const activeSession = await tx.fastingSession.findFirst({
                where: { userId, endTime: null }
            });

            if (action === 'start') {
                if (activeSession) {
                    return { status: 400 as const, payload: { error: 'A fasting session is already active.' } };
                }
                
                const newSession = await tx.fastingSession.create({
                    data: {
                        userId,
                        startTime: new Date()
                    }
                });
                return { status: 200 as const, payload: newSession };
            }

            if (action === 'end') {
                if (!activeSession) {
                    return { status: 400 as const, payload: { error: 'No active fasting session found to end.' } };
                }

                const endTime = new Date();

                const updatedSession = await tx.fastingSession.update({
                    where: { id: activeSession.id },
                    data: {
                        endTime
                    }
                });
                return { status: 200 as const, payload: updatedSession };
            }

            // action === 'cancel'
            if (!activeSession) {
                return { status: 400 as const, payload: { error: 'No active fasting session to cancel.' } };
            }

            await tx.fastingSession.delete({
                where: { id: activeSession.id }
            });

            return { status: 200 as const, payload: { success: true, message: 'Session cancelled' } };
        });

        return NextResponse.json(txResult.payload, { status: txResult.status });

    } catch {
        return NextResponse.json({ error: 'Failed to manage fasting session' }, { status: 500 });
    }
}
