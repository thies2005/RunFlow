import { useMemo } from 'react';
import type { Activity, Goal } from '@/lib/types';
import { calculatePredictedTimes, calculateEffectiveVO2max } from '@/lib/metrics/runalyze';
import { calculateTrainingPaces } from '@/lib/metrics/vdot';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function useAnalyticsMetrics(
    activitiesData: any,
    goalsData: any,
    statsData: any,
    historyData: any,
    userData: any
) {
    return useMemo(() => {
        const activities: Activity[] = activitiesData?.activities || [];
        const effectiveVO2max = statsData?.effectiveVO2max || 0;
        // Performance VDOT — drives training paces (pace context). The
        // HR-based effectiveVO2max is the aerobic-fitness trend only.
        const vdot = statsData?.vdot || 0;
        const activeGoalForCalibration = goalsData?.goals?.find((g: Goal) => g.isActive);
        const calibrationFactor = activeGoalForCalibration?.marathonShapeFactor || 1.0;
        const shapeFromServer = statsData?.marathonShape || { shape: 0, mileageScore: 0, longRunScore: 0, crossTrainingScore: 0, details: {} };

        const times = effectiveVO2max > 0
            ? calculatePredictedTimes(effectiveVO2max, shapeFromServer.shape, calibrationFactor)
            : { optimal: 0, predicted: 0 };

        const trainingPaces = vdot > 0 ? calculateTrainingPaces(vdot) : null;

        // Trend data from server
        const serverVo2Trend = historyData?.vo2Trend || [];
        const vo2TrendData = serverVo2Trend.map((point: any, index: number) => {
            const windowSize = 4;
            const windowValues: number[] = [];
            for (let i = index; i >= 0 && windowValues.length < windowSize; i--) {
                windowValues.push(serverVo2Trend[i].vo2);
            }
            const avg = windowValues.length > 0 ? windowValues.reduce((a, b) => a + b, 0) / windowValues.length : 0;
            return { date: point.week, vo2: point.vo2, vo2Rolling: Math.round(avg * 10) / 10 };
        });

        const shapeTrendData = (historyData?.shapeTrend || []).map((s: any) => ({ week: s.week, shape: s.shape }));
        // Pass the full fitness trend through: SplitPmcChart uses the multi-sport
        // fields (ctlRunning/ctlBike/runTss/bikeTss) as fallback PMC data.
        const fitnessData = historyData?.fitnessTrend || [];

        // Combined data for charts (matching desktop implementation)
        const dailyVolumeMap = new Map<string, number>();
        const dailyTimeMap = new Map<string, number>();
        const dailyVO2Map = new Map<string, { values: number[]; vo2max?: number }>();
        const maxHR = userData?.user?.hrMax || userData?.hrMax || 190;
        // Daily VO2max trend uses the Effective VO2max calibration (race-prediction
        // baseline), not the Training Pace (vdotCorrectionFactor) adjustment.
        const factor = statsData?.effectiveVo2maxCorrectionFactor || 1.0;
        const serverFitnessTrend = historyData?.fitnessTrend || [];

        // The compact daily series covers the requested range, including runs
        // outside the recent activity picker. Fall back only for older servers.
        if (historyData?.daily) {
            for (const point of historyData.daily) {
                dailyVolumeMap.set(point.date, point.volume);
                dailyTimeMap.set(point.date, point.trainingTime);
                if (point.vo2max) dailyVO2Map.set(point.date, { values: [point.vo2max] });
            }
        } else activities.forEach((activity: any) => {
            const dateKey = new Date(activity.startDate).toISOString().split('T')[0];

            // Always add to Training Time (minutes) - All Activity Types
            dailyTimeMap.set(dateKey, (dailyTimeMap.get(dateKey) || 0) + activity.movingTime / 60);

            // Run-specific metrics (Volume, VO2)
            if (activity.type === 'RUN') {
                dailyVolumeMap.set(dateKey, (dailyVolumeMap.get(dateKey) || 0) + activity.distance / 1000);

                // Calculate VO2max for this run if it has HR
                if (activity.hasHeartrate && activity.averageHr && activity.distance >= 3000) {
                    const vo2 = calculateEffectiveVO2max(activity.distance, activity.movingTime, activity.averageHr, maxHR);
                    if (vo2 > 0) {
                        const existing = dailyVO2Map.get(dateKey) || { values: [] };
                        existing.values.push(vo2 * factor);
                        dailyVO2Map.set(dateKey, existing);
                    }
                }
            }
        });

        // Calculate average VO2max for each day
        dailyVO2Map.forEach((entry) => {
            if (entry.values.length > 0) {
                entry.vo2max = Math.round(entry.values.reduce((a, b) => a + b, 0) / entry.values.length * 10) / 10;
            }
        });

        // Helper to normalize dates
        const normalizeDate = (d: string) => {
            if (!d) return '';
            return d.length >= 10 ? d.substring(0, 10) : d;
        };

        // Build combined data array - INCLUDE server fitness dates (for rest days)
        const fitnessByDate = new Map<string, { ctl?: number; atl?: number; tsb?: number }>(
            serverFitnessTrend.map((f: { date: string }) => [normalizeDate(f.date), f])
        );
        const allDates = new Set<string>([
            ...Array.from(dailyVolumeMap.keys()),
            ...Array.from(dailyTimeMap.keys()),
            ...Array.from(fitnessByDate.keys())
        ]);

        // Fill a contiguous daily range from the earliest known date through today,
        // so rest days without activities exist and rolling windows sum full weeks
        // even when serverFitnessTrend is empty or sparse.
        if (allDates.size > 0) {
            const sortedDates = Array.from(allDates).sort();
            const startMs = new Date(`${sortedDates[0]}T00:00:00Z`).getTime();
            const todayMs = new Date();
            todayMs.setUTCHours(0, 0, 0, 0);
            for (let t = startMs; t <= todayMs.getTime(); t += MS_PER_DAY) {
                allDates.add(new Date(t).toISOString().split('T')[0]);
            }
        }

        const combinedDataRaw = Array.from(allDates).sort().map((date: string) => {
            const fitnessEntry = fitnessByDate.get(date);
            return {
                date,
                volume: dailyVolumeMap.get(date) || 0,
                trainingTime: dailyTimeMap.get(date) || 0,
                vo2max: dailyVO2Map.get(date)?.vo2max,
                ctl: fitnessEntry?.ctl,
                atl: fitnessEntry?.atl,
                tsb: fitnessEntry?.tsb,
            };
        });

        // 7-calendar-day rolling sums (weekly km / weekly minutes / VO2 average).
        // Window by date distance, not array index, so it stays correct even if a
        // day is ever missing from combinedDataRaw.
        const combinedData = combinedDataRaw.map((d, index) => {
            let volSum = 0, timeSum = 0, vo2Sum = 0, vo2Count = 0;
            const endTime = new Date(`${d.date}T00:00:00Z`).getTime();

            for (let i = index; i >= 0; i--) {
                const pointTime = new Date(`${combinedDataRaw[i].date}T00:00:00Z`).getTime();
                if (endTime - pointTime > 6 * MS_PER_DAY) break; // 7 calendar days incl. today
                volSum += combinedDataRaw[i].volume;
                timeSum += combinedDataRaw[i].trainingTime;
                const v = combinedDataRaw[i].vo2max;
                if (v !== undefined) {
                    vo2Sum += v;
                    vo2Count++;
                }
            }

            return {
                ...d,
                vo2maxRolling: vo2Count > 0 ? Math.round(vo2Sum / vo2Count * 10) / 10 : undefined,
                volumeRolling: Math.round(volSum * 10) / 10,
                trainingTimeRolling: Math.round(timeSum)
            };
        }).filter(point => !historyData?.rangeStart || point.date >= historyData.rangeStart);

        return {
            runalyzeMetrics: {
                effectiveVO2max,
                vdot,
                rawVO2max: statsData?.rawVO2max || 0,
                vdotCorrectionFactor: statsData?.vdotCorrectionFactor || 1.0,
                shape: shapeFromServer.shape,
                mileageScore: shapeFromServer.mileageScore,
                longRunScore: shapeFromServer.longRunScore,
                crossTrainingScore: shapeFromServer.crossTrainingScore || 0,
                details: shapeFromServer.details || {},
                optimalTime: times.optimal,
                predictedTime: times.predicted,
                calibrationFactor
            },
            vo2TrendData,
            shapeTrendData,
            fitnessData,
            combinedData,
            trainingPaces,
        };
    }, [activitiesData, goalsData, statsData, historyData, userData]);
}
