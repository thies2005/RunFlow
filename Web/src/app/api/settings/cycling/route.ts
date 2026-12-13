import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/browser';
import {
    calculateCogganPowerZones,
    estimateRideFtp,
} from '@/lib/metrics/power';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export const dynamic = 'force-dynamic';

async function getHighestEstimatedFtp(userId: string): Promise<number | null> {
    const rides = await prisma.activity.findMany({
        where: {
            userId,
            type: { in: ['RIDE', 'VIRTUAL_RIDE'] },
        },
        select: {
            name: true,
            movingTime: true,
            elapsedTime: true,
            averageWatts: true,
            weightedAverageWatts: true,
            streams: true,
        },
        orderBy: { startDate: 'desc' },
        take: 50,
    });

    let highestEftp: number | null = null;

    for (const r of rides) {
        const { eftp } = estimateRideFtp(r);

        if (eftp && (highestEftp === null || eftp > highestEftp)) {
            highestEftp = eftp;
        }
    }

    return highestEftp;
}

export async function GET(request: NextRequest) {
    try {
        const authUser = await getAuthenticatedUser(request);
        if (!authUser?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = authUser.id;
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                ftpWatts: true,
                autoEstimateFtp: true,
                swimCssSecPer100m: true,
                matchToMyWhoosh: true,
                weight: true,
                uiPreferences: true,
            },
        });

        if (!user) {
            return NextResponse.json({ error: 'User not found' }, { status: 404 });
        }

        const eFtpWatts = await getHighestEstimatedFtp(userId);
        const resolvedFtp = user.ftpWatts ?? eFtpWatts ?? null;
        const weightKg = user.weight && user.weight > 0 ? user.weight : null;
        const wPerKg = (resolvedFtp && weightKg) ? Number((resolvedFtp / weightKg).toFixed(2)) : null;
        const zones = resolvedFtp ? calculateCogganPowerZones(resolvedFtp, weightKg) : [];
        const uiPrefs = (user.uiPreferences && typeof user.uiPreferences === 'object' && !Array.isArray(user.uiPreferences))
            ? (user.uiPreferences as Record<string, unknown>)
            : {};
        const cyclingLthr = typeof uiPrefs.cyclingLthr === 'number' ? uiPrefs.cyclingLthr : null;

        return NextResponse.json({
            ftpWatts: user.ftpWatts,
            cyclingLthr,
            eFtpWatts,
            resolvedFtp,
            autoEstimateFtp: user.autoEstimateFtp,
            swimCssSecPer100m: user.swimCssSecPer100m,
            matchToMyWhoosh: user.matchToMyWhoosh ?? false,
            weightKg,
            wPerKg,
            zones,
        });
    } catch (error) {
        console.error('Failed to get cycling settings:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function PUT(request: NextRequest) {
    try {
        const authUser = await getAuthenticatedUser(request);
        if (!authUser?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = authUser.id;
        const body = await request.json();
        const { ftpWatts, autoEstimateFtp, swimCssSecPer100m, matchToMyWhoosh, cyclingLthr } = body;

        // Validation
        if (ftpWatts !== undefined && ftpWatts !== null) {
            if (typeof ftpWatts !== 'number' || isNaN(ftpWatts) || ftpWatts < 30 || ftpWatts > 800) {
                return NextResponse.json({ error: 'ftpWatts must be a number between 30 and 800' }, { status: 400 });
            }
        }

        if (autoEstimateFtp !== undefined && typeof autoEstimateFtp !== 'boolean') {
            return NextResponse.json({ error: 'autoEstimateFtp must be a boolean' }, { status: 400 });
        }

        if (matchToMyWhoosh !== undefined && typeof matchToMyWhoosh !== 'boolean') {
            return NextResponse.json({ error: 'matchToMyWhoosh must be a boolean' }, { status: 400 });
        }

        if (swimCssSecPer100m !== undefined && swimCssSecPer100m !== null) {
            if (typeof swimCssSecPer100m !== 'number' || isNaN(swimCssSecPer100m) || swimCssSecPer100m < 30 || swimCssSecPer100m > 600) {
                return NextResponse.json({ error: 'swimCssSecPer100m must be a number between 30 and 600' }, { status: 400 });
            }
        }

        if (cyclingLthr !== undefined && cyclingLthr !== null) {
            if (typeof cyclingLthr !== 'number' || isNaN(cyclingLthr) || cyclingLthr < 100 || cyclingLthr > 220) {
                return NextResponse.json({ error: 'cyclingLthr must be a number between 100 and 220' }, { status: 400 });
            }
        }

        const writesPhysiologicalFields =
            ftpWatts !== undefined || swimCssSecPer100m !== undefined || cyclingLthr !== undefined;

        if (writesPhysiologicalFields && await healthDataConsentWithdrawn(userId)) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const normalizedCyclingLthr =
            cyclingLthr === undefined ? undefined : cyclingLthr === null ? null : Math.round(cyclingLthr);

        const txResult = await prisma.$transaction(async (tx) => {
            if (writesPhysiologicalFields) {
                if (typeof tx.$executeRaw === 'function') {
                    await lockHealthDataUser(tx, userId);
                }
                if (await healthDataConsentWithdrawn(userId, tx)) {
                    return { withdrawn: true as const };
                }
            }

            let nextUiPreferences: Record<string, unknown> | undefined;
            if (normalizedCyclingLthr !== undefined) {
                if (typeof tx.$executeRaw === 'function') {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['user-profile-prefs', userId])}, 0))`;
                }
                const existing = await tx.user.findUnique({
                    where: { id: userId },
                    select: { uiPreferences: true },
                });
                const currentPrefs = (existing?.uiPreferences && typeof existing.uiPreferences === 'object' && !Array.isArray(existing.uiPreferences))
                    ? (existing.uiPreferences as Record<string, unknown>)
                    : {};
                nextUiPreferences = { ...currentPrefs, cyclingLthr: normalizedCyclingLthr };
            }

            const updated = await tx.user.update({
                where: { id: userId },
                data: {
                    ...(ftpWatts !== undefined && { ftpWatts: ftpWatts === null ? null : Math.round(ftpWatts) }),
                    ...(autoEstimateFtp !== undefined && { autoEstimateFtp }),
                    ...(swimCssSecPer100m !== undefined && { swimCssSecPer100m: swimCssSecPer100m === null ? null : Math.round(swimCssSecPer100m) }),
                    ...(matchToMyWhoosh !== undefined && { matchToMyWhoosh }),
                    ...(nextUiPreferences !== undefined && { uiPreferences: nextUiPreferences as Prisma.InputJsonValue }),
                },
                select: {
                    ftpWatts: true,
                    autoEstimateFtp: true,
                    swimCssSecPer100m: true,
                    matchToMyWhoosh: true,
                    weight: true,
                    uiPreferences: true,
                },
            });
            return { withdrawn: false as const, updated };
        });

        if (txResult.withdrawn) {
            return NextResponse.json({ error: HEALTH_DATA_WITHDRAWN_MESSAGE }, { status: 403 });
        }

        const updatedUser = txResult.updated;

        const eFtpWatts = await getHighestEstimatedFtp(userId);
        const resolvedFtp = updatedUser.ftpWatts ?? eFtpWatts ?? null;
        const weightKg = updatedUser.weight && updatedUser.weight > 0 ? updatedUser.weight : null;
        const wPerKg = (resolvedFtp && weightKg) ? Number((resolvedFtp / weightKg).toFixed(2)) : null;
        const zones = resolvedFtp ? calculateCogganPowerZones(resolvedFtp, weightKg) : [];
        const updatedPrefs = (updatedUser.uiPreferences && typeof updatedUser.uiPreferences === 'object' && !Array.isArray(updatedUser.uiPreferences))
            ? (updatedUser.uiPreferences as Record<string, unknown>)
            : {};
        const savedCyclingLthr = typeof updatedPrefs.cyclingLthr === 'number' ? updatedPrefs.cyclingLthr : null;

        return NextResponse.json({
            ftpWatts: updatedUser.ftpWatts,
            cyclingLthr: savedCyclingLthr,
            eFtpWatts,
            resolvedFtp,
            autoEstimateFtp: updatedUser.autoEstimateFtp,
            swimCssSecPer100m: updatedUser.swimCssSecPer100m,
            matchToMyWhoosh: updatedUser.matchToMyWhoosh ?? false,
            weightKg,
            wPerKg,
            zones,
        });
    } catch (error) {
        console.error('Failed to update cycling settings:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
