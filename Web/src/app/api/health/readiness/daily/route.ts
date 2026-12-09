import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { serializeDailyRecord, parseDateOnly } from '@/lib/readiness/serialization';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { withReadinessWrite, nextReadinessTimestamp, readinessInputObject } from '@/lib/readiness/write';

function clampRating(val: unknown): number | null {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    return Math.min(5, Math.max(1, Math.round(val)));
}

function deriveReadinessState(score: number): 'EXCELLENT' | 'GOOD' | 'MODERATE' | 'REDUCED' | 'REST' {
    if (score >= 85) return 'EXCELLENT';
    if (score >= 70) return 'GOOD';
    if (score >= 55) return 'MODERATE';
    if (score >= 40) return 'REDUCED';
    return 'REST';
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const dateStr = searchParams.get('date');
        if (!dateStr) return NextResponse.json({ error: 'Missing date' }, { status: 400 });

        const date = parseDateOnly(dateStr);

        const record = await prisma.dailyReadinessRecord.findUnique({
            where: { userId_date: { userId: session.user.id, date } },
        });

        if (!record) {
            return NextResponse.json(null);
        }

        return NextResponse.json(serializeDailyRecord(record));
    } catch (error) {
        return handleError(error);
    }
}

export async function POST(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const userId = session.user.id;

        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const body = await request.json();
        const dateStr = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
            ? body.date
            : new Date().toISOString().slice(0, 10);
        const date = parseDateOnly(dateStr);

        const sleepQuality = clampRating(body.sleepQuality);
        const soreness = clampRating(body.soreness);
        const stress = clampRating(body.stress);
        const energy = clampRating(body.energy);
        const mood = clampRating(body.mood);
        const restingHr = typeof body.restingHr === 'number' && Number.isFinite(body.restingHr) && body.restingHr >= 30 && body.restingHr <= 140
            ? Math.round(body.restingHr)
            : null;
        const hrvMs = typeof body.hrvMs === 'number' && Number.isFinite(body.hrvMs) && body.hrvMs >= 5 && body.hrvMs <= 300
            ? Math.round(body.hrvMs * 10) / 10
            : null;
        const sleepHours = typeof body.sleepHours === 'number' && Number.isFinite(body.sleepHours) && body.sleepHours >= 0 && body.sleepHours <= 24
            ? Math.round(body.sleepHours * 10) / 10
            : null;

        const parts: number[] = [];
        if (sleepQuality !== null) parts.push(((sleepQuality - 1) / 4) * 100);
        if (energy !== null) parts.push(((energy - 1) / 4) * 100);
        if (mood !== null) parts.push(((mood - 1) / 4) * 100);
        if (soreness !== null) parts.push(((5 - soreness) / 4) * 100);
        if (stress !== null) parts.push(((5 - stress) / 4) * 100);
        if (sleepHours !== null) {
            parts.push(Math.min(100, Math.max(0, (sleepHours / 8) * 100)));
        }

        if (parts.length === 0 && restingHr === null && hrvMs === null) {
            return NextResponse.json(
                { error: 'Provide at least one check-in metric (sleepQuality, soreness, stress, energy, mood, sleepHours, restingHr, or hrvMs).' },
                { status: 400 }
            );
        }

        const subjectiveScore = parts.length > 0
            ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length)
            : 75;

        const saved = await withReadinessWrite(userId, date, async (tx) => {
            if (await healthDataConsentWithdrawn(userId, tx)) {
                return null;
            }

            const existing = await tx.dailyReadinessRecord.findUnique({
                where: { userId_date: { userId, date } },
            });

            const existingScores = readinessInputObject(existing?.componentScores);
            const mergedComponentScores = {
                ...existingScores,
                ...(sleepQuality !== null ? { sleepQuality: Math.round(((sleepQuality - 1) / 4) * 100) } : {}),
                ...(energy !== null ? { energy: Math.round(((energy - 1) / 4) * 100) } : {}),
                ...(mood !== null ? { mood: Math.round(((mood - 1) / 4) * 100) } : {}),
                ...(soreness !== null ? { soreness: Math.round(((5 - soreness) / 4) * 100) } : {}),
                ...(stress !== null ? { stress: Math.round(((5 - stress) / 4) * 100) } : {}),
                subjective: subjectiveScore,
            };

            const existingSubj = readinessInputObject(existing?.subjectiveJson ?? undefined);
            const mergedSubjective = {
                ...existingSubj,
                sleepQuality,
                soreness,
                stress,
                energy,
                mood,
                recordedAt: new Date().toISOString(),
            };

            const existingSleep = readinessInputObject(existing?.sleepJson ?? undefined);
            const mergedSleep = sleepHours !== null
                ? { ...existingSleep, durationMinutes: Math.round(sleepHours * 60), source: 'WEB_CHECKIN' }
                : existing?.sleepJson ?? undefined;

            const existingHrv = readinessInputObject(existing?.hrvJson ?? undefined);
            const mergedHrv = hrvMs !== null
                ? { ...existingHrv, rmssdMs: hrvMs, source: 'WEB_CHECKIN' }
                : existing?.hrvJson ?? undefined;

            const existingRhr = readinessInputObject(existing?.rhrJson ?? undefined);
            const mergedRhr = restingHr !== null
                ? { ...existingRhr, restingHrBpm: restingHr, source: 'WEB_CHECKIN' }
                : existing?.rhrJson ?? undefined;

            const finalScore = existing && existing.compositeScore > 0
                ? Math.round(existing.compositeScore * 0.6 + subjectiveScore * 0.4)
                : subjectiveScore;
            const state = deriveReadinessState(finalScore);
            const updatedAt = nextReadinessTimestamp(existing);

            return tx.dailyReadinessRecord.upsert({
                where: { userId_date: { userId, date } },
                create: {
                    userId,
                    date,
                    compositeScore: finalScore,
                    state,
                    confidence: 'MEDIUM',
                    componentScores: mergedComponentScores,
                    reasons: [`Morning check-in readiness: ${finalScore}/100 (${state})`],
                    subjectiveJson: mergedSubjective,
                    ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                    ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                    ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                    ...(restingHr !== null ? { restingHr } : {}),
                    computedAt: updatedAt,
                    updatedAt,
                },
                update: {
                    compositeScore: finalScore,
                    state,
                    componentScores: mergedComponentScores,
                    subjectiveJson: mergedSubjective,
                    ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                    ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                    ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                    ...(restingHr !== null ? { restingHr } : {}),
                    computedAt: updatedAt,
                    updatedAt,
                },
            });
        });

        if (!saved) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        return NextResponse.json({
            ...serializeDailyRecord(saved),
            score: saved.compositeScore,
        }, { status: 201 });
    } catch (error) {
        return handleError(error);
    }
}
