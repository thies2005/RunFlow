/**
 * @jest-environment node
 *
 * HRV dimension on the daily readiness upsert: POST must persist hrvJson
 * (shaped { todayHrv, baselineHrv, hrvDelta, trendDirection }) through the
 * prisma upsert exactly like rhrJson, and GET must return it via
 * serializeDailyRecord.
 */
import { GET, POST } from '../route';
import { NextRequest } from 'next/server';
import { logDailyHealthTool } from '@/lib/mcp/tools/telemetry';
import { HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';

jest.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'user-1' } }) }));
import { POST as checkIn } from '@/app/api/health/readiness/daily/route';
import { biometricPatch } from '@/lib/readiness/write';

jest.mock('@/lib/db', () => {
    const state: {
        user: unknown; consent: unknown; record: unknown; upserts: unknown[];
        // Ordered trace of locks, consent reads and writes.
        log: string[];
    } = { user: null, consent: null, record: null, upserts: [], log: [] };

    let transaction = Promise.resolve();
    const prisma: any = {
        // Advisory locks arrive as (strings, key) tagged-template calls.
        $executeRaw: jest.fn(async (_strings: unknown, key: string) => {
            state.log.push(`lock:${key}`);
            return 1;
        }),
        $transaction: (write: (tx: unknown) => Promise<unknown>) => {
            const result = transaction.then(() => write(prisma));
            transaction = result.then(() => undefined, () => undefined);
            return result;
        },
        __state: state,
        user: {
            findUnique: async () => state.user,
            update: jest.fn(async () => {
                state.log.push('user.update');
                return {};
            }),
        },
        userConsent: {
            findFirst: jest.fn(async () => {
                state.log.push('consent');
                return state.consent;
            }),
        },
        dailyHealthLog: {
            upsert: jest.fn(async () => {
                state.log.push('healthLog');
                return {};
            }),
        },
        dailyReadinessRecord: {
            findUnique: async () => state.record,
            upsert: async (args: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
                state.log.push('upsert');
                state.upserts.push(args);
                const applied = Object.fromEntries(Object.entries(state.record ? args.update : args.create)
                    .filter(([, value]) => value !== undefined));
                state.record = { id: 'rec-1', createdAt: new Date(), ...state.record as object, ...applied };
                return state.record;
            },
        },
    };
    return { prisma };
});

jest.mock('@/lib/mobile/auth', () => ({
    getAuthenticatedUser: jest.fn(async () => ({ id: 'user-1', authMethod: 'jwt' })),
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(async () => ({ allowed: true })),
    getClientIdentifier: jest.fn(() => 'test-client'),
    RATE_LIMITS: { general: { limit: 60, windowSeconds: 60, prefix: 'general' } },
    rateLimitHeaders: jest.fn(() => ({})),
}));

jest.mock('@/lib/errors/handler', () => ({
    handleError: jest.fn(() => new Response(JSON.stringify({ error: 'error' }), { status: 500 })),
}));

import { prisma } from '@/lib/db';

const ENGINE = prisma as any;

function buildRecord(): Record<string, unknown> {
    return {
        id: 'rec-1',
        userId: 'user-1',
        date: new Date('2026-10-08T00:00:00.000Z'),
        compositeScore: 82,
        state: 'GOOD',
        confidence: 'high',
        componentScores: [],
        reasons: ['Sleep and HRV are trending well'],
        rhrJson: { restingHr: 48 },
        sleepJson: { durationHours: 7.5 },
        loadJson: { acuteLoad: 250 },
        subjectiveJson: { feel: 7 },
        hrvJson: { todayHrv: 62, baselineHrv: 58, hrvDelta: 4, trendDirection: 'up' },
        overrideJson: null,
        computedAt: new Date('2026-10-08T06:00:00.000Z'),
        syncedAt: new Date('2026-10-08T06:05:00.000Z'),
        maxHr: 190,
        restingHr: 48,
        createdAt: new Date('2026-10-08T06:00:00.000Z'),
        updatedAt: new Date('2026-10-08T06:05:00.000Z'),
    };
}

