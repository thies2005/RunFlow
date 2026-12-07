import { createHash } from 'node:crypto';

export const ARCHIVE_SCHEMA_VERSION = 2;

const SECURITY_OMISSIONS = [
    'oauth_tokens',
    'password_hash',
    'api_keys',
    'session_secrets',
    'push_subscription_credentials',
] as const;

const SECRET_KEYS = new Set([
    'password', 'passwordhash', 'accesstoken', 'refreshtoken', 'idtoken',
    'accesstokenhash', 'refreshtokenhash', 'apikey', 'apikeyhash', 'keyhash',
    'secret', 'token', 'tokenhash', 'sessiontoken', 'sessionsecret',
    'clientsecret', 'clientsecrethash', 'stravaaccesstoken', 'stravarefreshtoken',
    'stravasynctoken', 'p256dh', 'customapikey', 'auth', 'endpoint',
]);

type ArchiveRecord = Record<string, unknown>;

function isRecord(value: unknown): value is ArchiveRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSecretKey(key: string) {
    return SECRET_KEYS.has(key.replace(/[_-]/g, '').toLowerCase());
}

const API_KEY_METADATA_FIELDS = new Set(['name', 'keyPrefix', 'createdAt', 'lastUsedAt', 'expiresAt']);

function isSecretEntry(key: string, value: unknown, root: boolean): boolean {
    // The existing download uses this field for API key metadata.
    if (root && key === 'apiKey' && Array.isArray(value) && value.every(record =>
        isRecord(record) && Object.keys(record).every(field => API_KEY_METADATA_FIELDS.has(field))
    )) return false;

    return isSecretKey(key);
}

export function redactSensitiveFields(record: ArchiveRecord): ArchiveRecord {
    function redactRecord(value: ArchiveRecord, root = false): ArchiveRecord {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([key, entry]) => !isSecretEntry(key, entry, root) && entry !== undefined && typeof entry !== 'function')
                .map(([key, entry]) => [key, redact(entry)])
        );
    }

    function redact(value: unknown): unknown {
        if (value instanceof Date) return value.toJSON();
        if (typeof value === 'bigint') return value.toString();
        if (Array.isArray(value)) return value.map(redact);
        return isRecord(value) ? redactRecord(value) : value;
    }

    return redactRecord(record, true);
}

const SINGLETON_SECTIONS = new Set([
    'uiPreferences', 'readinessBaselines', 'reminderSettings', 'nutritionTarget', 'aiSettings',
]);

const SECTION_NAMES: ReadonlyMap<string, string> = new Map([
    ['dailyReadinessRecords', 'readinessRecords'],
    ['apiKey', 'apiKeyMetadata'],
]);

const NESTED_SECTIONS = [
    ['workouts', 'goals', 'workouts'],
    ['supplementLogs', 'supplements', 'logs'],
    ['chatMessages', 'chatSessions', 'messages'],
    ['savedMealItems', 'savedMeals', 'items'],
] as const;

/** Project the flat download into logical sections without changing its wire format. */
export function getArchiveSections(payload: ArchiveRecord): ArchiveRecord {
    const profile: ArchiveRecord = Object.create(null);
    const sections: ArchiveRecord = Object.create(null);
    for (const [key, value] of Object.entries(payload)) {
        if (Array.isArray(value) || SINGLETON_SECTIONS.has(key)) {
            sections[SECTION_NAMES.get(key) ?? key] = value;
        } else {
            profile[key] = value;
        }
    }

    for (const [section, parent, field] of NESTED_SECTIONS) {
        const records = payload[parent];
        if (Array.isArray(records)) {
            sections[section] = records.flatMap(record =>
                isRecord(record) && Array.isArray(record[field]) ? record[field] : []
            );
        }
    }

    sections.profile = Object.keys(profile).length ? profile : null;
    return sections;
}

function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return '[' + Array.from(value, canonicalJson).join(',') + ']';
    if (isRecord(value)) {
        return '{' + Object.keys(value).sort()
            .map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
    }
    return JSON.stringify(value) ?? 'null';
}

export function buildArchiveManifest(sections: ArchiveRecord, options?: { exportedAt?: Date }) {
    const payload = redactSensitiveFields(sections);
    const includedSections = Object.keys(payload).sort();
    return {
        schemaVersion: ARCHIVE_SCHEMA_VERSION,
        exportedAt: (options?.exportedAt ?? new Date()).toISOString(),
        includedSections,
        omittedSections: SECURITY_OMISSIONS.map(section => ({ section, reason: 'security_redacted' as const })),
        recordCounts: Object.fromEntries(includedSections.map(section => {
            const value = payload[section];
            return [section, Array.isArray(value) ? value.length : Number(value != null)];
        })),
        checksumSha256: createHash('sha256').update(canonicalJson(payload)).digest('hex'),
    };
}

function containsSecretKey(value: unknown, root = false): boolean {
    if (Array.isArray(value)) return value.some(entry => containsSecretKey(entry));
    return isRecord(value) && Object.entries(value)
        .some(([key, entry]) => isSecretEntry(key, entry, root) || containsSecretKey(entry));
}

export function validateArchiveManifest(archive: unknown): boolean {
    if (!isRecord(archive) || !isRecord(archive.manifest)) return false;
    const { manifest, ...payload } = archive;
    if (manifest.schemaVersion !== ARCHIVE_SCHEMA_VERSION || typeof manifest.exportedAt !== 'string') {
        return false;
    }

    if (['profile', ...SECTION_NAMES.values(), ...NESTED_SECTIONS.map(([section]) => section)]
        .some(section => Object.prototype.hasOwnProperty.call(payload, section))) return false;

    try {
        const exportedAt = new Date(manifest.exportedAt);
        if (exportedAt.toISOString() !== manifest.exportedAt || containsSecretKey(archive, true)) return false;

        const expected = buildArchiveManifest(getArchiveSections(payload), { exportedAt });
        return manifest.checksumSha256 === expected.checksumSha256
            && JSON.stringify(manifest.includedSections) === JSON.stringify(expected.includedSections)
            && canonicalJson(manifest.omittedSections) === canonicalJson(expected.omittedSections)
            && canonicalJson(manifest.recordCounts) === canonicalJson(expected.recordCounts);
    } catch {
        return false;
    }
}
