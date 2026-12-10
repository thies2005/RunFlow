import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { serializeDailyRecord, parseDateOnly } from '@/lib/readiness/serialization';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { withReadinessWrite, nextReadinessTimestamp, readinessInputObject } from '@/lib/readiness/write';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(val: unknown): val is string {
    if (typeof val !== 'string' || !ISO_DATE_RE.test(val)) return false;
    const dt = new Date(`${val}T00:00:00.000Z`);
    return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === val;
}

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
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const dateStr = searchParams.get('date');
        if (!dateStr) return NextResponse.json({ error: 'Missing date' }, { status: 400 });
        if (!isValidIsoDate(dateStr)) {
            return NextResponse.json({ error: 'Invalid date format (expected YYYY-MM-DD)' }, { status: 400 });
        }

        const date = parseDateOnly(dateStr);

        const record = await prisma.dailyReadinessRecord.findUnique({
            where: { userId_date: { userId: session.user.id, date } },
        });

        if (!record) {
            return NextResponse.json(null);
        }

        const serialized = serializeDailyRecord(record);
        return NextResponse.json(
            { ...serialized, score: record.compositeScore },
            {
                headers: {
                    'Cache-Control': 'private, no-store',
                },
            }
        );
    } catch (error) {
        return handleError(error);
    }
}

export async function POST(request: NextRequest) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const userId = session.user.id;

        if (await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
        }

        if (body.date !== undefined && !isValidIsoDate(body.date)) {
            return NextResponse.json({ error: 'Invalid date format (expected YYYY-MM-DD)' }, { status: 400 });
        }
        const dateStr = isValidIsoDate(body.date) ? body.date : new Date().toISOString().slice(0, 10);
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

        if (
            sleepQuality === null &&
            soreness === null &&
            stress === null &&
            energy === null &&
            mood === null &&
            sleepHours === null &&
            restingHr === null &&
            hrvMs === null
        ) {
            return NextResponse.json(
                { error: 'Provide at least one check-in metric (sleepQuality, soreness, stress, energy, mood, sleepHours, restingHr, or hrvMs).' },
                { status: 400 }
            );
        }

        const saved = await withReadinessWrite(userId, date, async (tx) => {
            if (await healthDataConsentWithdrawn(userId, tx)) {
                return null;
            }

            const existing = await tx.dailyReadinessRecord.findUnique({
                where: { userId_date: { userId, date } },
            });

            const existingSubj = readinessInputObject(existing?.subjectiveJson ?? undefined);
            const mergedSubjective = {
                ...existingSubj,
                ...(sleepQuality !== null ? { sleepQuality } : {}),
                ...(soreness !== null ? { soreness } : {}),
                ...(stress !== null ? { stress } : {}),
                ...(energy !== null ? { energy } : {}),
                ...(mood !== null ? { mood } : {}),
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

            // Compute deterministic subjective score from merged inputs (prevents exponential drift on re-submit)
            const parts: number[] = [];
            const effSleepQ = clampRating(mergedSubjective.sleepQuality);
            const effEnergy = clampRating(mergedSubjective.energy);
            const effMood = clampRating(mergedSubjective.mood);
            const effSoreness = clampRating(mergedSubjective.soreness);
            const effStress = clampRating(mergedSubjective.stress);
            const effSleepMins =
                mergedSleep && typeof (mergedSleep as Record<string, unknown>).durationMinutes === 'number'
                    ? ((mergedSleep as Record<string, unknown>).durationMinutes as number)
                    : null;

            if (effSleepQ !== null) parts.push(((effSleepQ - 1) / 4) * 100);
            if (effEnergy !== null) parts.push(((effEnergy - 1) / 4) * 100);
            if (effMood !== null) parts.push(((effMood - 1) / 4) * 100);
            if (effSoreness !== null) parts.push(((5 - effSoreness) / 4) * 100);
            if (effStress !== null) parts.push(((5 - effStress) / 4) * 100);
            if (effSleepMins !== null && effSleepMins > 0) {
                parts.push(Math.min(100, Math.max(0, (effSleepMins / 480) * 100)));
            }

            const existingScores = readinessInputObject(existing?.componentScores);
            // Preserve non-web wearable base score separately so repeat web check-ins don't drift
            const storedWearableBase = typeof existingScores.wearableBase === 'number'
                ? existingScores.wearableBase
                : (existing && existing.compositeScore > 0 && typeof existingScores.subjective !== 'number'
                    ? existing.compositeScore
                    : null);

            const subjectiveScore = parts.length > 0
                ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length)
                : null;

            const finalScore = subjectiveScore !== null
                ? (storedWearableBase !== null
                    ? Math.round(storedWearableBase * 0.6 + subjectiveScore * 0.4)
                    : subjectiveScore)
                : (existing && existing.compositeScore > 0 ? existing.compositeScore : 0);

            const hasScore = subjectiveScore !== null || storedWearableBase !== null || (existing != null && existing.compositeScore > 0);
            const state = hasScore ? deriveReadinessState(finalScore) : (existing?.state ?? 'unavailable');

            const mergedComponentScores = {
                ...existingScores,
                ...(storedWearableBase !== null ? { wearableBase: storedWearableBase } : {}),
                ...(effSleepQ !== null ? { sleepQuality: Math.round(((effSleepQ - 1) / 4) * 100) } : {}),
                ...(effEnergy !== null ? { energy: Math.round(((effEnergy - 1) / 4) * 100) } : {}),
                ...(effMood !== null ? { mood: Math.round(((effMood - 1) / 4) * 100) } : {}),
                ...(effSoreness !== null ? { soreness: Math.round(((5 - effSoreness) / 4) * 100) } : {}),
                ...(effStress !== null ? { stress: Math.round(((5 - effStress) / 4) * 100) } : {}),
                ...(subjectiveScore !== null ? { subjective: subjectiveScore } : {}),
            };

            const updatedAt = nextReadinessTimestamp(existing);
            const reasons = hasScore
                ? [`Morning check-in readiness: ${finalScore}/100 (${state})`]
                : ['Biometrics logged via morning check-in'];

            return tx.dailyReadinessRecord.upsert({
                where: { userId_date: { userId, date } },
                create: {
                    userId,
                    date,
                    compositeScore: finalScore,
                    state,
                    confidence: subjectiveScore !== null ? 'MEDIUM' : 'LOW',
                    componentScores: mergedComponentScores,
                    reasons,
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
                    reasons,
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
