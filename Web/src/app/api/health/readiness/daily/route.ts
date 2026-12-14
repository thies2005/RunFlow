import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { handleError } from '@/lib/errors/handler';
import { serializeDailyRecord, parseDateOnly, isValidIsoDate, deriveReadinessState } from '@/lib/readiness/serialization';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { withReadinessWrite, nextReadinessTimestamp, readinessInputObject, biometricPatch, biometricValue } from '@/lib/readiness/write';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

function clampRating(val: unknown): number | null {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    return Math.min(5, Math.max(1, Math.round(val)));
}

function toCanonicalTenScale(v: number): number {
    return Math.min(10, Math.max(1, Math.round((v - 1) * 2.25 + 1)));
}

function fromTenToFiveScale(val: unknown): number | null {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    const clamped10 = Math.min(10, Math.max(1, val));
    return clampRating(1 + ((clamped10 - 1) / 9) * 4);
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
        // The original check-in form sends null for every blank optional
        // control. Reserve explicit clears for the wire keys, not those blanks.
        function metric(keys: string[], legacy: string, min: number, max: number, precision: number) {
            const key = keys.find(k => Object.hasOwn(body, k)) ?? legacy;
            const value = body[key];
            if (value === null && key !== legacy) return null;
            if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return undefined;
            return Math.round(value * precision) / precision;
        }
        const restingHr = metric(['todayRhr', 'restingHrBpm'], 'restingHr', 30, 140, 1);
        const hrvMs = metric(['todayHrv', 'rmssdMs'], 'hrvMs', 5, 300, 10);
        const sleepHours = metric([], 'sleepHours', 0, 24, 10);
        const sleepMinutes = 'totalDurationMinutes' in body || 'durationMinutes' in body
            ? metric(['totalDurationMinutes', 'durationMinutes'], 'sleepHours', 0, 1440, 1)
            : sleepHours == null ? undefined : Math.round(sleepHours * 60);

        if (
            sleepQuality === null &&
            soreness === null &&
            stress === null &&
            energy === null &&
            mood === null &&
            sleepMinutes === undefined &&
            restingHr === undefined &&
            hrvMs === undefined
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
            const ratings = {
                ...(sleepQuality !== null ? { sleepQuality } : {}),
                ...(soreness !== null ? { soreness, muscleSoreness: toCanonicalTenScale(soreness) } : {}),
                ...(stress !== null ? { stress, stressLevel: toCanonicalTenScale(stress) } : {}),
                ...(energy !== null ? { energy } : {}),
                ...(mood !== null ? { mood } : {}),
            };
            const changedRatings = Object.entries(ratings).some(([key, value]) => existingSubj[key] !== value);
            const mergedSubjective = {
                ...existingSubj, ...ratings,
                ...(Object.keys(ratings).length > 0 ? { subjectiveScale: 10 } : {}),
                ...(changedRatings ? { recordedAt: new Date().toISOString() } : {}),
            };
            const mergedSleep = biometricPatch(existing?.sleepJson, 'totalDurationMinutes', sleepMinutes, 'WEB_CHECKIN');
            const mergedHrv = biometricPatch(existing?.hrvJson, 'todayHrv', hrvMs, 'WEB_CHECKIN');
            const mergedRhr = biometricPatch(existing?.rhrJson, 'todayRhr', restingHr, 'WEB_CHECKIN');
            if (existing && !changedRatings && !mergedSleep && !mergedHrv && !mergedRhr) return existing;

            // Compute deterministic subjective score from merged inputs (prevents exponential drift on re-submit)
            const parts: number[] = [];
            const effSleepQ = clampRating(mergedSubjective.sleepQuality);
            const effEnergy = clampRating(mergedSubjective.energy);
            const effMood = clampRating(mergedSubjective.mood);
            const effSoreness = mergedSubjective.muscleSoreness !== undefined
                ? fromTenToFiveScale(mergedSubjective.muscleSoreness)
                : clampRating(mergedSubjective.soreness);
            const effStress = mergedSubjective.stressLevel !== undefined
                ? fromTenToFiveScale(mergedSubjective.stressLevel)
                : clampRating(mergedSubjective.stress);
            const sleep = biometricValue(mergedSleep ?? readinessInputObject(existing?.sleepJson), 'totalDurationMinutes');
            const effSleepMins = typeof sleep === 'number' ? sleep : null;

            if (effSleepQ !== null) parts.push(((effSleepQ - 1) / 4) * 100);
            if (effEnergy !== null) parts.push(((effEnergy - 1) / 4) * 100);
            if (effMood !== null) parts.push(((effMood - 1) / 4) * 100);
            if (effSoreness !== null) parts.push(((5 - effSoreness) / 4) * 100);
            if (effStress !== null) parts.push(((5 - effStress) / 4) * 100);
            const hasSubjectiveRating = effSleepQ !== null || effEnergy !== null || effMood !== null || effSoreness !== null || effStress !== null;
            if (effSleepMins !== null && effSleepMins > 0 && (hasSubjectiveRating || mergedSleep !== undefined)) {
                parts.push(Math.min(100, Math.max(0, (effSleepMins / 480) * 100)));
            }

            const subjectiveScore = parts.length > 0
                ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length)
                : null;

            // Only an explicit wearable base survives a ratings-only edit.
            const previousScores = readinessInputObject(existing?.componentScores);
            const wearableBase = !mergedSleep && !mergedHrv && !mergedRhr &&
                typeof previousScores.wearableBase === 'number' ? previousScores.wearableBase : null;
            const preserveExistingScore = Boolean(existing) && subjectiveScore === null && !mergedSleep && !mergedHrv && !mergedRhr;
            const finalScore = subjectiveScore !== null && wearableBase !== null
                ? Math.round(wearableBase * 0.6 + subjectiveScore * 0.4)
                : subjectiveScore ?? 0;
            const hasScore = subjectiveScore !== null;
            const state = hasScore ? deriveReadinessState(finalScore) : 'unavailable';
            const confidence = hasScore
                ? (wearableBase !== null ? 'full' : 'partial')
                : 'unavailable';

            const mergedComponentScores = {
                ...(wearableBase !== null ? { wearableBase, intervalsReadiness: previousScores.intervalsReadiness } : {}),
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

            const scoreFields = preserveExistingScore
                ? {
                    compositeScore: existing!.compositeScore,
                    state: existing!.state,
                    confidence: existing!.confidence,
                    componentScores: (existing!.componentScores ?? {}) as Prisma.InputJsonValue,
                    reasons: (existing!.reasons ?? reasons) as Prisma.InputJsonValue,
                    computedAt: existing!.computedAt,
                }
                : {
                    compositeScore: finalScore,
                    state,
                    confidence,
                    componentScores: mergedComponentScores,
                    reasons,
                    computedAt: hasScore ? updatedAt : null,
                };

            const data = {
                ...scoreFields,
                subjectiveJson: mergedSubjective,
                ...(mergedSleep !== undefined ? { sleepJson: mergedSleep } : {}),
                ...(mergedHrv !== undefined ? { hrvJson: mergedHrv } : {}),
                ...(mergedRhr !== undefined ? { rhrJson: mergedRhr } : {}),
                ...(mergedRhr ? { restingHr } : {}),
                updatedAt,
            };
            return tx.dailyReadinessRecord.upsert({
                where: { userId_date: { userId, date } },
                create: { userId, date, ...data },
                update: data,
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