function consentActive() {
    // healthTrackingEnabled=false mirrors the schema default — the gate must
    // stay open for users who never touched the settings toggle.
    ENGINE.__state.user = { healthTrackingEnabled: false };
    ENGINE.__state.consent = { action: 'GRANTED' };
}

function postRequest(body: unknown, precondition: Record<string, string> = {}): NextRequest {
    return new NextRequest('http://localhost/api/mobile/v1/readiness/daily', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...precondition },
        body: JSON.stringify(body),
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    ENGINE.__state.record = null;
    ENGINE.__state.upserts.length = 0;
    ENGINE.__state.log.length = 0;
    consentActive();
});

const USER_LOCK = 'lock:["health-data","user-1"]';
const DAY_LOCK = 'lock:["readiness","user-1","2026-10-08T00:00:00.000Z"]';

/** Simulates a withdrawal committing (and cascading its deletes) while the intake waits for its lock. */
function withdrawWhileWaitingForLock() {
    ENGINE.$executeRaw.mockImplementationOnce(async (_strings: unknown, key: string) => {
        ENGINE.__state.log.push(`lock:${key}`);
        ENGINE.__state.user = { healthTrackingEnabled: false };
        ENGINE.__state.consent = { action: 'WITHDRAWN' };
        ENGINE.__state.record = null;
        return 1;
    });
}

describe('POST /api/mobile/v1/readiness/daily hrvJson', () => {
    it('persists hrvJson in both the create and update branches of the upsert', async () => {
        const hrvJson = { todayHrv: 62, baselineHrv: 58, hrvDelta: 4, trendDirection: 'up' };
        ENGINE.__state.record = buildRecord();
        const res = await POST(postRequest({ date: '2026-10-08', compositeScore: 82, state: 'GOOD', hrvJson }));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.hrvJson).toEqual(hrvJson);

        expect(ENGINE.__state.upserts).toHaveLength(1);
        const upsert = ENGINE.__state.upserts[0];
        expect(upsert.create.hrvJson).toEqual(hrvJson);
        expect(upsert.update.hrvJson).toEqual(hrvJson);
    });

    it('passes hrvJson through with the same undefined-not-defaulted semantics as rhrJson when absent', async () => {
        ENGINE.__state.record = { ...buildRecord(), hrvJson: null };
        const res = await POST(postRequest({ date: '2026-10-08', rhrJson: { restingHr: 48 } }));

        expect(res.status).toBe(200);
        const upsert = ENGINE.__state.upserts[0];
        expect('hrvJson' in upsert.create).toBe(true);
        expect(upsert.create.hrvJson).toBeUndefined();
        expect(upsert.update.hrvJson).toBeUndefined();
        expect(upsert.create.rhrJson).toEqual({ restingHr: 48 });
    });

    it('rejects the upsert while HEALTH_DATA consent is withdrawn', async () => {
        ENGINE.__state.user = { healthTrackingEnabled: false };
        ENGINE.__state.consent = { action: 'WITHDRAWN' };

        const res = await POST(postRequest({ date: '2026-10-08', hrvJson: { todayHrv: 62 } }));

        expect(res.status).toBe(400);
        expect(ENGINE.__state.upserts).toHaveLength(0);
    });
});

describe('GET /api/mobile/v1/readiness/daily hrvJson', () => {
    it('returns hrvJson from the serialized record', async () => {
        ENGINE.__state.record = buildRecord();
        const res = await GET(new NextRequest('http://localhost/api/mobile/v1/readiness/daily?date=2026-10-08'));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.date).toBe('2026-10-08');
        expect(body.hrvJson).toEqual({ todayHrv: 62, baselineHrv: 58, hrvDelta: 4, trendDirection: 'up' });
        expect(body.rhrJson).toEqual({ restingHr: 48 });
    });
});

