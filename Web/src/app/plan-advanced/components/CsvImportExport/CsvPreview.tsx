'use client';

import { useMemo } from 'react';
import { AlertCircle } from 'lucide-react';
import type { CsvFormat } from './FormatSelector';

interface CsvPreviewProps {
    rows: Array<Record<string, unknown>>;
    format: CsvFormat;
    errors: Array<{ row: number; message: string }>;
    maxRows?: number;
    isServerPreview?: boolean;
}

const FORMAT_COLUMNS: Record<CsvFormat, string[]> = {
    trainingpeaks: ['Date', 'Title', 'Description', 'Type', 'Distance', 'Duration', 'Pace', 'HR Zone', 'Notes'],
    finalsurge: ['Date', 'Activity Type', 'Workout Name', 'Description', 'Distance', 'Duration', 'Pace', 'HR Zone', 'Notes'],
    runflow: ['date', 'workout_type', 'phase', 'name', 'description', 'distance_m', 'duration_s', 'pace_s_km', 'hr_zone'],
};

const SERVER_KEY_MAP: Record<string, string> = {
    date: 'date',
    workout_type: 'workoutType',
    phase: 'phase',
    name: 'name',
    description: 'description',
    distance_m: 'distanceM',
    duration_s: 'durationS',
    pace_s_km: 'paceSKm',
    hr_zone: 'hrZone',
    Date: 'date',
    Title: 'name',
    'Workout Name': 'name',
    Description: 'description',
    Type: 'workoutType',
    'Activity Type': 'workoutType',
    Distance: 'distanceM',
    Duration: 'durationS',
    Pace: 'paceSKm',
    'HR Zone': 'hrZone',
    Notes: 'phase',
};

const CLIENT_ALIASES: Record<string, string[]> = {
    Date: ['Date', 'date', 'WorkoutDay'],
    Title: ['Title', 'Workout Name', 'Name', 'title', 'name'],
    Description: ['Description', 'WorkoutDescription', 'description'],
    Type: ['Type', 'WorkoutType', 'workout_type', 'Activity Type'],
    'Activity Type': ['Activity Type', 'Type', 'WorkoutType'],
    'Workout Name': ['Workout Name', 'Title', 'Name'],
    Distance: ['Distance', 'Total Distance', 'Planned Distance', 'PlannedDistanceInMeters', 'Distance (km)', 'distance_m'],
    Duration: ['Duration', 'Total Duration', 'Planned Duration', 'PlannedDuration', 'duration_s'],
    Pace: ['Pace', 'Target Pace', 'Planned Pace', 'pace_s_km'],
    'HR Zone': ['HR Zone', 'Target Heart Rate', 'Planned HR Zone', 'hr_zone'],
    Notes: ['Notes', 'Phase', 'phase'],
    date: ['date', 'Date'],
    workout_type: ['workout_type', 'Type', 'Workout Type', 'workoutType'],
    phase: ['phase', 'Phase'],
    name: ['name', 'Name', 'Title'],
    description: ['description', 'Description'],
    distance_m: ['distance_m', 'Distance (km)', 'Distance', 'distance'],
    duration_s: ['duration_s', 'Duration', 'duration'],
    pace_s_km: ['pace_s_km', 'Pace', 'pace'],
    hr_zone: ['hr_zone', 'HR Zone', 'Intensity Zone', 'hrZone'],
};

function resolveCell(
    row: Record<string, unknown>,
    col: string,
    isServerPreview: boolean,
): { value: string; matchedKey: string } {
    if (isServerPreview) {
        const serverKey = SERVER_KEY_MAP[col] ?? col;
        const raw = row[serverKey];
        if (raw === undefined || raw === null) return { value: '', matchedKey: col };
        return { value: String(raw), matchedKey: serverKey };
    }

    if (row[col] !== undefined && row[col] !== null) {
        return { value: String(row[col]), matchedKey: col };
    }

    const aliases = CLIENT_ALIASES[col] || [];
    for (const alias of aliases) {
        if (row[alias] !== undefined && row[alias] !== null) {
            return { value: String(row[alias]), matchedKey: alias };
        }
    }

    return { value: '', matchedKey: col };
}

