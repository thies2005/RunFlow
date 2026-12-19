import { WorkoutType, PlanPhase } from '@/generated/prisma/client';
import { parseStructuredWorkout } from './structured';
import { csvCell } from '../export/csv-cell';

export type CsvFormat = 'trainingpeaks' | 'finalsurge' | 'runflow';

export type ParsedCsvWorkout = {
    date: string;
    workoutType: string;
    phase?: string;
    name: string;
    description: string;
    distanceM?: number;
    durationS?: number;
    paceSKm?: number;
    hrZone?: number;
    structuredSteps?: object;
};

export type RunFlowCsvMetadataEntry = {
    section: string;
    field: string;
    value: string | number | null | undefined;
};

const VALID_WORKOUT_TYPES = new Set<string>(Object.values(WorkoutType));
const VALID_PHASES = new Set<string>(Object.values(PlanPhase));

function normalizeHeader(h: string): string {
    return h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

const TRAININGPEAKS_SIGNATURE = ['date', 'title', 'type', 'totaldistance'];
const FINALSURGE_SIGNATURE = ['date', 'activitytype', 'workoutname', 'planneddistance'];
const RUNFLOW_SIGNATURE = ['date', 'workouttype', 'phase', 'distancem'];
const RUNFLOW_EXPORT_SIGNATURE = ['date', 'type', 'description', 'distancekm'];

function matchesFormat(normalizedHeaders: string[], signature: string[]): boolean {
    const headerSet = new Set(normalizedHeaders);
    return signature.every(s => headerSet.has(s));
}

function detectKnownCsvFormat(headers: string[]): CsvFormat | null {
    const normalized = headers.map(normalizeHeader);

    if (matchesFormat(normalized, TRAININGPEAKS_SIGNATURE)) return 'trainingpeaks';
    if (matchesFormat(normalized, FINALSURGE_SIGNATURE)) return 'finalsurge';
    if (matchesFormat(normalized, RUNFLOW_SIGNATURE)) return 'runflow';
    if (matchesFormat(normalized, RUNFLOW_EXPORT_SIGNATURE)) return 'runflow';

    if (normalized.includes('date') && normalized.includes('title')) return 'trainingpeaks';
    if (normalized.includes('date') && normalized.includes('activitytype')) return 'finalsurge';
    if (normalized.includes('date') && (normalized.includes('workouttype') || (normalized.includes('type') && normalized.includes('distancekm')))) {
        return 'runflow';
    }

    return null;
}

export function detectCsvFormat(headers: string[]): CsvFormat {
    return detectKnownCsvFormat(headers) ?? 'runflow';
}

export const ALLOWED_CSV_FORMATS: readonly CsvFormat[] = ['trainingpeaks', 'finalsurge', 'runflow'] as const;
export const MAX_CSV_PARSE_ERRORS = 100;

export function isAllowedCsvFormat(value: unknown): value is CsvFormat {
    return typeof value === 'string' && (ALLOWED_CSV_FORMATS as readonly string[]).includes(value);
}

/**
 * Quote-aware RFC-4180 CSV parser supporting embedded newlines inside quoted cells.
 */
function parseCsvRows(text: string): string[][] | null {
    const cleaned = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let current = '';
    let inQuotes = false;
    let closedQuote = false;

    for (let i = 0; i < cleaned.length; i++) {
        const ch = cleaned[i];
        if (inQuotes) {
            if (ch === '"') {
                if (i + 1 < cleaned.length && cleaned[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = false;
                    closedQuote = true;
                }
            } else {
                current += ch;
            }
        } else {
            if (ch === '"') {
                if (current.trim() || closedQuote) return null;
                inQuotes = true;
            } else if (ch === ',') {
                closedQuote = false;
                currentRow.push(current.trim());
                current = '';
            } else if (ch === '\r' || ch === '\n') {
                if (ch === '\r' && i + 1 < cleaned.length && cleaned[i + 1] === '\n') {
                    i++;
                }
                closedQuote = false;
                currentRow.push(current.trim());
                if (currentRow.some(cell => cell.length > 0)) {
                    rows.push(currentRow);
                }
                currentRow = [];
                current = '';
            } else {
                if (closedQuote && ch.trim()) return null;
                current += ch;
            }
        }
    }

    if (inQuotes) return null;
    if (current.length > 0 || currentRow.length > 0) {
        currentRow.push(current.trim());
        if (currentRow.some(cell => cell.length > 0)) {
            rows.push(currentRow);
        }
    }

    return rows;
}

function normalizeWorkoutType(raw: string): string {
    const lower = raw.trim().toUpperCase();
    const canonical = lower.replace(/\s+/g, '_');
    if (VALID_WORKOUT_TYPES.has(canonical)) return canonical;

    const map: Record<string, string> = {
        'EASY RUN': 'EASY',
        'LONG RUN': 'LONG_RUN',
        'TEMPO RUN': 'TEMPO',
        'INTERVAL': 'INTERVALS',
        'FARTLEK': 'FARTLEK',
        'REPS': 'REPETITIONS',
        'RECOVERY RUN': 'RECOVERY',
        'RACE': 'RACE',
        'REST DAY': 'REST',
        'REST': 'REST',
        'CROSS TRAIN': 'CROSS_TRAIN',
        'CROSS TRAINING': 'CROSS_TRAIN',
        'BIKE': 'RIDE',
        'RIDE': 'RIDE',
        'SWIM': 'SWIM',
        'STRENGTH': 'STRENGTH',
        'OTHER': 'OTHER',
        'BRICK': 'BRICK',
        'OPEN WATER': 'OPEN_WATER_SWIM',
        'LONG RIDE': 'LONG_RIDE',
        'RIDE INTERVAL': 'RIDE_INTERVALS',
        'SWIM DRILL': 'SWIM_DRILL',
        'TRANSITION': 'TRANSITION_PRACTICE',
    };

    return map[lower] || 'OTHER';
}

function normalizePhase(raw: string | undefined): string | undefined {
    if (!raw) return undefined;
    const upper = raw.trim().toUpperCase().replace(/_/g, ' ');
    const direct = raw.trim().toUpperCase();
    if (VALID_PHASES.has(direct)) return direct;

    const map: Record<string, string> = {
        'BASE': 'BASE',
        'BUILD': 'BUILD',
        'PEAK': 'PEAK',
        'TAPER': 'TAPER',
        'RACE WEEK': 'RACE_WEEK',
        'RACE': 'RACE_WEEK',
        'RECOVERY': 'RECOVERY',
        'ENDURANCE': 'ENDURANCE',
        'MENTAL': 'MENTAL_PREP',
        'TUNE UP': 'TUNE_UP',
        'TUNEUP': 'TUNE_UP',
        'MAINTAIN': 'MAINTAIN',
    };

    return map[upper] || undefined;
}

function isBlankDash(raw: string): boolean {
    const t = raw.trim().toLowerCase();
    return t === '' || t === '-' || t === "'-" || t === "'-'" || t === '—' || t === '–' || t === 'n/a';
}

function parseDuration(raw: string | undefined): number | undefined {
    if (!raw || isBlankDash(raw)) return undefined;
    const trimmed = raw.trim();

    const hmMatch = trimmed.match(/^(\d+):(\d{2}):?(\d{2})?$/);
    if (hmMatch) {
        const h = parseInt(hmMatch[1], 10);
        const m = parseInt(hmMatch[2], 10);
        const s = hmMatch[3] ? parseInt(hmMatch[3], 10) : 0;
        return h * 3600 + m * 60 + s;
    }

    const isoMatch = trimmed.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
    if (isoMatch) {
        const h = isoMatch[1] ? parseInt(isoMatch[1], 10) : 0;
        const m = isoMatch[2] ? parseInt(isoMatch[2], 10) : 0;
        const s = isoMatch[3] ? parseInt(isoMatch[3], 10) : 0;
        return h * 3600 + m * 60 + s;
    }

    const humanHoursMins = trimmed.match(/^(?:(\d+)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*(?:min|mins|m))?$/i);
    if (humanHoursMins && (humanHoursMins[1] || humanHoursMins[2])) {
        const h = humanHoursMins[1] ? parseInt(humanHoursMins[1], 10) : 0;
        const m = humanHoursMins[2] ? parseFloat(humanHoursMins[2]) : 0;
        return Math.round(h * 3600 + m * 60);
    }

    if (/^\d+$/.test(trimmed)) {
        return parseInt(trimmed, 10);
    }

    return undefined;
}

function parseDistance(raw: string | undefined): number | undefined {
    if (!raw || isBlankDash(raw)) return undefined;
    const val = parseFloat(raw.trim());
    if (isNaN(val)) return undefined;
    return Math.round(val * 1000);
}

function parseMeters(raw: string | undefined): number | undefined {
    if (!raw || isBlankDash(raw)) return undefined;
    const val = parseFloat(raw.trim());
    if (isNaN(val)) return undefined;
    return val;
}

function parsePace(raw: string | undefined): number | undefined {
    if (!raw || isBlankDash(raw)) return undefined;
    const trimmed = raw.trim();

    const mmss = trimmed.match(/^(\d+):(\d{2})$/);
    if (mmss) {
        return parseInt(mmss[1], 10) * 60 + parseInt(mmss[2], 10);
    }

    const perKm = trimmed.match(/^(\d+):(\d{2})\s*\/\s*km$/i);
    if (perKm) {
        return parseInt(perKm[1], 10) * 60 + parseInt(perKm[2], 10);
    }

    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
        return Math.round(parseFloat(trimmed));
    }

    return undefined;
}

function parseHrZone(raw: string | undefined): number | undefined {
    if (!raw || isBlankDash(raw)) return undefined;
    const match = raw.trim().match(/^(?:zone\s*|z)?([1-7])$/i);
    if (!match) return undefined;
    return parseInt(match[1], 10);
}

function parseDate(raw: string): string | null {
    if (!raw || !raw.trim()) return null;
    const d = new Date(raw.trim());
    if (isNaN(d.getTime())) return null;
    const day = d.toISOString().split('T')[0];
    // Date silently rolls an impossible calendar day into the next month.
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) && day !== raw.trim()) return null;
    return day;
}

