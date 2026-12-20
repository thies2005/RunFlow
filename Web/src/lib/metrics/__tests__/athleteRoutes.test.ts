/** @jest-environment node */
import { prisma } from '@/lib/db';
import { GET as projection } from '@/app/api/plan-advanced/[goalId]/planned-fitness/route';
import { GET as history } from '@/app/api/analytics/history/route';
import { getCyclingAnalytics } from '../cyclingAnalytics';

jest.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'a' } }) }));
jest.mock('@/lib/mobile/auth', () => ({ getAuthenticatedUser: async () => ({ id: 'a' }) }));
jest.mock('@/lib/metrics/fitnessCache', () => ({ ensureFitnessCacheUpToDate: jest.fn() }));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: async () => ({ allowed: true }), getClientIdentifier: jest.fn(), RATE_LIMITS: {},
}));
jest.mock('@/lib/api/apiResponse', () => ({ cachedResponse: (x: unknown) => Response.json(x) }));
jest.mock('@/lib/db', () => ({ prisma: {
    goal: { findFirst: jest.fn() }, workout: { findMany: jest.fn() }, user: { findUnique: jest.fn() },
    dailyFitness: { findFirst: jest.fn(), findMany: jest.fn() }, activity: { findMany: jest.fn() },
} }));

const now = Date.parse('2026-03-10T12:00Z');
const at = (daysAgo: number) => new Date(now - daysAgo * 86400000);
const request = new Request('http://localhost/metrics?range=4_WEEKS');

beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
    jest.clearAllMocks();
    (prisma.goal.findFirst as jest.Mock).mockResolvedValue({ raceDate: at(-2), marathonShapeFactor: 0.5 });
    (prisma.dailyFitness.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.dailyFitness.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ hrMax: 200, effectiveVo2maxCorrectionFactor: 1.1, ftpWatts: 200 });
});
afterEach(() => { jest.useRealTimers(); });

async function project() {
    const response = await projection(request, { params: Promise.resolve({ goalId: 'goal' }) });
    expect(response.status).toBe(200);
    return response.json();
}

it('uses the preceding combined close with gap decay, includes both manual estimates, excludes linked duplicates and steps to race day', async () => {
    const completed = { isCompleted: true, scheduledDate: at(1), sport: 'BIKE', plannedTss: 40 };
    (prisma.workout.findMany as jest.Mock).mockResolvedValue([completed, { ...completed, plannedTss: 20 },
        { ...completed, linkedActivityId: 'ride' }, { ...completed, isCompleted: false, scheduledDate: at(0) }]);
    (prisma.dailyFitness.findFirst as jest.Mock).mockResolvedValue({
        date: new Date('2026-03-06'), ctl: 30, atl: 30, ctlBike: 10, atlBike: 10,
    });
    // 30 TSS on the bike plus 20 from swimming. Only the combined close contains both.
    const close = 30 * Math.exp(-3 / 7) + 50 * (1 - Math.exp(-1 / 7));
    (prisma.dailyFitness.findMany as jest.Mock).mockResolvedValue([
        { date: new Date('2026-03-09'), bikeTss: 30, atl: close },
        { date: new Date('2026-03-10'), atl: close * Math.exp(-1 / 7) },
    ]);
    const result = await project();
    expect(result.curve.map((p: { actualTss: number }) => p.actualTss)).toEqual([110, 0, 0, 0]);
    const atl = 30 * Math.exp(-6 / 7) + 40 * (1 - Math.exp(-1 / 7)) * Math.exp(-2 / 7) + 110 * (1 - Math.exp(-1 / 7)) * Math.exp(-3 / 7);
    expect(result.curve[3]).toMatchObject({ date: '2026-03-12', plannedAtl: Math.round(atl * 10) / 10 });
    expect(prisma.dailyFitness.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId: 'a', date: { lt: new Date('2026-03-09') } },
    }));
    expect((prisma.dailyFitness.findMany as jest.Mock).mock.calls[0][0].where.date.gte).toEqual(new Date('2026-03-09'));
});

it('does not seed from future history or backfill missed workouts', async () => {
    (prisma.workout.findMany as jest.Mock).mockResolvedValue([
        { scheduledDate: at(2), scheduledDateLocal: new Date('2026-03-07'), plannedTss: 100 },
        { scheduledDate: at(-1), plannedTss: 100 },
    ]);
    const result = await project();
    expect(prisma.dailyFitness.findFirst).toHaveBeenCalledTimes(1);
    expect(result.curve[0]).toMatchObject({ date: '2026-03-07', plannedCtl: 0 });
    expect(result.curve[4]).toMatchObject({ date: '2026-03-11', plannedCtl: 2.4 });
});

it('anchors weekly HR trends to each week and applies aerobic calibration only', async () => {
    const run = { type: 'RUN', distance: 5000, movingTime: 1500, hasHeartrate: true, averageHr: 180, estimatedVdot: 42.1 };
    (prisma.activity.findMany as jest.Mock).mockResolvedValue([{ ...run, startDate: at(0) }, { ...run, startDate: at(190) }]);
    const result = await (await history(request)).json();
    expect(result.vo2Trend[0]).toEqual({ week: at(77).toISOString().slice(0, 10), vo2: 46.3 });
    expect(result.vdotTrend[0].vdot).toBe(46.3);
    expect(result.totals).toEqual({ activities: 1, distance: 5, averagePace: 300 });
    expect((prisma.activity.findMany as jest.Mock).mock.calls[0][0].where.startDate).toEqual({ gte: at(259), lte: at(0) });
});

