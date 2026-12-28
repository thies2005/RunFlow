import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { lockHealthDataUser } from '@/lib/readiness/write';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { POLICY_VERSIONS } from '@/lib/policyVersion';

export async function GET(_req: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const consents = await prisma.userConsent.findMany({
            where: { userId: session.user.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });

        // Get the latest active status for each consent type
        const activeConsents = Object.keys(POLICY_VERSIONS).reduce((acc, type) => {
            const latest = consents.find((c: any) => c.consentType === type);
            acc[type] = latest?.action === 'GRANTED';
            return acc;
        }, {} as Record<string, boolean>);

        return NextResponse.json({
            userId: session.user.id,
            consents,
            active: activeConsents,
            currentVersions: POLICY_VERSIONS
        });
    } catch (error) {
        console.error('Error fetching consents:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        // Rate limiting
        const clientId = getClientIdentifier(req);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);

        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests. Please try again later.' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await req.json();
        const { consents, consentType, action, expectedUserId } = body;
        if (expectedUserId !== undefined && expectedUserId !== session.user.id) {
            return NextResponse.json({ error: 'Account changed. Reload before confirming.' }, { status: 409 });
        }

        // Normalize input to an array of consents
        let updates = [];
        if (Array.isArray(consents)) {
            updates = consents;
        } else if (consentType && action) {
            updates = [{ consentType, action }];
        } else {
             return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
        }

        const validConsentTypes = ['TERMS', 'PRIVACY', 'HEALTH_DATA', 'AGE_REQUIREMENT'];
        const validActions = ['GRANTED', 'WITHDRAWN'];

        // Validate all updates first and reject duplicate categories in a batch
        // (rows created in one transaction share PostgreSQL's now() timestamp).
        const seenTypes = new Set<string>();
        for (const update of updates) {
            if (!validConsentTypes.includes(update.consentType)) {
                return NextResponse.json({ error: `Invalid consent type: ${update.consentType}` }, { status: 400 });
            }
            if (!validActions.includes(update.action)) {
                return NextResponse.json({ error: `Invalid action: ${update.action}` }, { status: 400 });
            }
            if (seenTypes.has(update.consentType)) {
                return NextResponse.json({ error: `Duplicate consent type in batch: ${update.consentType}` }, { status: 400 });
            }
            seenTypes.add(update.consentType);
        }

        // Get user IP and user agent for audit purposes
        const ipAddress = req.headers.get('x-forwarded-for') || req.headers.get('remote-addr') || 'unknown';
        const userAgent = req.headers.get('user-agent') || 'unknown';

        // A transport retry of the same confirmation must never repeat the
        // deletion cascade (especially after an intervening re-grant).
        const requestKey = req.headers.get('Idempotency-Key');
        const withdrawalId = requestKey && !Array.isArray(consents) && consentType === 'HEALTH_DATA' && action === 'WITHDRAWN'
            ? createHash('sha256').update(JSON.stringify([session.user.id, 'withdraw', requestKey])).digest('hex')
            : undefined;

        // Prepare database operations
        const operations: Prisma.PrismaPromise<unknown>[] = [];

        // Serialize all HEALTH_DATA consent transitions (both GRANTED and
        // WITHDRAWN) against health-data intake under the same per-user lock.
        if (updates.some((update) => update.consentType === 'HEALTH_DATA')) {
            operations.push(lockHealthDataUser(prisma, session.user.id));
        }

        for (const update of updates) {
             operations.push(prisma.userConsent.create({
                data: {
                    userId: session.user.id,
                    ...(withdrawalId && { id: withdrawalId }),
                    consentType: update.consentType,
                    action: update.action,
                    policyVersion: update.action === 'GRANTED' ? POLICY_VERSIONS[update.consentType as keyof typeof POLICY_VERSIONS] : null,
                    ipAddress,
                    userAgent,
                }
            }));

            // Handle specific withdrawal cascades
            if (update.consentType === 'HEALTH_DATA' && update.action === 'WITHDRAWN') {
                // Delete all health-related data. This list must cover every
                // userId-scoped health model in prisma/schema.prisma — the
                // retention contract is "withdraw HEALTH_DATA consent ⇒ the
                // category is gone". Health write paths additionally reject
                // re-ingestion while the consent stays withdrawn (see
                // lib/health/consent-gate.ts).
                operations.push(prisma.activity.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.activityFeedChange.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.activityFeedClock.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.mobileActivityReceipt.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.dailyFitness.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.dailyHealthLog.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.supplementLog.deleteMany({ where: { supplement: { userId: session.user.id } } }));
                operations.push(prisma.supplementStack.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.supplement.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.nutritionLog.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.bodyMeasurement.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.fastingSession.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.healthInsight.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.dailyReadinessRecord.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.readinessBaseline.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.adaptedWorkout.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.weeklyReconciliationRecord.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.savedMeal.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.foodFavorite.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.userNutritionTarget.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.foodItem.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.calendarStatusTag.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.stravaWebhookJob.deleteMany({ where: { userId: session.user.id } }));
                operations.push(prisma.aiPlanAnalysis.deleteMany({ where: { goal: { userId: session.user.id } } }));
                // Disable tracking and scrub biometric/physiological profile columns on User
                operations.push(prisma.user.update({
                    where: { id: session.user.id },
                    data: {
                        healthTrackingEnabled: false,
                        syncInProgress: false,
                        stravaSyncToken: null,
                        stravaSyncExpiresAt: null,
                        stravaSyncRange: null,
                        fitnessDirtyFrom: null,
                        stravaRetryAt: null,
                        stravaSyncAttempts: 0,
                        birthDate: null,
                        weight: null,
                        height: null,
                        hrMax: null,
                        hrRest: null,
                        thresholdHeartRate: null,
                        thresholdPace: null,
                        hrZone1Max: 130,
                        hrZone2Max: 148,
                        hrZone3Max: 160,
                        hrZone4Max: 170,
                        hrZone5Max: 178,
                        hrZone6Max: 187,
                        ftpWatts: null,
                        swimCssSecPer100m: null,
                        autoRevolvingVo2max: null,
                        autoRevolvingCalculatedAt: null,
                        manualVdot: null,
                        autoEstimateVdot: true,
                        vdotCorrectionFactor: 1.0,
                        effectiveVo2maxCorrectionFactor: 1.0,
                        vdotReferenceRaceDate: null,
                        vdotReferenceRaceTime: null,
                        vdotReferenceRaceType: null,
                    }
                }));
            }
        }

        // Execute all operations in a single transaction
        const results = await prisma.$transaction(operations).catch(async (err: unknown) => {
            if (withdrawalId && (err as { code?: string })?.code === 'P2002') {
                const previous = await prisma.userConsent.findFirst({
                    where: { userId: session.user.id, id: withdrawalId, action: 'WITHDRAWN', consentType: 'HEALTH_DATA' },
                });
                if (previous) return [previous];
            }
            throw err;
        });

        if (updates.some((u) => u.consentType === 'HEALTH_DATA' && u.action === 'WITHDRAWN')) {
            await invalidateUserDashboardCache(session.user.id).catch(() => {});
        }

        // Return the created consents (filtering out the deletion results)
        // We know the create operations are the ones that return objects with 'consentType'
        const createdConsents = results.filter((r: any) => r && typeof r === 'object' && 'consentType' in r);

        // If it was a single update request, return just that object to maintain backward compatibility (if needed)
        // strict backward compatibility might require returning just the object, not in an array.
        // However, the original code returned `newConsent` (object).
        if (!Array.isArray(consents) && createdConsents.length === 1) {
            return NextResponse.json(createdConsents[0]);
        }

        return NextResponse.json({ consents: createdConsents });

    } catch (error) {
        console.error('Error logging consent:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
