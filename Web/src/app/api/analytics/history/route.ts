import { activityAccountChanged } from '@/lib/activities/account';
import { NextResponse } from 'next/server';
import { fitnessInRange } from '@/lib/metrics/runningFatigue';
import { DAY_MS } from '@/lib/constants';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { historyCutoff, lastSevenDays } from '@/lib/metrics/historyRange';
import { calculateEffectiveVO2max, calculateMarathonShape, calculateWeightedEffectiveVO2max, type ActivityForShape } from '@/lib/metrics/runalyze';
import { cachedResponse } from '@/lib/api/apiResponse';
import { ensureFitnessCacheUpToDate } from '@/lib/metrics/fitnessCache';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = session.user.id;

        if (activityAccountChanged(request, userId)) {
            return NextResponse.json({ error: 'Account changed. Reload to continue.' }, { status: 409 });
        }

        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { hrMax: true, hrZone1Max: true, hrZone2Max: true, hrZone3Max: true,
                hrZone4Max: true, hrZone5Max: true, hrZone6Max: true, includeCrossTraining: true, effectiveVo2maxCorrectionFactor: true }
        });
        const maxHR = user?.hrMax || 185;
        const includeCrossTraining = user?.includeCrossTraining ?? false;
        const effectiveVo2maxCorrectionFactor = user?.effectiveVo2maxCorrectionFactor ?? 1.0;

        const { searchParams } = new URL(request.url);
        const range = searchParams.get('range') || '1_YEAR'; // Default to 1 year

        // Determine cutoff date for the RESPONSE data
        const now = new Date();
        let cutoff = new Date(now);
        switch (range) {
            case 'ALL': cutoff = new Date(0); break;
            case '1_WEEK': cutoff = lastSevenDays(now); break;
            case '1_MONTH': cutoff = historyCutoff(now, 1); break;
            case '3_MONTHS': cutoff = historyCutoff(now, 3); break;
            case '6_MONTHS': cutoff = historyCutoff(now, 6); break;
            case '12_WEEKS': cutoff.setDate(now.getDate() - 84); break;
            case '4_WEEKS': cutoff.setDate(now.getDate() - 28); break;
            case '1_YEAR': default: cutoff = historyCutoff(now, 12); break;
        }

        // --- 1. Ensure the DailyFitness cache is up to date & fetch activities in parallel ---
        // updateFitnessCache (via ensureFitnessCacheUpToDate) is the single authoritative
        // cache writer. The legacy inline incremental writer that used to live here wrote
        // bike-blind rows (ctlBike/atlBike/tsbBike/bikeTss = 0) that won the insert race
        // and poisoned the multi-sport PMC series.
        // The oldest weekly point also needs a full 26 weeks of history.
        const trendStart = new Date(now.getTime() - (11 * 7 + 182) * DAY_MS);
        const rollingStart = new Date(cutoff.getTime() - 6 * DAY_MS);
        const minDate = rollingStart < trendStart ? rollingStart : trendStart;

        const [, allActivities] = await Promise.all([
            ensureFitnessCacheUpToDate(userId),
            prisma.activity.findMany({
                where: {
                    userId,
                    startDate: { gte: minDate, lte: now }
                },
                select: {
                    startDate: true,
                    distance: true,
                    movingTime: true,
                    type: true,
                    hrZone1Time: true,
                    hrZone2Time: true,
                    hrZone3Time: true,
                    hrZone4Time: true,
                    hrZone5Time: true,
                    hrZone6Time: true,
                    hrZone7Time: true,
                    estimatedVdot: true,
                    averageHr: true,
                    hasHeartrate: true,
                },
                orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
            }),
        ]);

        allActivities.reverse(); // Ascending for the sliding windows below.

        // --- 2. Fetch Fitness Trends from Cache (now updated) ---
        const cachedFitness = await fitnessInRange(userId, cutoff);
        const filteredFitness = cachedFitness.map(({ row: h, atlRunning: currentAtlRun }) => {
            return {
                date: h.date.toISOString().split('T')[0],
                ctl: Number(h.ctl.toFixed(2)),
                atl: Number(h.atl.toFixed(2)),
                tsb: Number(h.tsb.toFixed(2)),
                ctlCombined: Number(h.ctl.toFixed(2)),
                atlCombined: Number(h.atl.toFixed(2)),
                tsbCombined: Number(h.tsb.toFixed(2)),
                ctlRunning: Number((h.ctlRunning ?? 0).toFixed(2)),
                atlRunning: Number(currentAtlRun.toFixed(2)),
                tsbRunning: Number(((h.ctlRunning ?? 0) - currentAtlRun).toFixed(2)),
                ctlBike: Number((h.ctlBike ?? 0).toFixed(2)),
                atlBike: Number((h.atlBike ?? 0).toFixed(2)),
                tsbBike: Number((h.tsbBike ?? 0).toFixed(2)),
                runTss: Number((h.runningTss ?? 0).toFixed(2)),
                bikeTss: Number((h.bikeTss ?? 0).toFixed(2)),
                trimp: Number((h.trimp ?? 0).toFixed(2)),
            };
        });


        // B. Activities already fetched in parallel with fitness cache update above

        // Filter for View (Volume/Zones)
        const viewActivities = allActivities.filter(a => new Date(a.startDate) >= cutoff);

        // Compute Volume/Zones from viewActivities
        const weeklyVolumeMap: Record<string, number> = {};
        const weeklyZonesMap: Record<string, { z1: number; z2: number; z3: number; z4: number; z5: number; z6: number; z7: number }> = {};
        let totalDistance = 0;
        let totalMovingTime = 0;
        let totalActivities = 0;

        const summary = { totalActivities: viewActivities.length, runCount: 0, bikeCount: 0,
            runDistanceM: 0, bikeDistanceM: 0, movingTimeSec: 0 };
        const runningZones = [0, 0, 0, 0, 0, 0, 0];
        const thresholds = [user?.hrZone1Max ?? 130, user?.hrZone2Max ?? 148, user?.hrZone3Max ?? 160,
            user?.hrZone4Max ?? 170, user?.hrZone5Max ?? 178, user?.hrZone6Max ?? 187];
        const days = new Map<string, { minutes: number; km: number; vo2: number; count: number }>();

        // Seed the first visible rolling week without counting those days in the cards.
        for (const a of allActivities) {
            const date = new Date(a.startDate);
            if (date < rollingStart) continue;
            const key = date.toISOString().slice(0, 10);
            const daily = days.get(key) ?? { minutes: 0, km: 0, vo2: 0, count: 0 };
            days.set(key, daily);
            daily.minutes += a.movingTime / 60;
            if (a.type === 'RUN') {
                daily.km += a.distance / 1000;
                if (a.hasHeartrate && a.averageHr && a.distance >= 3000) {
                    const value = calculateEffectiveVO2max(a.distance, a.movingTime, a.averageHr, maxHR);
                    if (value > 0) {
                        daily.vo2 += value * effectiveVo2maxCorrectionFactor;
                        daily.count++;
                    }
                }
            }
        }

        viewActivities.forEach(a => {
            const date = new Date(a.startDate);
            // Week grouping
            const weekDate = new Date(date);
            const day = weekDate.getUTCDay();
            const diff = day === 0 ? -6 : 1 - day;
            weekDate.setUTCDate(weekDate.getUTCDate() + diff);
            const weekKey = weekDate.toISOString().split('T')[0];

            summary.movingTimeSec += a.movingTime;
            if (a.type === 'RIDE' || a.type === 'VIRTUAL_RIDE') {
                summary.bikeCount++;
                summary.bikeDistanceM += a.distance;
            }

            // Preserve run-only totals for existing consumers.
            if (a.type === 'RUN') {
                const zones = [a.hrZone1Time, a.hrZone2Time, a.hrZone3Time, a.hrZone4Time, a.hrZone5Time, a.hrZone6Time, a.hrZone7Time];
                if (zones.some(v => v && v > 0)) {
                    zones.forEach((v, i) => { runningZones[i] += v ?? 0; });
                } else if (a.averageHr && a.averageHr > 0) {
                    // Same whole-run average HR estimate used by the zone chart.
                    const hr = a.averageHr;
                    const i = thresholds.findIndex((max, index) => index === 5 ? hr <= max : hr < max);
                    runningZones[i < 0 ? 6 : i] += a.movingTime;
                }
                totalDistance += a.distance;
                totalMovingTime += a.movingTime;
                totalActivities++;
                weeklyVolumeMap[weekKey] = (weeklyVolumeMap[weekKey] || 0) + (a.distance / 1000);
            }

            // Zone Trend
            if (!weeklyZonesMap[weekKey]) weeklyZonesMap[weekKey] = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 };
            weeklyZonesMap[weekKey].z1 += (a.hrZone1Time || 0) / 60;
            weeklyZonesMap[weekKey].z2 += (a.hrZone2Time || 0) / 60;
            weeklyZonesMap[weekKey].z3 += (a.hrZone3Time || 0) / 60;
            weeklyZonesMap[weekKey].z4 += (a.hrZone4Time || 0) / 60;
            weeklyZonesMap[weekKey].z5 += (a.hrZone5Time || 0) / 60;
            weeklyZonesMap[weekKey].z6 += (a.hrZone6Time || 0) / 60;
            weeklyZonesMap[weekKey].z7 += (a.hrZone7Time || 0) / 60;
        });

        // Format Outputs
        const weeklyVolume = Object.entries(weeklyVolumeMap)
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([date, km]) => ({
                date: new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
                km: Math.round(km)
            }));

        const zoneTrend = Object.entries(weeklyZonesMap)
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([date, zones]) => ({
                date: new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
                Z1: Math.round(zones.z1),
                Z2: Math.round(zones.z2),
                Z3: Math.round(zones.z3),
                Z4: Math.round(zones.z4),
                Z5: Math.round(zones.z5),
                Z6: Math.round(zones.z6),
                Z7: Math.round(zones.z7),
            }));

        const vdotTrend = viewActivities
            .filter(a => a.estimatedVdot && a.estimatedVdot > 0)
            .map(a => ({
                date: new Date(a.startDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
                vdot: Math.round(a.estimatedVdot! * effectiveVo2maxCorrectionFactor * 10) / 10,
            }));

        const averagePace = totalDistance > 0 ? (totalMovingTime / totalDistance) * 1000 : 0; // sec/km

        // --- C. Calculate Marathon Shape & VO2max Trends ---

        // Filter for Shape
        const allActivitiesForShape = allActivities.filter(a => new Date(a.startDate) >= trendStart);

        // Map to ActivityForShape type
        const runActivitiesForShape: ActivityForShape[] = allActivitiesForShape
            .filter(a => a.type === 'RUN')
            .map(a => ({
                startDate: a.startDate,
                distance: a.distance,
                movingTime: a.movingTime,
                averageHr: a.averageHr,
                hasHeartrate: a.hasHeartrate,
            }));

        const crossTrainingActivitiesForShape: ActivityForShape[] = allActivitiesForShape
            .filter(a => ['RIDE', 'VIRTUAL_RIDE', 'SWIM', 'WORKOUT'].includes(a.type))
            .map(a => ({
                startDate: a.startDate,
                distance: a.distance,
                movingTime: a.movingTime,
                averageHr: a.averageHr,
                hasHeartrate: a.hasHeartrate,
                type: a.type,
                hrZone1Time: a.hrZone1Time ?? undefined,
                hrZone2Time: a.hrZone2Time ?? undefined,
                hrZone3Time: a.hrZone3Time ?? undefined,
                hrZone4Time: a.hrZone4Time ?? undefined,
                hrZone5Time: a.hrZone5Time ?? undefined,
                hrZone6Time: a.hrZone6Time ?? undefined,
                hrZone7Time: a.hrZone7Time ?? undefined,
            }));

        // Calculate weekly shape trend (last 12 weeks)
        const shapeTrend: { week: string; shape: number }[] = [];
        const vo2Trend: { week: string; vo2: number }[] = [];


        let runStartIdx = 0;
        let runEndIdx = 0;
        let crossStartIdx = 0;
        let crossEndIdx = 0;

        for (let i = 11; i >= 0; i--) {
            const weekEnd = new Date(now.getTime() - i * 7 * 24 * 60 * 60 * 1000);
            const weekStart = new Date(weekEnd.getTime() - 182 * 24 * 60 * 60 * 1000); // 6 month lookback for each point

            // Optimized sliding window for runs
            // Note: runActivitiesForShape is sorted by startDate ascending (from Prisma query), which is required for this logic
            while (runStartIdx < runActivitiesForShape.length && new Date(runActivitiesForShape[runStartIdx].startDate) < weekStart) {
                runStartIdx++;
            }
            if (runEndIdx < runStartIdx) runEndIdx = runStartIdx;
            while (runEndIdx < runActivitiesForShape.length && new Date(runActivitiesForShape[runEndIdx].startDate) <= weekEnd) {
                runEndIdx++;
            }
            const weekRuns = runActivitiesForShape.slice(runStartIdx, runEndIdx);

            // Optimized sliding window for cross-training
            while (crossStartIdx < crossTrainingActivitiesForShape.length && new Date(crossTrainingActivitiesForShape[crossStartIdx].startDate) < weekStart) {
                crossStartIdx++;
            }
            if (crossEndIdx < crossStartIdx) crossEndIdx = crossStartIdx;
            while (crossEndIdx < crossTrainingActivitiesForShape.length && new Date(crossTrainingActivitiesForShape[crossEndIdx].startDate) <= weekEnd) {
                crossEndIdx++;
            }
            const weekCrossTraining = crossTrainingActivitiesForShape.slice(crossStartIdx, crossEndIdx);

            // Calculate raw VO2 and apply the effective VO2max correction factor
            // (matching stats API: aerobicVo2max = rawVO2max * effectiveVo2maxCorrectionFactor)
            const rawVO2 = calculateWeightedEffectiveVO2max(weekRuns, maxHR, 1, weekEnd);
            const effectiveVO2 = rawVO2 ? rawVO2 * effectiveVo2maxCorrectionFactor : 0;

            // Respect user's cross-training preference
            const tempShape = calculateMarathonShape(
                weekRuns,
                effectiveVO2 || 40, // fallback VO2 for calculation
                includeCrossTraining ? weekCrossTraining : undefined,
                undefined,
                weekEnd,
            );

            const weekLabel = weekEnd.toISOString().split('T')[0];
            shapeTrend.push({ week: weekLabel, shape: tempShape.shape });

            if (effectiveVO2 > 0) {
                vo2Trend.push({ week: weekLabel, vo2: Math.round(effectiveVO2 * 10) / 10 });
            }
        }

        return cachedResponse({
            rangeStart: cutoff.toISOString().slice(0, 10),
            summary: { ...summary, runCount: totalActivities, runDistanceM: totalDistance },
            runningZones,
            daily: Array.from(days, ([date, day]) => ({
                date, volume: day.km, trainingTime: day.minutes,
                vo2max: day.count ? Math.round(day.vo2 / day.count * 10) / 10 : undefined,
            })),
            weeklyVolume,
            zoneTrend,
            fitnessTrend: filteredFitness,
            vdotTrend,
            shapeTrend,
            vo2Trend,
            includeCrossTraining, // Let client know the preference used
            totals: {
                distance: Math.round(totalDistance / 1000), // km
                activities: totalActivities,
                averagePace, // sec/km
            }
        }, { maxAge: 300, staleWhileRevalidate: 60 });

    } catch (error) {
        console.error('History API Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