describe('conditional readiness writes', () => {
    it('advertises the contract even when the requested day is missing', async () => {
        const response = await GET(new NextRequest('http://localhost/api/mobile/v1/readiness/daily?date=2026-10-08'));
        expect(response.headers.get('Readiness-Conditional-Writes')).toBe('1');
        expect(await response.json()).toBeNull();
    });

    it('rejects a row that was updated through the legacy POST', async () => {
        ENGINE.__state.record = buildRecord();
        const get = await GET(new NextRequest('http://localhost/api/mobile/v1/readiness/daily?date=2026-10-08'));
        const etag = get.headers.get('ETag')!;
        const web = await POST(postRequest({ date: '2026-10-08', subjectiveJson: { stressLevel: 4 } }));
        expect(web.headers.get('ETag')).not.toBe(etag);
        const stale = await POST(postRequest({ date: '2026-10-08', sleepJson: { totalDurationMinutes: 450 } }, { 'If-Match': etag }));

        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({
            code: 'READINESS_CONFLICT',
            current: { subjectiveJson: { stressLevel: 4 }, etag: web.headers.get('ETag') },
        });
        expect(ENGINE.__state.upserts).toHaveLength(1);
    });

    it('lets only the first conditional creation win', async () => {
        const [first, second] = await Promise.all([
            POST(postRequest({ date: '2026-10-08', sleepJson: { totalDurationMinutes: 450 } }, { 'If-None-Match': '*' })),
            POST(postRequest({ date: '2026-10-08', sleepJson: { totalDurationMinutes: 480 } }, { 'If-None-Match': '*' })),
        ]);
        expect(first.status).toBe(200);
        expect(second.status).toBe(409);
        expect(ENGINE.__state.upserts).toHaveLength(1);
        // One user lock and one day lock per intake.
        expect(ENGINE.$executeRaw).toHaveBeenCalledTimes(4);
    });

    it('advances the revision even when two writes use the same clock tick', async () => {
        ENGINE.__state.record = { ...buildRecord(), updatedAt: new Date(Date.now() + 60_000) };
        const before = ENGINE.__state.record.updatedAt;
        const response = await POST(postRequest({ date: '2026-10-08' }));
        expect(new Date((await response.json()).updatedAt).getTime()).toBe(before.getTime() + 1);
    });
});

describe('consent re-check under the lock', () => {
    it('takes the withdrawal-shared user lock, then the day lock, before re-reading consent and upserting', async () => {
        ENGINE.__state.record = buildRecord();

        const res = await POST(postRequest({ date: '2026-10-08', hrvJson: { todayHrv: 62 } }));

        expect(res.status).toBe(200);
        // Pre-check outside, then lock, re-check inside the transaction, then write.
        expect(ENGINE.__state.log).toEqual(['consent', USER_LOCK, DAY_LOCK, 'consent', 'upsert']);
        expect(ENGINE.userConsent.findFirst).toHaveBeenCalledTimes(2);
        for (const [query] of ENGINE.userConsent.findFirst.mock.calls) {
            expect(query).toEqual({
                where: { userId: 'user-1', consentType: 'HEALTH_DATA' },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            });
        }
    });

    it('refuses the upsert when consent is withdrawn while the intake waited for the lock', async () => {
        // The pre-check passes; the withdrawal commits before the lock is granted
        // and has already deleted the day's row.
        ENGINE.__state.record = buildRecord();
        withdrawWhileWaitingForLock();

        const res = await POST(postRequest({ date: '2026-10-08', hrvJson: { todayHrv: 62 } }));

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ error: HEALTH_DATA_WITHDRAWN_MESSAGE });
        expect(ENGINE.__state.log).toEqual(['consent', USER_LOCK, DAY_LOCK, 'consent']);
        expect(ENGINE.__state.upserts).toHaveLength(0);
    });
});