it('matches a no-stream ride at the upper Z2 endpoint to the displayed zone', async () => {
    (prisma.activity.findMany as jest.Mock).mockResolvedValue([
        { id: 'ride', startDate: at(1), movingTime: 600, distance: 4000, averageWatts: 150 },
    ]);
    const data = await getCyclingAnalytics('a', '42d');
    expect(data.zoneDistributionSec).toEqual([0, 600, 0, 0, 0, 0, 0]);
});

it('replays the original projection in the editor and applies an unsaved change once', async () => {
    const { projectEditedSchedule } = await import('../plannedTss');
    const workout = { workoutType: 'RIDE', scheduledDate: at(-1), plannedTss: 150 };
    (prisma.workout.findMany as jest.Mock).mockResolvedValue([workout]);
    const history = await project();
    const points = projectEditedSchedule([workout], history, at(-2));
    expect(points[0].plannedAtl).toBe(20);
    expect(points[1].plannedAtl).toBe(history.curve[1].plannedAtl);
    expect(projectEditedSchedule([{ ...workout, plannedTss: 75 }], history, at(-2))[0].plannedAtl).toBe(10);
});

it.each([0, 20])('includes outstanding work on an open day with %i recorded TSS in both projections', async recorded => {
    const { projectEditedSchedule, estimateProjectionTss } = await import('../plannedTss');
    const workout = { workoutType: 'RIDE' as const, sport: 'BIKE' as const, scheduledDate: at(0), targetPowerWatts: 200, targetDuration: 3600 };
    expect(estimateProjectionTss({ ...workout, targetPowerWatts: null, targetFtpPercent: 100 })).toBe(100);
    (prisma.workout.findMany as jest.Mock).mockResolvedValue([workout]);
    (prisma.dailyFitness.findMany as jest.Mock).mockResolvedValue([{ date: at(0), atl: recorded * (1 - Math.exp(-1 / 7)) }]);
    const history = await project();
    const expected = Math.round((100 + recorded) * (1 - Math.exp(-1 / 7)) * 10) / 10;
    for (const curve of [history.curve, projectEditedSchedule([workout], history)]) {
        expect(curve[0]).toMatchObject({ actualTss: recorded, plannedTss: 100, plannedAtl: expected });
    }
});

it('counts every matching run and ride from March 1, keeping February only for rolling calculations', async () => {
    jest.setSystemTime(new Date('2026-03-31T23:59Z'));
    const run = { type: 'RUN', distance: 5000, movingTime: 1500, averageHr: 140 };
    (prisma.activity.findMany as jest.Mock).mockResolvedValue([
        ...Array.from({ length: 2001 }, () => ({ ...run, startDate: new Date('2026-03-15') })),
        { type: 'RIDE', startDate: new Date('2026-03-01'), distance: 18000, movingTime: 3600 },
        { ...run, startDate: new Date('2026-02-28') },
    ]);
    const result = await (await history(new Request('http://localhost/metrics?range=1_MONTH'))).json();
    expect((prisma.activity.findMany as jest.Mock).mock.calls[0][0]).not.toHaveProperty('take');
    expect(result.rangeStart).toBe('2026-03-01');
    expect(result.summary).toEqual({ runCount: 2001, bikeCount: 1, totalActivities: 2002,
        runDistanceM: 2001 * 5000, bikeDistanceM: 18000, movingTimeSec: 2001 * 1500 + 3600 });
    expect(result.runningZones).toEqual([0, 2001 * 1500, 0, 0, 0, 0, 0]);
    expect(result.daily[0]).toMatchObject({ date: '2026-02-28', volume: 5 });
});

it('uses the same running fatigue on both sides of the visible weekly boundary', async () => {
    (prisma.activity.findMany as jest.Mock).mockResolvedValue([]);
    const series = Array.from({ length: 8 }, (_, i) => ({
        date: at(7 - i), runningTss: i === 0 ? 100 : 0, ctlRunning: 18,
        ctl: 18, atl: 12, tsb: 6, ctlBike: 0, atlBike: 0, tsbBike: 0, bikeTss: 0, trimp: 0,
    }));
    (prisma.dailyFitness.findMany as jest.Mock).mockResolvedValue(series);
    const get = async (range: string) =>
        (await (await history(new Request('http://localhost/metrics?range=' + range))).json()).fitnessTrend;
    const week = await get('1_WEEK');
    expect(week).toHaveLength(7);
    expect(week).toEqual((await get('ALL')).slice(-7));
    const expected = 100 * (1 - Math.exp(-1 / 7)) * Math.exp(-1 / 7);
    expect(week[0].atlRunning).toBeCloseTo(expected, 2);
    const cycling = await getCyclingAnalytics('a', '1w');
    expect(cycling.pmcSeries).toHaveLength(7);
    expect(cycling.pmcSeries[0].atlRunning).toBeCloseTo(expected, 1);
});
