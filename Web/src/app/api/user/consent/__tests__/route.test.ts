/**
 * @jest-environment node
 *
 * Regression tests for p3: HEALTH_DATA_WITHDRAWN_INCOMPLETE_CASCADE in the
 * web consent route. Withdrawing HEALTH_DATA consent must delete the user's
 * rows in EVERY userId-scoped health store (the original cascade missed the
 * six health models added outside the original set) and disable tracking;
 * granting must not delete anything.
 */
import { POST } from '../route';

/** Every health store the withdrawal cascade must cover, derived from
 *  prisma/schema.prisma. */
const EXPECTED_HEALTH_TABLES = [
    'activity',
    'activityFeedChange',
    'activityFeedClock',
    'mobileActivityReceipt',
    'dailyFitness',
    'dailyHealthLog',
    'supplementLog',
    'supplementStack',
    'supplement',
    'nutritionLog',
    'bodyMeasurement',
    'fastingSession',
    'healthInsight',
    'dailyReadinessRecord',
    'readinessBaseline',
    'adaptedWorkout',
    'weeklyReconciliationRecord',
    'savedMeal',
    'foodFavorite',
    'userNutritionTarget',
    'foodItem',
    'calendarStatusTag',
    'stravaWebhookJob',
    'aiPlanAnalysis',
];

jest.mock('@/lib/db', () => {
    const deleteManyCalls: Array<{ table: string; where: unknown }> = [];
    const userUpdates: Array<{ where: unknown; data: unknown }> = [];
    // Ordered trace of the statements the route builds.
    const log: string[] = [];

    const recorder = (table: string) => ({
        deleteMany: async (args: { where: unknown }) => {
            log.push(`delete:${table}`);
            deleteManyCalls.push({ table, where: args.where });
            return { count: 1 };
        },
    });

    const prisma: any = {
        __deleteManyCalls: deleteManyCalls,
        __userUpdates: userUpdates,
        __log: log,
        __reset() {
            deleteManyCalls.length = 0;
            userUpdates.length = 0;
            log.length = 0;
        },
        // Advisory locks arrive as (strings, key) tagged-template calls. Not
        // async: the returned promise is tagged so a test can place the lock
        // inside the transaction's operation array.
        $executeRaw: (_strings: unknown, key: string) => {
            log.push(`lock:${key}`);
            const lock = Promise.resolve(1) as Promise<number> & { key?: string };
            lock.key = key;
            return lock;
        },
        userConsent: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
                log.push('consent.create');
                return {
                    id: 'consent-1',
                    ...data,
                };
            },
        },
        user: {
            update: async (args: { where: unknown; data: unknown }) => {
                log.push('user.update');
                userUpdates.push(args);
                return { id: 'user-1' };
            },
        },
        // every health model the cascade can touch
        activity: recorder('activity'),
        activityFeedChange: recorder('activityFeedChange'),
        activityFeedClock: recorder('activityFeedClock'),
        mobileActivityReceipt: recorder('mobileActivityReceipt'),
        dailyFitness: recorder('dailyFitness'),
        dailyHealthLog: recorder('dailyHealthLog'),
        supplementLog: recorder('supplementLog'),
        supplementStack: recorder('supplementStack'),
        supplement: recorder('supplement'),
        nutritionLog: recorder('nutritionLog'),
        bodyMeasurement: recorder('bodyMeasurement'),
        fastingSession: recorder('fastingSession'),
        healthInsight: recorder('healthInsight'),
        dailyReadinessRecord: recorder('dailyReadinessRecord'),
        readinessBaseline: recorder('readinessBaseline'),
        adaptedWorkout: recorder('adaptedWorkout'),
        weeklyReconciliationRecord: recorder('weeklyReconciliationRecord'),
        savedMeal: recorder('savedMeal'),
        foodFavorite: recorder('foodFavorite'),
        userNutritionTarget: recorder('userNutritionTarget'),
        foodItem: recorder('foodItem'),
        calendarStatusTag: recorder('calendarStatusTag'),
        stravaWebhookJob: recorder('stravaWebhookJob'),
        aiPlanAnalysis: recorder('aiPlanAnalysis'),
        // Like Prisma's batch transaction, operations run in array order.
        $transaction: jest.fn(async (operations: Array<Promise<unknown>>) => {
            const results: unknown[] = [];
            for (const operation of operations) results.push(await operation);
            return results;
        }),
    };
    return { prisma };
});

jest.mock('@/auth', () => ({
    auth: jest.fn(async () => ({ user: { id: 'user-1' } })),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(async () => ({ allowed: true })),
    getClientIdentifier: jest.fn(() => 'test-client'),
    RATE_LIMITS: { general: { limit: 60, windowSeconds: 60, prefix: 'general' } },
    rateLimitHeaders: jest.fn(() => ({})),
}));

import { prisma } from '@/lib/db';

const ENGINE = prisma as any;

function buildRequest(payload: unknown): Request {
    return new Request('http://localhost/api/user/consent', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.9',
            'user-agent': 'jest',
        },
        body: JSON.stringify(payload),
    });
}

