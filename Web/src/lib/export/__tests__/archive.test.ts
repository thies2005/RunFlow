/** @jest-environment node */
import {
    buildArchiveManifest,
    getArchiveSections,
    redactSensitiveFields,
    validateArchiveManifest,
} from '../archive';

const payload = {
    id: 'runner',
    goals: [{ workouts: [{ name: 'Easy' }, { name: 'Long' }] }, { workouts: [] }],
    activities: [{ name: 'Run' }],
    dailyHealthLogs: [],
    dailyReadinessRecords: [{ compositeScore: 80 }],
    uiPreferences: null,
    consents: [{ action: 'GRANTED' }],
};
const exportedAt = new Date('2026-12-01T10:00:00.000Z');

describe('archive manifest', () => {
    it('counts profile, nested workouts, collections, and an absent singleton', () => {
        const manifest = buildArchiveManifest(getArchiveSections(payload), { exportedAt });

        expect(manifest.recordCounts).toEqual({
            profile: 1, goals: 2, workouts: 2, activities: 1, dailyHealthLogs: 0,
            readinessRecords: 1, uiPreferences: 0, consents: 1,
        });
        expect(manifest.includedSections).toEqual(Object.keys(manifest.recordCounts));
        expect(manifest.omittedSections).toContainEqual({ section: 'oauth_tokens', reason: 'security_redacted' });
        expect(manifest.exportedAt).toBe(exportedAt.toISOString());
    });

    it('hashes wire values independently of object key order and export time', () => {
        const first = buildArchiveManifest({ profile: { a: BigInt(12), b: exportedAt }, goals: [] }, { exportedAt });
        const second = buildArchiveManifest({ goals: [], profile: { b: exportedAt.toISOString(), a: '12' } });

        expect(first.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(first.checksumSha256).toBe(second.checksumSha256);
    });

    it('recursively strips credential fields without mutating input', () => {
        const input = {
            uiPreferences: {
                passwordHash: 'secret',
                access_token: 'secret',
                nested: [{ accessToken: 'secret', refreshToken: 'secret', apiKeyHash: 'secret', keep: true }],
            },
            secret: 'secret',
            tokenHash: 'secret',
        };

        expect(redactSensitiveFields(input)).toEqual({ uiPreferences: { nested: [{ keep: true }] } });
        expect(input.uiPreferences.passwordHash).toBe('secret');
    });

    it('validates a serialized archive and rejects changes to its manifest or payload', () => {
        const manifest = buildArchiveManifest(getArchiveSections(payload), { exportedAt });
        const archive = JSON.parse(JSON.stringify({ ...payload, manifest }));

        expect(validateArchiveManifest(archive)).toBe(true);
        expect(validateArchiveManifest({ ...archive, goals: [] })).toBe(false);
        expect(validateArchiveManifest({ ...archive, activities: [{ name: 'Edited' }] })).toBe(false);
        expect(validateArchiveManifest({ ...archive, activities: [{ name: 'Run', tokenHash: 'secret' }] })).toBe(false);
        expect(validateArchiveManifest({ ...archive, manifest: { ...manifest, schemaVersion: 1 } })).toBe(false);
        expect(validateArchiveManifest({ ...archive, manifest: { ...manifest, omittedSections: [] } })).toBe(false);
        expect(validateArchiveManifest({
            ...archive,
            manifest: { ...manifest, recordCounts: { ...manifest.recordCounts, workouts: 3 } },
        })).toBe(false);
    });
});