describe('MCP log_daily_health consent re-check under the lock', () => {
    it('refuses both upserts when consent is withdrawn while the tool waited for the lock', async () => {
        withdrawWhileWaitingForLock();

        await expect(logDailyHealthTool.handler(
            { date: '2026-10-08', weightKg: 70, stress: 4 },
            { userId: 'user-1' },
        )).rejects.toThrow(HEALTH_DATA_WITHDRAWN_MESSAGE);

        expect(ENGINE.__state.log).toEqual(['consent', USER_LOCK, DAY_LOCK, 'consent']);
        expect(ENGINE.dailyHealthLog.upsert).not.toHaveBeenCalled();
        expect(ENGINE.__state.upserts).toHaveLength(0);
        expect(ENGINE.user.update).not.toHaveBeenCalled();
    });

    it('writes the health log and the subjective readiness inside the same locked transaction', async () => {
        const result = await logDailyHealthTool.handler(
            { date: '2026-10-08', weightKg: 70, stress: 4 },
            { userId: 'user-1' },
        );

        expect(result).toMatchObject({ success: true, readinessSubjectiveUpdated: true });
        expect(ENGINE.__state.log).toEqual([
            'consent', USER_LOCK, DAY_LOCK, 'consent', 'healthLog', 'user.update', 'upsert',
        ]);
        expect(ENGINE.user.update).toHaveBeenCalledWith({ where: { id: 'user-1' }, data: { weight: 70 } });
        expect(ENGINE.__state.upserts[0].update.subjectiveJson).toMatchObject({ stressLevel: 4 });
    });
});

it('an MCP subjective edit invalidates the score, preserves the override and supersedes a mobile precondition', async () => {
    ENGINE.__state.record = {
        ...buildRecord(),
        overrideJson: { state: 'rest' },
        subjectiveJson: JSON.stringify({ mood: 8, note: 'keep' }),
    };
    const prior = await GET(new NextRequest('http://localhost/api/mobile/v1/readiness/daily?date=2026-10-08'));
    await logDailyHealthTool.handler({ date: '2026-10-08', stress: 4 }, { userId: 'user-1' });

    const stale = await POST(postRequest({ date: '2026-10-08', sleepJson: { totalDurationMinutes: 450 } }, {
        'If-Match': prior.headers.get('ETag')!,
    }));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
        current: {
            subjectiveJson: { mood: 8, note: 'keep', stressLevel: 4 },
            overrideJson: { state: 'rest' },
            state: 'unavailable',
            computedAt: null,
        },
    });
});

it('check-in updates aliases together, invalidates stale scores and skips repeated writes', async () => {
    ENGINE.__state.record = buildRecord();
    const body = { date: '2026-10-08', hrvMs: 44.5, restingHr: 55 };
    const first = await checkIn(postRequest(body));
    expect(await first.json()).toMatchObject({
        state: 'unavailable', computedAt: null, componentScores: {},
        hrvJson: { todayHrv: 44.5, rmssdMs: 44.5, source: 'WEB_CHECKIN' },
        rhrJson: { todayRhr: 55, restingHrBpm: 55 },
    });
    await checkIn(postRequest(body));
    expect(ENGINE.__state.upserts).toHaveLength(1);
    const clear = await checkIn(postRequest({ date: body.date, todayHrv: null }));
    expect(await clear.json()).toMatchObject({ hrvJson: { todayHrv: null, rmssdMs: null } });
});

it('Intervals only updates its own readings and skips identical imports', () => {
    for (const source of ['hc', 'manual', 'WEB_CHECKIN']) {
        expect(biometricPatch({ source, todayRhr: 54 }, 'todayRhr', 55, 'INTERVALS_ICU')).toBeUndefined();
    }
    const group = { source: 'INTERVALS_ICU', durationMinutes: 420, deepMinutes: 60 };
    expect(biometricPatch(group, 'totalDurationMinutes', 420, 'INTERVALS_ICU')).toBeUndefined();
    expect(biometricPatch(group, 'totalDurationMinutes', 430, 'INTERVALS_ICU')).toMatchObject({
        totalDurationMinutes: 430, durationMinutes: 430, deepMinutes: 60,
    });
});