function formatCellDisplay(col: string, matchedKey: string, val: string): string {
    if (!val) return val;

    if (matchedKey === 'distanceM' || matchedKey === 'distance_m') {
        const num = Number(val);
        if (!Number.isNaN(num) && Number.isFinite(num)) {
            return `${(num / 1000).toFixed(1)} km`;
        }
    }

    if (matchedKey === 'Distance (km)') {
        const num = Number(val);
        if (!Number.isNaN(num) && Number.isFinite(num)) {
            return `${num.toFixed(1)} km`;
        }
    }

    if (matchedKey === 'durationS' || matchedKey === 'duration_s') {
        const num = Number(val);
        if (!Number.isNaN(num) && Number.isFinite(num)) {
            return `${Math.round(num / 60)} min`;
        }
    }

    if (matchedKey === 'paceSKm' || matchedKey === 'pace_s_km') {
        const num = Number(val);
        if (!Number.isNaN(num) && Number.isFinite(num) && num > 0) {
            const m = Math.floor(num / 60);
            const s = Math.round(num % 60);
            return `${m}:${String(s).padStart(2, '0')}/km`;
        }
    }

    void col;
    return val;
}

export function CsvPreview({ rows, format, errors, maxRows = 10, isServerPreview = false }: CsvPreviewProps) {
    const columns = isServerPreview
        ? FORMAT_COLUMNS.runflow
        : (FORMAT_COLUMNS[format] || Object.keys(rows[0] || {}));

    const errorRows = useMemo(() => {
        const set = new Set(errors.map((e) => e.row));
        return set;
    }, [errors]);

    const displayRows = rows.slice(0, maxRows);

    if (displayRows.length === 0) {
        return (
            <div className="text-center py-8 text-foreground-muted text-xs">
                No data to preview
            </div>
        );
    }

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between">
                <span className="text-xs text-foreground-secondary">
                    {rows.length} workout{rows.length !== 1 ? 's' : ''} found
                    {errors.length > 0 && (
                        <span className="text-negative ml-1">
                            ({errors.length} error{errors.length !== 1 ? 's' : ''})
                        </span>
                    )}
                </span>
                {rows.length > maxRows && (
                    <span className="text-[10px] text-foreground-muted">
                        Showing first {maxRows} of {rows.length}
                    </span>
                )}
            </div>

            <div className="overflow-x-auto rounded-md border border-glass-border">
                <table className="w-full text-xs">
                    <thead>
                        <tr className="bg-background-secondary">
                            <th className="px-2 py-1.5 text-left text-[10px] text-foreground-muted font-medium w-8">#</th>
                            {columns.map((col) => (
                                <th key={col} className="px-2 py-1.5 text-left text-[10px] text-foreground-muted font-medium whitespace-nowrap">
                                    {col}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {displayRows.map((row, i) => {
                            const isError = errorRows.has(i + 2);
                            return (
                                <tr
                                    key={i}
                                    className={`border-t border-glass-border ${
                                        isError ? 'bg-negative/5' : i % 2 === 0 ? 'bg-background' : 'bg-background-secondary'
                                    }`}
                                >
                                    <td className="px-2 py-1.5 text-foreground-muted">
                                        {isError ? (
                                            <AlertCircle className="w-3 h-3 text-negative" />
                                        ) : (
                                            <span className="w-1.5 h-1.5 rounded-full bg-positive/40 inline-block" />
                                        )}
                                    </td>
                                    {columns.map((col) => {
                                        const { value, matchedKey } = resolveCell(row, col, isServerPreview);
                                        const display = formatCellDisplay(col, matchedKey, value);
                                        return (
                                            <td key={col} className={`px-2 py-1.5 whitespace-nowrap max-w-[180px] truncate ${
                                                isError ? 'text-negative' : 'text-foreground-secondary'
                                            }`}>
                                                {display || '-'}
                                            </td>
                                        );
                                    })}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {errors.length > 0 && (
                <div className="space-y-1">
                    {errors.slice(0, 5).map((err, i) => (
                        <div key={i} className="flex items-start gap-1.5 text-[10px] text-negative">
                            <AlertCircle className="w-3 h-3 mt-0.5 shrink-0" />
                            <span>Row {err.row}: {err.message}</span>
                        </div>
                    ))}
                    {errors.length > 5 && (
                        <span className="text-[10px] text-foreground-muted">
                            +{errors.length - 5} more errors
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}
