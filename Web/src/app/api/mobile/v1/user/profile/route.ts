/**
 * Mobile User Profile Endpoint
 * 
 * GET /api/mobile/v1/user/profile - Get user profile
 * PUT /api/mobile/v1/user/profile - Update user profile
 * PATCH /api/mobile/v1/user/profile - Update user profile (Alias for PUT)
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import type { Prisma } from '@/generated/prisma/client';
import { trainingVdotFields, trainingVdotPatch } from '@/lib/metrics/trainingVdot';
import { withVdotWrite } from '@/lib/services/training-vdot';
import { HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { invalidateUserDashboardCache } from '@/lib/redis';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';
import { errorResponses, handleApiError } from '@/lib/api/apiResponse';
import { hasStravaWriteScope } from '@/lib/strava/upload';

export async function GET(request: NextRequest) {
    try {
        // Rate limiting
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.general);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(
                rateLimitResult.retryAfter
            );
        }

        // Authenticate
        const authUser = await getAuthenticatedUser(request);
        if (!authUser) {
            return errorResponses.unauthorized();
        }

        const user = await prisma.user.findUnique({
            where: { id: authUser.id },
            select: {
                id: true,
                email: true,
                name: true,
                image: true,
                sex: true,
                birthDate: true,
                hrMax: true,
                hrRest: true,
                weight: true,
                height: true,
                hrZone1Max: true,
                hrZone2Max: true,
                hrZone3Max: true,
                hrZone4Max: true,
                hrZone5Max: true,
                hrZone6Max: true,
                thresholdHeartRate: true,
                thresholdPace: true,
                ...trainingVdotFields,
                effectiveVo2maxCorrectionFactor: true,
                includeCrossTraining: true,
                ftpWatts: true,
                autoEstimateFtp: true,
                swimCssSecPer100m: true,
                primaryLoadMetric: true,
                uiPreferences: true,
                lastSyncAt: true,
                createdAt: true,
            }
        });

        if (!user) {
            return errorResponses.notFound('User');
        }

        const stravaAccount = await prisma.account.findFirst({
            where: { userId: authUser.id, provider: 'strava' },
            select: { id: true, scope: true },
        });

        return NextResponse.json({
            user: {
                ...user,
                birthDate: user.birthDate?.toISOString() || null,
                lastSyncAt: user.lastSyncAt?.toISOString() || null,
                createdAt: user.createdAt.toISOString(),
                stravaConnected: Boolean(stravaAccount),
                stravaHasWriteScope: hasStravaWriteScope(stravaAccount?.scope),
            }
        }, { headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        return handleApiError(error, {
            path: '/api/mobile/v1/user/profile'
        });
    }
}

export async function PUT(request: NextRequest) {
    try {
        // Rate limiting
        const clientId = getClientIdentifier(request);
        const rateLimitResult = await checkRateLimitAsync(clientId, RATE_LIMITS.settings);

        if (!rateLimitResult.allowed) {
            return errorResponses.rateLimited(
                rateLimitResult.retryAfter
            );
        }

        // Authenticate
        const authUser = await getAuthenticatedUser(request);
        if (!authUser) {
            return errorResponses.unauthorized();
        }

        const body = await request.json();
        const {
            name, sex, birthDate, hrMax, hrRest, weight, height,
            hrZone1Max, hrZone2Max, hrZone3Max, hrZone4Max, hrZone5Max, hrZone6Max,
            thresholdHeartRate, thresholdPace,
            effectiveVo2maxCorrectionFactor, includeCrossTraining,
            ftpWatts, autoEstimateFtp, swimCssSecPer100m,
            primaryLoadMetric, uiPreferences
        } = body;

        // Validate HR zones if provided
        if (hrMax !== undefined && hrMax !== null && (typeof hrMax !== 'number' || hrMax < 100 || hrMax > 250)) {
            return errorResponses.validation(
                'HR Max must be between 100 and 250',
                { field: 'hrMax', min: 100, max: 250 }
            );
        }

        // Validate correction factors if provided
        if (effectiveVo2maxCorrectionFactor !== undefined && effectiveVo2maxCorrectionFactor !== null &&
            (typeof effectiveVo2maxCorrectionFactor !== 'number' || effectiveVo2maxCorrectionFactor < 0.5 || effectiveVo2maxCorrectionFactor > 1.5)) {
            return errorResponses.validation(
                'Effective VO2max correction factor must be between 0.5 and 1.5',
                { field: 'effectiveVo2maxCorrectionFactor', min: 0.5, max: 1.5 }
            );
        }

        if (includeCrossTraining !== undefined && includeCrossTraining !== null && typeof includeCrossTraining !== 'boolean') {
            return errorResponses.validation(
                'includeCrossTraining must be a boolean',
                { field: 'includeCrossTraining' }
            );
        }

        if (sex !== undefined && sex !== null && !['MALE', 'FEMALE', 'OTHER'].includes(sex)) {
            return errorResponses.validation('sex must be MALE, FEMALE, or OTHER', { field: 'sex' });
        }
        if (hrRest !== undefined && hrRest !== null && (typeof hrRest !== 'number' || !Number.isFinite(hrRest) || hrRest < 25 || hrRest > 150)) {
            return errorResponses.validation('hrRest must be between 25 and 150', { field: 'hrRest', min: 25, max: 150 });
        }
        if (weight !== undefined && weight !== null && (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 20 || weight > 300)) {
            return errorResponses.validation('weight must be between 20 and 300 kg', { field: 'weight', min: 20, max: 300 });
        }
        if (height !== undefined && height !== null && (typeof height !== 'number' || !Number.isFinite(height) || height < 80 || height > 260)) {
            return errorResponses.validation('height must be between 80 and 260 cm', { field: 'height', min: 80, max: 260 });
        }
        const patch = trainingVdotPatch.safeParse(body);
        if (!patch.success) {
            const issue = patch.error.issues[0];
            return errorResponses.validation(issue.message, { field: issue.path[0] });
        }
        if (ftpWatts !== undefined && ftpWatts !== null && (typeof ftpWatts !== 'number' || !Number.isInteger(ftpWatts) || ftpWatts < 40 || ftpWatts > 1000)) {
            return errorResponses.validation('ftpWatts must be an integer between 40 and 1000', { field: 'ftpWatts', min: 40, max: 1000 });
        }
        if (swimCssSecPer100m !== undefined && swimCssSecPer100m !== null && (typeof swimCssSecPer100m !== 'number' || !Number.isInteger(swimCssSecPer100m) || swimCssSecPer100m < 40 || swimCssSecPer100m > 600)) {
            return errorResponses.validation('swimCssSecPer100m must be an integer between 40 and 600', { field: 'swimCssSecPer100m', min: 40, max: 600 });
        }
        for (const [zoneField, zoneVal] of [
            ['hrZone1Max', hrZone1Max], ['hrZone2Max', hrZone2Max], ['hrZone3Max', hrZone3Max],
            ['hrZone4Max', hrZone4Max], ['hrZone5Max', hrZone5Max], ['hrZone6Max', hrZone6Max]
        ] as const) {
            if (zoneVal !== undefined && zoneVal !== null && (typeof zoneVal !== 'number' || !Number.isInteger(zoneVal) || zoneVal < 40 || zoneVal > 250)) {
                return errorResponses.validation(`${zoneField} must be between 40 and 250`, { field: zoneField, min: 40, max: 250 });
            }
        }

        if (primaryLoadMetric !== undefined && primaryLoadMetric !== null) {
            if (!['TSS', 'DUAL', 'TRIMP'].includes(primaryLoadMetric)) {
                return errorResponses.validation('primaryLoadMetric must be TSS, DUAL, or TRIMP', { field: 'primaryLoadMetric' });
            }
        }

        if (uiPreferences !== undefined && uiPreferences !== null && typeof uiPreferences !== 'object') {
            return errorResponses.validation('uiPreferences must be an object', { field: 'uiPreferences' });
        }

        let mergedUiPreferences: unknown = undefined;
        if (uiPreferences !== undefined) {
            if (uiPreferences === null) {
                mergedUiPreferences = null;
            } else {
                const existingUser = await prisma.user.findUnique({
                    where: { id: authUser.id },
                    select: { uiPreferences: true },
                });
                const prev = (existingUser?.uiPreferences && typeof existingUser.uiPreferences === 'object')
                    ? (existingUser.uiPreferences as Record<string, unknown>)
                    : {};
                mergedUiPreferences = {
                    ...prev,
                    ...uiPreferences,
                };
            }
        }

        const update = (db: Prisma.TransactionClient) => db.user.update({
            where: { id: authUser.id },
            data: {
                name: name !== undefined ? name : undefined,
                sex: sex !== undefined ? sex : undefined,
                birthDate: birthDate !== undefined ? (birthDate ? new Date(birthDate) : null) : undefined,
                hrMax: hrMax !== undefined ? hrMax : undefined,
                hrRest: hrRest !== undefined ? hrRest : undefined,
                weight: weight !== undefined ? weight : undefined,
                height: height !== undefined ? height : undefined,
                hrZone1Max: undefined !== hrZone1Max ? hrZone1Max : undefined,
                hrZone2Max: undefined !== hrZone2Max ? hrZone2Max : undefined,
                hrZone3Max: undefined !== hrZone3Max ? hrZone3Max : undefined,
                hrZone4Max: undefined !== hrZone4Max ? hrZone4Max : undefined,
                hrZone5Max: undefined !== hrZone5Max ? hrZone5Max : undefined,
                hrZone6Max: undefined !== hrZone6Max ? hrZone6Max : undefined,
                thresholdHeartRate: undefined !== thresholdHeartRate ? thresholdHeartRate : undefined,
                thresholdPace: undefined !== thresholdPace ? thresholdPace : undefined,
                ...patch.data,
                effectiveVo2maxCorrectionFactor: undefined !== effectiveVo2maxCorrectionFactor ? effectiveVo2maxCorrectionFactor : undefined,
                includeCrossTraining: undefined !== includeCrossTraining ? includeCrossTraining : undefined,
                ftpWatts: undefined !== ftpWatts ? ftpWatts : undefined,
                autoEstimateFtp: undefined !== autoEstimateFtp ? autoEstimateFtp : undefined,
                swimCssSecPer100m: undefined !== swimCssSecPer100m ? swimCssSecPer100m : undefined,
                primaryLoadMetric: primaryLoadMetric !== undefined ? primaryLoadMetric : undefined,
                uiPreferences: mergedUiPreferences !== undefined ? (mergedUiPreferences as any) : undefined,
            },
            select: {
                id: true,
                email: true,
                name: true,
                image: true,
                sex: true,
                birthDate: true,
                hrMax: true,
                hrRest: true,
                weight: true,
                height: true,
                hrZone1Max: true,
                hrZone2Max: true,
                hrZone3Max: true,
                hrZone4Max: true,
                hrZone5Max: true,
                hrZone6Max: true,
                thresholdHeartRate: true,
                thresholdPace: true,
                ...trainingVdotFields,
                effectiveVo2maxCorrectionFactor: true,
                includeCrossTraining: true,
                ftpWatts: true,
                autoEstimateFtp: true,
                swimCssSecPer100m: true,
                primaryLoadMetric: true,
                uiPreferences: true,
            }
        });

        const editsVdot = Object.keys(patch.data).length > 0;
        const user = editsVdot
            ? await withVdotWrite(authUser.id, async tx => {
                const current = await tx.user.findUnique({
                    where: { id: authUser.id },
                    select: { autoEstimateVdot: true, manualVdot: true },
                });
                if (current) {
                    const nextAuto = patch.data.autoEstimateVdot ?? current.autoEstimateVdot;
                    const nextManual = patch.data.manualVdot !== undefined ? patch.data.manualVdot : current.manualVdot;
                    if (!nextAuto && !nextManual) {
                        throw new RangeError('Manual VDOT between 20 and 85 is required when autoEstimateVdot is false');
                    }
                }
                const updated = await update(tx);
                if (!updated.autoEstimateVdot && !updated.manualVdot) {
                    throw new RangeError('Manual VDOT between 20 and 85 is required when autoEstimateVdot is false');
                }
                return updated;
            })
            : await update(prisma);
        if (editsVdot) await invalidateUserDashboardCache(authUser.id);

        return NextResponse.json({
            user: {
                ...user,
                birthDate: user.birthDate?.toISOString() || null
            }
        }, { headers: rateLimitHeaders(rateLimitResult) });

    } catch (error) {
        if (error instanceof RangeError) {
            return errorResponses.validation(error.message, { field: 'manualVdot', min: 20, max: 85 });
        }
        if (error instanceof HealthDataWithdrawnError) return errorResponses.forbidden(error.message);
        return handleApiError(error, {
            path: '/api/mobile/v1/user/profile'
        });
    }
}

// Alias PATCH to PUT since they perform the same update logic here
export async function PATCH(request: NextRequest) {
    return PUT(request);
}
