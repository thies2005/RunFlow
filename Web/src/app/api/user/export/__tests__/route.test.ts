/** @jest-environment node */
import { prisma } from '@/lib/db';
import { validateArchiveManifest } from '@/lib/export/archive';
import { GET } from '../route';

jest.mock('@/auth', () => ({
    auth: jest.fn(async () => ({ user: { id: 'user-1' } })),
}));
jest.mock('@/lib/db', () => ({
    prisma: { user: { findUnique: jest.fn() } },
}));
jest.mock('@/lib/rateLimit', () => ({
    checkRateLimitAsync: jest.fn(async () => ({ allowed: true })),
}));

it('downloads a v2 archive with the original payload, accurate counts, and credential fields stripped', async () => {
    jest.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'user-1',
        passwordHash: 'fixture-secret',
        stravaId: BigInt(42),
        uiPreferences: { theme: 'dark', nested: { refreshToken: 'fixture-secret', apiKeyHash: 'fixture-secret' } },
        goals: [{ name: 'Race', workouts: [{ description: 'Easy', secret: 'fixture-secret' }] }],
        activities: [{ name: 'Run', accessToken: 'fixture-secret' }, { name: 'Ride' }],
        dailyHealthLogs: [],
        dailyReadinessRecords: [{ date: new Date('2026-12-01T00:00:00.000Z') }],
        consents: [{ action: 'GRANTED', tokenHash: 'fixture-secret' }],
        apiKey: [{ name: 'Laptop', keyPrefix: 'prefix' }],
    } as unknown as NonNullable<Awaited<ReturnType<typeof prisma.user.findUnique>>>);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="runflow-data-export-/);
    expect(res.headers.get('Cache-Control')).toContain('no-store');

    const body = await res.text();
    const archive = JSON.parse(body);
    expect(archive.manifest.schemaVersion).toBe(2);
    expect(archive.manifest.recordCounts).toEqual({
        profile: 1, uiPreferences: 1, goals: 1, workouts: 1, activities: 2,
        dailyHealthLogs: 0, readinessRecords: 1, consents: 1, apiKeyMetadata: 1,
    });
    expect(archive.goals).toEqual([{ name: 'Race', workouts: [{ description: 'Easy' }] }]);
    expect(archive.stravaId).toBe('42');
    expect(archive.apiKey).toEqual([{ name: 'Laptop', keyPrefix: 'prefix' }]);
    expect(body).not.toMatch(/"(passwordHash|refreshToken|apiKeyHash|accessToken|secret|tokenHash)"|fixture-secret/);
    expect(validateArchiveManifest(archive)).toBe(true);
});