describe('POST /api/user/consent HEALTH_DATA withdrawal cascade', () => {
    it('does not apply a policy prompt from an earlier account after another tab signs in', async () => {
        const response = await POST(buildRequest({
            expectedUserId: 'earlier-user', consentType: 'HEALTH_DATA', action: 'GRANTED',
        }));
        expect(response.status).toBe(409);
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        ENGINE.__reset();
    });

    it('deletes every health store and disables tracking on withdrawal', async () => {
        const res = await POST(buildRequest({ consents: [{ consentType: 'HEALTH_DATA', action: 'WITHDRAWN' }] }));

        expect(res.status).toBe(200);

        const deletedTables = ENGINE.__deleteManyCalls.map((call: any) => call.table).sort();
        expect(deletedTables).toEqual([...EXPECTED_HEALTH_TABLES].sort());

        // every delete is scoped to the withdrawing user
        for (const call of ENGINE.__deleteManyCalls) {
            const where = call.where as Record<string, unknown>;
            const userId =
                where.userId ??
                (where.supplement as Record<string, unknown> | undefined)?.userId ??
                (where.goal as Record<string, unknown> | undefined)?.userId;
            expect(userId).toBe('user-1');
        }

        expect(ENGINE.__userUpdates).toHaveLength(1);
        expect(ENGINE.__userUpdates[0]).toEqual({
            where: { id: 'user-1' },
            data: expect.objectContaining({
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
                vdotReferenceRaceDate: null,
                vdotReferenceRaceTime: null,
                vdotReferenceRaceType: null,
            }),
        });
    });

    it('covers the six health models the original cascade missed', async () => {
        await POST(buildRequest({ consentType: 'HEALTH_DATA', action: 'WITHDRAWN' }));

        const missedByOriginal = [
            'bodyMeasurement',
            'fastingSession',
            'healthInsight',
            'dailyReadinessRecord',
            'readinessBaseline',
            'adaptedWorkout',
        ];
        const deleted = ENGINE.__deleteManyCalls.map((call: any) => call.table);
        for (const table of missedByOriginal) {
            expect(deleted).toContain(table);
        }
    });

    it('does not delete anything when HEALTH_DATA is granted', async () => {
        const res = await POST(buildRequest({ consents: [{ consentType: 'HEALTH_DATA', action: 'GRANTED' }] }));

        expect(res.status).toBe(200);
        expect(ENGINE.__deleteManyCalls).toHaveLength(0);
        expect(ENGINE.__userUpdates).toHaveLength(0);
    });

    it('does not run the health cascade for unrelated consent types', async () => {
        const res = await POST(buildRequest({ consents: [{ consentType: 'TERMS', action: 'WITHDRAWN' }] }));

        expect(res.status).toBe(200);
        expect(ENGINE.__deleteManyCalls).toHaveLength(0);
    });

    // The per-user lock health-data intake takes before it re-reads consent
    // (lib/readiness/write.ts): an intake either finishes before these deletes
    // or refuses its write after them.
    const HEALTH_DATA_LOCK = 'lock:["health-data","user-1"]';

    it('takes the health-data lock shared with intake before recording the withdrawal or deleting anything', async () => {
        await POST(buildRequest({ consentType: 'HEALTH_DATA', action: 'WITHDRAWN' }));

        // First operation of the withdrawal transaction, ahead of every statement.
        const [operations] = (ENGINE.$transaction as jest.Mock).mock.calls[0] as [Array<{ key?: string }>];
        expect(operations[0].key).toBe('["health-data","user-1"]');

        const log: string[] = ENGINE.__log;
        expect(log[0]).toBe(HEALTH_DATA_LOCK);
        expect(log.indexOf(HEALTH_DATA_LOCK)).toBeLessThan(log.indexOf('consent.create'));
        expect(log.indexOf('consent.create')).toBeLessThan(log.indexOf('delete:dailyReadinessRecord'));
        expect(log.indexOf('consent.create')).toBeLessThan(log.indexOf('delete:dailyHealthLog'));
        expect(log[log.length - 1]).toBe('user.update');
    });

    it('takes the health-data lock for HEALTH_DATA grants as well to serialize transitions', async () => {
        const res = await POST(buildRequest({ consents: [{ consentType: 'HEALTH_DATA', action: 'GRANTED' }] }));

        expect(res.status).toBe(200);
        expect(ENGINE.__log[0]).toBe(HEALTH_DATA_LOCK);
    });

    it('takes no health-data lock for non-HEALTH_DATA consent updates', async () => {
        await POST(buildRequest({ consents: [{ consentType: 'TERMS', action: 'WITHDRAWN' }] }));

        expect(ENGINE.__log).not.toContain(HEALTH_DATA_LOCK);
    });

    it('rejects duplicate consent types in a single batch', async () => {
        const res = await POST(buildRequest({
            consents: [
                { consentType: 'HEALTH_DATA', action: 'GRANTED' },
                { consentType: 'HEALTH_DATA', action: 'WITHDRAWN' },
            ],
        }));

        expect(res.status).toBe(400);
        expect(ENGINE.$transaction).not.toHaveBeenCalled();
    });
});
