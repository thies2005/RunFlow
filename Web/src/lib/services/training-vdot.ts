import { lockHealthDataUser } from '@/lib/readiness/write';
import { healthDataConsentWithdrawn, HealthDataWithdrawnError } from '@/lib/health/consent-gate';
import { prisma } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { DAY_MS } from '@/lib/constants';
import { BEST_EFFORT_VDOT_LOOKBACK_DAYS, BEST_EFFORT_VDOT_MIN_DISTANCE_M } from '@/lib/metrics/effectiveVdot';
import { resolveTrainingVdot, trainingVdotFields, type TrainingVdotSettings } from '@/lib/metrics/trainingVdot';

function effortFilter(asOf: Date) {
    return {
        type: 'RUN' as const, distance: { gte: BEST_EFFORT_VDOT_MIN_DISTANCE_M },
        startDate: { gt: new Date(asOf.getTime() - BEST_EFFORT_VDOT_LOOKBACK_DAYS * DAY_MS), lte: asOf },
    };
}

const effortFields = { startDate: true, distance: true, movingTime: true, type: true } as const;

export function trainingRuns(userId: string, db: Prisma.TransactionClient, asOf: Date) {
    return db.activity.findMany({ where: { userId, ...effortFilter(asOf) }, select: effortFields });
}

/** Fetch once per import batch for the running threshold used by rTSS. */
export function trainingProfileFields() {
    return {
        ...trainingVdotFields,
        activities: { where: effortFilter(new Date()), select: effortFields },
        goals: {
            where: { isActive: true, deletedAt: null },
            orderBy: { raceDate: 'asc' as const },
            select: { currentVdot: true }, take: 1,
        },
    };
}

/** Always load the full pace window, independently of any report range or page limit. */
export async function loadTrainingVdot(
    userId: string,
    db: Prisma.TransactionClient = prisma,
    settings?: TrainingVdotSettings,
) {
    const asOf = new Date();
    const [user, goal, runs] = await Promise.all([
        settings ?? db.user.findUnique({ where: { id: userId }, select: trainingVdotFields }),
        db.goal.findFirst({
            where: { userId, isActive: true, deletedAt: null },
            orderBy: { raceDate: 'asc' },
            select: { id: true, currentVdot: true },
        }),
        trainingRuns(userId, db, asOf),
    ]);
    const currentVdot = goal?.currentVdot ?? null;
    return {
        goal,
        training: resolveTrainingVdot(runs, user, currentVdot, asOf),
    };
}

/** Serialize VDOT edits with consent withdrawals and roll profile and plan back together. */
export function withVdotWrite<T>(userId: string, write: (_tx: Prisma.TransactionClient) => Promise<T>) {
    return prisma.$transaction(async tx => {
        await lockHealthDataUser(tx, userId);
        if (await healthDataConsentWithdrawn(userId, tx)) throw new HealthDataWithdrawnError();
        return write(tx);
    }, { timeout: 30_000 });
}
