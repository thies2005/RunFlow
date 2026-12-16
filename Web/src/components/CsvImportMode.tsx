export type CsvMode = 'new' | 'replace' | 'merge';

export function CsvImportMode({ value, onChange, hasPlan = true }: {
    value: CsvMode;
    onChange: (_mode: CsvMode) => void;
    hasPlan?: boolean;
}) {
    return (
        <label className="block text-sm">
            CSV import mode
            <select className="block w-full my-2 p-2 rounded bg-background border border-glass-border"
                value={value} onChange={e => onChange(e.target.value as CsvMode)}>
                <option value="new">CSV only — new plan</option>
                {hasPlan && <option value="merge">Merge with current plan</option>}
                {hasPlan && <option value="replace">Replace scheduled workouts</option>}
            </select>
            <span className="text-xs text-foreground-secondary">
                {value === 'new' ? 'Creates a new active plan using only CSV workouts. Previous plans are saved.'
                    : value === 'replace' ? 'Removes all uncompleted workouts across the plan, including dates outside the CSV. Activity-linked workouts are kept.'
                    : 'Adds workouts to the current plan. Importing twice creates duplicates.'}
            </span>
        </label>
    );
}

export function confirmReplacement() {
    return window.confirm('Replace all uncompleted, unlinked workouts in this plan with the CSV? Completed and activity-linked workouts will be kept.');
}
