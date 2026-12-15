/**
 * @jest-environment node
 */

jest.mock('@/lib/db', () => ({
    prisma: {
        activity: {
            findFirst: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        account: {
            findFirst: jest.fn(),
        },
    },
}));

jest.mock('@/lib/redis', () => ({
    invalidateUserDashboardCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/logging/logger', () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    },
}));

jest.mock('../oauth', () => ({
    refreshStravaToken: jest.fn(),
}));

import { prisma } from '@/lib/db';
import { refreshStravaToken } from '../oauth';
import { buildActivityGpx } from '../gpx';
import { hasStravaWriteScope, StravaUploadError, uploadActivityToStrava } from '../upload';

describe('Strava GPX builder & upload service', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        jest.clearAllMocks();
        global.fetch = jest.fn();
    });

    afterAll(() => {
        global.fetch = originalFetch;
    });

    it('builds valid GPX 1.1 with XML escaping and HR/cadence extensions', () => {
        const gpx = buildActivityGpx({
            name: 'Morning <Tempo> & Run',
            type: 'RUN',
            startDate: new Date('2026-12-14T08:00:00.000Z'),
            movingTime: 1200,
            description: 'Smooth & steady',
            streams: {
                latlng: [
                    [46.7712, 23.6236],
                    [46.772, 23.6245],
                ],
                time: [0, 60],
                altitude: [340.5, 345.0],
                heartrate: [145, 160],
                cadence: [88, 90],
            },
        });

        expect(gpx).not.toBeNull();
        expect(gpx).toContain('<name>Morning &lt;Tempo&gt; &amp; Run</name>');
        expect(gpx).toContain('<desc>Smooth &amp; steady</desc>');
        expect(gpx).toContain('<trkpt lat="46.771200" lon="23.623600">');
        expect(gpx).toContain('<gpxtpx:hr>145</gpxtpx:hr>');
        expect(gpx).toContain('<gpxtpx:cad>88</gpxtpx:cad>');
    });

    it('checks activity:write token in comma or space delimited scopes', () => {
        expect(hasStravaWriteScope('read,activity:read_all,activity:write,profile:read_all')).toBe(true);
        expect(hasStravaWriteScope('read activity:write')).toBe(true);
        expect(hasStravaWriteScope('read,activity:read_all,profile:read_all')).toBe(false);
        expect(hasStravaWriteScope(null)).toBe(false);
    });

    it('blocks re-uploading Strava, Health Connect, and Intervals.icu echo activities', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'act-hc',
            name: 'Watch Run',
            type: 'RUN',
            source: 'HEALTH_CONNECT',
            stravaId: null,
            startDate: new Date('2026-12-14T08:00:00.000Z'),
            distance: 5000,
            movingTime: 1500,
            elapsedTime: 1500,
            description: null,
            streams: null,
        });

        await expect(uploadActivityToStrava('u1', 'act-hc')).rejects.toMatchObject({
            code: 'EXTERNAL_SOURCE_BLOCKED',
            httpStatus: 400,
        });
    });

    it('rejects upload with STRAVA_WRITE_SCOPE_REQUIRED when account lacks activity:write', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'act-1',
            name: 'Local Run',
            type: 'RUN',
            source: 'MANUAL',
            stravaId: BigInt(-1),
            startDate: new Date('2026-12-14T08:00:00.000Z'),
            distance: 5000,
            movingTime: 1500,
            elapsedTime: 1500,
            description: null,
            streams: null,
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'acc-1',
            scope: 'read,activity:read_all,profile:read_all',
        });

        await expect(uploadActivityToStrava('u1', 'act-1')).rejects.toMatchObject({
            code: 'STRAVA_WRITE_SCOPE_REQUIRED',
            httpStatus: 403,
        });
    });

    it('uploads GPX, polls until activity_id is ready, and persists stravaId', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'act-gps',
            name: 'Cluj 5K',
            type: 'RUN',
            source: 'MANUAL',
            stravaId: BigInt(-1),
            startDate: new Date('2026-12-14T08:00:00.000Z'),
            distance: 5000,
            movingTime: 1400,
            elapsedTime: 1420,
            description: 'Recorded in RunFlow',
            streams: {
                latlng: [
                    [46.7712, 23.6236],
                    [46.772, 23.6245],
                ],
                time: [0, 30],
            },
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'acc-1',
            scope: 'read,activity:read_all,activity:write,profile:read_all',
        });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('strava-access-token');

        (global.fetch as jest.Mock)
            .mockResolvedValueOnce({
                ok: true,
                status: 201,
                headers: new Headers(),
                json: async () => ({ id: 9001, activity_id: null, status: 'Your activity is still being processed.' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ({ id: 9001, activity_id: 123456789, error: null }),
            });

        const result = await uploadActivityToStrava('u1', 'act-gps', { pollDelayMs: 0 });

        expect(result).toEqual({
            status: 'uploaded',
            stravaId: '123456789',
            uploadId: 9001,
            usedGpx: true,
        });
        const form = (global.fetch as jest.Mock).mock.calls[0][1].body as FormData;
        expect(form.has('description')).toBe(false);
        expect(await (form.get('file') as Blob).text()).not.toContain('Recorded in RunFlow');
        expect(prisma.activity.update).toHaveBeenCalledWith({
            where: { id: 'act-gps', userId: 'u1', stravaUpload: '9001' },
            data: { stravaId: BigInt('123456789'), stravaUpload: null },
        });
    });

    it('falls back to POST /api/v3/activities when activity has no GPS stream', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'act-gym',
            name: 'Strength Session',
            type: 'WORKOUT',
            source: 'MANUAL',
            stravaId: BigInt(-1),
            startDate: new Date('2026-12-14T08:00:00.000Z'),
            distance: 0,
            movingTime: 2400,
            elapsedTime: 2400,
            description: null,
            streams: null,
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'acc-1',
            scope: 'read,activity:read_all,activity:write,profile:read_all',
        });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('strava-access-token');
        (global.fetch as jest.Mock).mockResolvedValueOnce({
            ok: true,
            status: 201,
            headers: new Headers(),
            json: async () => ({ id: 555666777 }),
        });

        const result = await uploadActivityToStrava('u1', 'act-gym', { pollDelayMs: 0 });

        expect(result).toEqual({
            status: 'uploaded',
            stravaId: '555666777',
            usedGpx: false,
        });
        expect(global.fetch).toHaveBeenCalledWith(
            'https://www.strava.com/api/v3/activities',
            expect.objectContaining({ method: 'POST' }),
        );
        expect(StravaUploadError).toBeDefined();
    });

    it('resumes pending uploads without sending another file', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'run', source: 'RUNFLOW', stravaId: null, stravaUpload: '42',
            type: 'RUN', name: 'Test', startDate: new Date(), movingTime: 30, elapsedTime: 30,
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({ scope: 'activity:write' });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('token');
        (global.fetch as jest.Mock).mockResolvedValueOnce(new Response(JSON.stringify({ activity_id: 123 })));
        await expect(uploadActivityToStrava('u1', 'run', { pollDelayMs: 0 })).resolves.toMatchObject({ stravaId: '123' });
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch).toHaveBeenCalledWith('https://www.strava.com/api/v3/uploads/42', expect.objectContaining({ method: 'GET' }));
    });

    it('does not automatically replay a manual submission after a lost response', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'run', source: 'RUNFLOW', stravaId: null, type: 'RUN', name: 'Test',
            startDate: new Date(), movingTime: 30, elapsedTime: 30, stravaUpload: 'manual:1:unknown',
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({ scope: 'activity:write' });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('token');
        await expect(uploadActivityToStrava('u1', 'run', { automatic: true }))
            .rejects.toMatchObject({ code: 'UPLOAD_IN_PROGRESS' });
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('does not make a second POST when another request wins the reservation', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'run', source: 'RUNFLOW', stravaId: null, type: 'RUN', name: 'Test',
            startDate: new Date(), movingTime: 30, elapsedTime: 30,
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({ scope: 'activity:write' });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('token');
        (prisma.activity.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
        await expect(uploadActivityToStrava('u1', 'run')).rejects.toMatchObject({ code: 'UPLOAD_IN_PROGRESS' });
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('uses manual POST /api/v3/activities for short/stationary GPS recordings (< 10m)', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'act-short-gps',
            name: 'Short Test Run',
            type: 'RUN',
            source: 'RUNFLOW',
            stravaId: null,
            startDate: new Date('2026-12-14T08:00:00.000Z'),
            distance: 4,
            movingTime: 8,
            elapsedTime: 8,
            streams: {
                latlng: [
                    [46.7712, 23.6236],
                    [46.77121, 23.62361],
                ],
                time: [0, 8],
            },
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'acc-1',
            scope: 'read,activity:read_all,activity:write,profile:read_all',
        });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('strava-access-token');
        (global.fetch as jest.Mock).mockResolvedValueOnce({
            ok: true,
            status: 201,
            headers: new Headers(),
            json: async () => ({ id: 777888999 }),
        });

        const result = await uploadActivityToStrava('u1', 'act-short-gps', { pollDelayMs: 0 });

        expect(result).toEqual({
            status: 'uploaded',
            stravaId: '777888999',
            usedGpx: false,
        });
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch).toHaveBeenCalledWith(
            'https://www.strava.com/api/v3/activities',
            expect.objectContaining({ method: 'POST' }),
        );
    });

    it('falls back to manual POST /api/v3/activities when Strava rejects GPX as empty', async () => {
        (prisma.activity.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'act-empty-gpx',
            name: 'Indoor Drift Run',
            type: 'RUN',
            source: 'RUNFLOW',
            stravaId: null,
            startDate: new Date('2026-12-14T08:00:00.000Z'),
            distance: 25,
            movingTime: 15,
            elapsedTime: 15,
            streams: {
                latlng: [
                    [46.7712, 23.6236],
                    [46.7714, 23.6238],
                ],
                time: [0, 15],
            },
        });
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'acc-1',
            scope: 'read,activity:read_all,activity:write,profile:read_all',
        });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('strava-access-token');
        (global.fetch as jest.Mock)
            .mockResolvedValueOnce({
                ok: true,
                status: 201,
                headers: new Headers(),
                json: async () => ({ id: 9002, activity_id: null }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ({ id: 9002, activity_id: null, error: 'The file is empty' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 201,
                headers: new Headers(),
                json: async () => ({ id: 888999000 }),
            });

        const result = await uploadActivityToStrava('u1', 'act-empty-gpx', { pollDelayMs: 0 });

        expect(result).toEqual({
            status: 'uploaded',
            stravaId: '888999000',
            usedGpx: false,
        });
        expect(global.fetch).toHaveBeenLastCalledWith(
            'https://www.strava.com/api/v3/activities',
            expect.objectContaining({ method: 'POST' }),
        );
    });

    it.each([
        ['P2025', true], ['P2002', true], ['P2002', false], ['P2025', false],
    ])('handles %s on upload completion with same-row match %s', async (code, sameRow) => {
        (prisma.activity.findFirst as jest.Mock)
            .mockResolvedValueOnce({
                id: 'act-race',
                name: 'Race Condition Run',
                type: 'RUN',
                source: 'RUNFLOW',
                stravaId: null,
                stravaUpload: '7777',
                startDate: new Date('2026-12-14T08:00:00.000Z'),
                timezone: 'Europe/Bucharest',
                distance: 5000,
                movingTime: 1400,
                elapsedTime: 1400,
                streams: null,
            })
            .mockResolvedValueOnce(sameRow ? { id: 'act-race' } : null);
        (prisma.account.findFirst as jest.Mock).mockResolvedValueOnce({
            id: 'acc-1',
            scope: 'read,activity:read_all,activity:write,profile:read_all',
        });
        (refreshStravaToken as jest.Mock).mockResolvedValueOnce('strava-access-token');
        (global.fetch as jest.Mock).mockResolvedValueOnce({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ id: 7777, activity_id: 123456789 }),
        });
        (prisma.activity.update as jest.Mock).mockRejectedValueOnce({ code });

        const completion = uploadActivityToStrava('u1', 'act-race', { pollDelayMs: 0 });
        if (!sameRow) {
            await expect(completion).rejects.toMatchObject({
                code: code === 'P2002' ? 'ALREADY_ON_STRAVA' : 'STRAVA_UPLOAD_FAILED',
            });
            return;
        }
        const result = await completion;
        expect(prisma.activity.findFirst).toHaveBeenLastCalledWith({
            where: { id: 'act-race', userId: 'u1', stravaId: 123456789n },
            select: { id: true },
        });
        expect(result).toEqual({
            status: 'uploaded',
            stravaId: '123456789',
            uploadId: 7777,
            usedGpx: true,
        });
    });
});