const RUN_WALK_TYPES = new Set(['EASY', 'INTERVALS', 'LONG_RUN', 'RECOVERY', 'FARTLEK', 'TEMPO']);

/**
 * Extracts explicit run-walk repeat intervals from free-text workout descriptions
 * (e.g. "8x(300m run / 100m walk)" or "8 x 300m run + 100m walk") so imported
 * TrainingPeaks/FinalSurge/human-export CSVs preserve interval structure instead of
 * collapsing into a single continuous steady run.
 */
function parseRunWalkFromDescription(
    description: string,
    workoutType: string,
    paceSKm?: number,
): object | undefined {
    if (!description || !RUN_WALK_TYPES.has(workoutType)) return undefined;

    const match = description.match(
        /(?:^|[\s:;-])(\d{1,2})\s*[x×]\s*\(?\s*(\d+(?:\.\d+)?)\s*(km|m)(?![a-z])\s*(?:[a-z\s]*?)(?:run|jog|work)?(?:\s*@\s*[\d:–\-/km\s]+)?\s*[\/+,]\s*(\d+(?:\.\d+)?)\s*(km|m)(?![a-z])\s*(?:[a-z\s]*?)(?:walk|rest|recovery)/i,
    );
    if (!match) return undefined;

    const times = parseInt(match[1], 10);
    const rawRun = parseFloat(match[2]);
    const runUnit = (match[3] || 'm').toLowerCase();
    const rawWalk = parseFloat(match[4]);
    const walkUnit = (match[5] || 'm').toLowerCase();

    const runMeters = Math.round(runUnit === 'km' ? rawRun * 1000 : rawRun);
    const walkMeters = Math.round(walkUnit === 'km' ? rawWalk * 1000 : rawWalk);

    if (times < 1 || times > 100 || runMeters < 1 || runMeters > 100000 || walkMeters < 1 || walkMeters > 100000) {
        return undefined;
    }

    const minPace = paceSKm && paceSKm > 0 ? Math.min(paceSKm, 414) : 414;
    const maxPace = paceSKm && paceSKm > 0 ? Math.max(paceSKm, 481) : 481;

    const candidate = {
        version: 2,
        source: 'builder',
        sport: 'RUN',
        steps: [
            {
                kind: 'repeat',
                times,
                label: `${times}x(${runMeters}m run / ${walkMeters}m walk)`,
                steps: [
                    {
                        kind: 'work',
                        label: `Run ${runMeters}m`,
                        duration: { type: 'distance', meters: runMeters },
                        target: { type: 'pace', unit: 'sec_per_km', min: minPace, max: maxPace, zoneLabel: 'E' },
                    },
                    {
                        kind: 'recovery',
                        label: `Walk ${walkMeters}m`,
                        duration: { type: 'distance', meters: walkMeters },
                        target: { type: 'pace', unit: 'sec_per_km', min: 570, max: 660, zoneLabel: 'Walk' },
                    },
                ],
            },
        ],
    };

    return parseStructuredWorkout(candidate, workoutType) ?? undefined;
}

function buildHeaderMap(headers: string[]): Map<string, number> {
    const map = new Map<string, number>();
    headers.forEach((h, i) => {
        map.set(normalizeHeader(h), i);
    });
    return map;
}

function getField(row: string[], headerMap: Map<string, number>, ...candidates: string[]): string | undefined {
    for (const c of candidates) {
        const idx = headerMap.get(normalizeHeader(c));
        if (idx !== undefined && idx < row.length && row[idx]) {
            return row[idx];
        }
    }
    return undefined;
}

function findHeaderRowIndex(rows: string[][], format?: CsvFormat): number {
    if (rows.length === 0) return 0;

    if (format === 'trainingpeaks') {
        const idx = rows.findIndex(row => matchesFormat(row.map(normalizeHeader), TRAININGPEAKS_SIGNATURE));
        return idx >= 0 ? idx : 0;
    }
    if (format === 'finalsurge') {
        const idx = rows.findIndex(row => matchesFormat(row.map(normalizeHeader), FINALSURGE_SIGNATURE));
        return idx >= 0 ? idx : 0;
    }
    if (format === 'runflow') {
        const idx = rows.findIndex(row => {
            const norm = row.map(normalizeHeader);
            return matchesFormat(norm, RUNFLOW_SIGNATURE)
                || matchesFormat(norm, RUNFLOW_EXPORT_SIGNATURE)
                || (norm.includes('date') && (norm.includes('workouttype') || norm.includes('type')));
        });
        return idx >= 0 ? idx : 0;
    }

    const idx = rows.findIndex(row => detectKnownCsvFormat(row) !== null);
    return idx >= 0 ? idx : 0;
}

function extractMetadata(rows: string[][], headerRowIndex: number): {
    metadata: Record<string, Record<string, string>>;
    planName?: string;
} {
    const metadata: Record<string, Record<string, string>> = Object.create(null);
    let planName: string | undefined;

    if (headerRowIndex <= 1) {
        return { metadata, planName };
    }

    const firstRowNorm = rows[0].map(normalizeHeader);
    if (firstRowNorm[0] !== 'section' || firstRowNorm[1] !== 'field' || firstRowNorm[2] !== 'value') {
        return { metadata, planName };
    }

    for (let i = 1; i < headerRowIndex; i++) {
        const row = rows[i];
        if (row.length < 3) continue;
        const section = row[0].trim();
        const field = row[1].trim();
        const value = row[2].trim();
        if (!section || !field) continue;
        if (!metadata[section]) metadata[section] = Object.create(null);
        metadata[section][field] = value;
        if (section.toLowerCase() === 'plan' && field.toLowerCase() === 'plan name' && value) {
            planName = value;
        }
    }

    return { metadata, planName };
}

function parseRunflowRow(row: string[], headerMap: Map<string, number>): ParsedCsvWorkout | null {
    const date = parseDate(getField(row, headerMap, 'date') || '');
    if (!date) return null;

    const workoutType = normalizeWorkoutType(getField(row, headerMap, 'workouttype', 'type') || 'OTHER');
    const phase = normalizePhase(getField(row, headerMap, 'phase'));
    const description = getField(row, headerMap, 'description') || '';
    const name = getField(row, headerMap, 'name', 'workoutname', 'title') || workoutType;

    const distanceM = parseMeters(getField(row, headerMap, 'distancem'))
        ?? parseDistance(getField(row, headerMap, 'distancekm'));
    const durationS = parseDuration(getField(row, headerMap, 'durations', 'duration'));
    const paceSKm = parsePace(getField(row, headerMap, 'paceskm', 'pace'));

    const rawSteps = getField(row, headerMap, 'structuredsteps');
    const parsedSteps = rawSteps ? parseStructuredWorkout(JSON.parse(rawSteps), workoutType) : undefined;
    if (rawSteps && !parsedSteps) throw new Error('Invalid structured steps');

    const structuredSteps = parsedSteps ?? parseRunWalkFromDescription(description || name, workoutType, paceSKm);

    return {
        date,
        workoutType,
        phase,
        name,
        description,
        distanceM,
        durationS,
        paceSKm,
        hrZone: parseHrZone(getField(row, headerMap, 'hrzone', 'intensityzone')),
        structuredSteps: structuredSteps ?? undefined,
    };
}

function parseTrainingPeaksRow(row: string[], headerMap: Map<string, number>): ParsedCsvWorkout | null {
    const date = parseDate(getField(row, headerMap, 'date') || '');
    if (!date) return null;

    const workoutType = normalizeWorkoutType(getField(row, headerMap, 'type') || 'OTHER');
    const name = getField(row, headerMap, 'title') || workoutType;
    const description = getField(row, headerMap, 'description') || getField(row, headerMap, 'notes') || '';
    const paceSKm = parsePace(getField(row, headerMap, 'targetpace'));

    return {
        date,
        workoutType,
        name,
        description,
        distanceM: parseDistance(getField(row, headerMap, 'totaldistance')),
        durationS: parseDuration(getField(row, headerMap, 'totalduration')),
        paceSKm,
        hrZone: parseHrZone(getField(row, headerMap, 'targetheartrate')),
        structuredSteps: parseRunWalkFromDescription(description || name, workoutType, paceSKm),
    };
}

function parseFinalSurgeRow(row: string[], headerMap: Map<string, number>): ParsedCsvWorkout | null {
    const date = parseDate(getField(row, headerMap, 'date') || '');
    if (!date) return null;

    const workoutType = normalizeWorkoutType(getField(row, headerMap, 'activitytype') || 'OTHER');
    const name = getField(row, headerMap, 'workoutname') || workoutType;
    const description = getField(row, headerMap, 'description') || getField(row, headerMap, 'notes') || '';
    const paceSKm = parsePace(getField(row, headerMap, 'plannedpace'));

    return {
        date,
        workoutType,
        name,
        description,
        distanceM: parseDistance(getField(row, headerMap, 'planneddistance')),
        durationS: parseDuration(getField(row, headerMap, 'plannedduration')),
        paceSKm,
        hrZone: parseHrZone(getField(row, headerMap, 'plannedhrzone')),
        structuredSteps: parseRunWalkFromDescription(description || name, workoutType, paceSKm),
    };
}

export function parseCsv(
    csvText: string,
    format?: CsvFormat,
    options: { maxRows?: number; maxErrors?: number } = {},
): {
    workouts: ParsedCsvWorkout[];
    errors: Array<{ row: number; message: string }>;
    skipped: number;
    /** True when the maxRows budget stopped parsing before the end of the
     *  file, so callers can reject the upload instead of silently importing
     *  a truncated plan. */
    truncated: boolean;
    metadata?: Record<string, Record<string, string>>;
    planName?: string;
} {
    const rows = parseCsvRows(csvText);
    if (!rows) {
        return { workouts: [], errors: [{ row: 0, message: 'Malformed CSV quoting' }], skipped: 1, truncated: false };
    }
    if (rows.length < 2) {
        return { workouts: [], errors: [], skipped: 0, truncated: false };
    }

    const headerRowIndex = findHeaderRowIndex(rows, format);
    const headers = rows[headerRowIndex];
    const detectedFormat = (format || detectCsvFormat(headers)) as CsvFormat;
    const headerMap = buildHeaderMap(headers);
    const typeHeaders = detectedFormat === 'trainingpeaks' ? ['type', 'title']
        : detectedFormat === 'finalsurge' ? ['activitytype'] : ['workouttype', 'type'];
    if (!headerMap.has('date') || !typeHeaders.some(key => headerMap.has(key))) {
        return { workouts: [], errors: [{ row: headerRowIndex + 1, message: 'Unrecognized workout CSV headers' }], skipped: 1, truncated: false };
    }
    const { metadata, planName } = extractMetadata(rows, headerRowIndex);

    const workouts: ParsedCsvWorkout[] = [];
    const errors: Array<{ row: number; message: string }> = [];
    let skipped = 0;
    let truncated = false;

    // Row budget (p3: uncapped-upload-parse-preview-retention): bounds the
    // per-upload parse work and the number of workout objects the caller can
    // materialize and retain. Default stays unlimited for programmatic
    // callers; the upload route passes the 500-workout ceiling it shares
    // with /api/plans/import.
    const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;
    const maxErrors = options.maxErrors ?? MAX_CSV_PARSE_ERRORS;
    const pushError = (rowNum: number, message: string) => {
        if (errors.length < maxErrors) {
            errors.push({ row: rowNum, message });
        }
    };

    const parseRow = detectedFormat === 'trainingpeaks'
        ? parseTrainingPeaksRow
        : detectedFormat === 'finalsurge'
            ? parseFinalSurgeRow
            : parseRunflowRow;

    for (let i = headerRowIndex + 1; i < rows.length; i++) {
        if (workouts.length >= maxRows) {
            truncated = true;
            pushError(i + 1, `Row limit of ${maxRows} reached; file truncated`);
            break;
        }

        const row = rows[i];
        if (row.every(cell => !cell)) continue;

        try {
            const workout = parseRow(row, headerMap);
            if (workout) {
                workouts.push(workout);
            } else {
                skipped++;
                pushError(i + 1, 'Could not parse row (missing or invalid date)');
            }
        } catch (err) {
            skipped++;
            pushError(i + 1, err instanceof Error ? err.message : 'Parse error');
        }
    }

    return { workouts, errors, skipped, truncated, metadata, planName };
}

/** Shared escaping for every user-derived CSV cell: RFC-4180 quoting via
 *  csvCell, which also neutralizes spreadsheet formula-leading text (= + - @
 *  tab CR) with a leading apostrophe. */
function csvEscape(value: string | number | null | undefined): string {
    return csvCell(value);
}

export function workoutsToRunFlowCsv(workouts: ParsedCsvWorkout[], metadata: RunFlowCsvMetadataEntry[] = []): string {
    const headers = ['date', 'workout_type', 'phase', 'name', 'description', 'distance_m', 'duration_s', 'pace_s_km', 'hr_zone', 'structured_steps'];
    const lines: string[] = [];

    if (metadata.length > 0) {
        lines.push(['section', 'field', 'value'].join(','));
        for (const entry of metadata) {
            lines.push([
                csvEscape(entry.section),
                csvEscape(entry.field),
                csvEscape(entry.value),
            ].join(','));
        }
        lines.push('');
    }

    lines.push(headers.join(','));

    for (const w of workouts) {
        const row = [
            w.date,
            w.workoutType,
            w.phase || '',
            csvEscape(w.name || ''),
            csvEscape(w.description || ''),
            w.distanceM != null ? String(w.distanceM) : '',
            w.durationS != null ? String(w.durationS) : '',
            w.paceSKm != null ? String(w.paceSKm) : '',
            w.hrZone != null ? String(w.hrZone) : '',
            w.structuredSteps ? `"${JSON.stringify(w.structuredSteps).replace(/"/g, '""')}"` : '',
        ];
        lines.push(row.join(','));
    }

    return lines.join('\n');
}

export function workoutsToTrainingPeaksCsv(workouts: ParsedCsvWorkout[]): string {
    const headers = ['Date', 'Title', 'Description', 'Type', 'Total Distance', 'Total Duration', 'Target Pace', 'Target Heart Rate', 'Notes'];
    const lines = [headers.join(',')];

    for (const w of workouts) {
        const row = [
            w.date,
            csvEscape(w.name || ''),
            csvEscape(w.description || ''),
            w.workoutType.replace(/_/g, ' '),
            w.distanceM != null ? String(w.distanceM / 1000) : '',
            w.durationS != null ? String(w.durationS) : '',
            w.paceSKm != null ? `${Math.floor(w.paceSKm / 60)}:${String(w.paceSKm % 60).padStart(2, '0')}/km` : '',
            w.hrZone != null ? String(w.hrZone) : '',
            '',
        ];
        lines.push(row.join(','));
    }

    return lines.join('\n');
}

export function workoutsToFinalSurgeCsv(workouts: ParsedCsvWorkout[]): string {
    const headers = ['Date', 'Activity Type', 'Workout Name', 'Description', 'Planned Distance', 'Planned Duration', 'Planned Pace', 'Planned HR Zone', 'Notes'];
    const lines = [headers.join(',')];

    for (const w of workouts) {
        const row = [
            w.date,
            w.workoutType.replace(/_/g, ' '),
            csvEscape(w.name || ''),
            csvEscape(w.description || ''),
            w.distanceM != null ? String(w.distanceM / 1000) : '',
            w.durationS != null ? String(w.durationS) : '',
            w.paceSKm != null ? `${Math.floor(w.paceSKm / 60)}:${String(w.paceSKm % 60).padStart(2, '0')}/km` : '',
            w.hrZone != null ? String(w.hrZone) : '',
            '',
        ];
        lines.push(row.join(','));
    }

    return lines.join('\n');
}
