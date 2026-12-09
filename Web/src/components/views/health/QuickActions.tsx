import { BookOpen, Camera, ScanLine, Search } from 'lucide-react';
import { FastingWidget } from '../FastingWidget';

interface Props {
    onOpenAiScan: () => void;
    onOpenBarcode: () => void;
    onOpenSearch: () => void;
    onOpenLibrary: () => void;
    deferFastingFetch?: boolean;
}

export function QuickActions({ onOpenAiScan, onOpenBarcode, onOpenSearch, onOpenLibrary, deferFastingFetch = false }: Props) {
    return (
        <div className="flex flex-col gap-3">
            <FastingWidget deferFetch={deferFastingFetch} />
            <div className="glass-card p-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
                <span className="text-xs font-medium text-foreground-muted px-1">Quick log</span>
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5">
                    <button
                        type="button"
                        onClick={onOpenSearch}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 h-9 px-3 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors"
                    >
                        <Search className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" aria-hidden="true" />
                        Search food
                    </button>
                    <button
                        type="button"
                        onClick={onOpenAiScan}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 h-9 px-3 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors"
                    >
                        <ScanLine className="w-3.5 h-3.5 text-workout-tempo" aria-hidden="true" />
                        AI scan
                    </button>
                    <button
                        type="button"
                        onClick={onOpenBarcode}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 h-9 px-3 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors"
                    >
                        <Camera className="w-3.5 h-3.5 text-accent-blue" aria-hidden="true" />
                        Barcode
                    </button>
                    <button
                        type="button"
                        onClick={onOpenLibrary}
                        className="inline-flex items-center justify-center sm:justify-start gap-1.5 h-9 px-3 text-xs font-medium rounded-[6px] border border-line bg-background-secondary hover:bg-background-tertiary text-foreground transition-colors"
                    >
                        <BookOpen className="w-3.5 h-3.5 text-foreground-secondary" aria-hidden="true" />
                        Library
                    </button>
                </div>
            </div>
        </div>
    );
}
