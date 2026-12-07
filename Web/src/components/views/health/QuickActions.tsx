import { BookOpen, Camera, ScanLine, Search } from 'lucide-react';
import { FastingWidget } from '../FastingWidget';

interface Props {
    onOpenAiScan: () => void;
    onOpenBarcode: () => void;
    onOpenSearch: () => void;
    onOpenLibrary: () => void;
}

export function QuickActions({ onOpenAiScan, onOpenBarcode, onOpenSearch, onOpenLibrary }: Props) {
    return (
        <div className="flex flex-col gap-3">
            <FastingWidget />
            <div className="glass-card p-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground-muted px-1">Quick log</span>
                <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={onOpenSearch} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs">
                        <Search className="w-3.5 h-3.5 text-[var(--accent-cobalt)]" aria-hidden="true" />
                        Search food
                    </button>
                    <button type="button" onClick={onOpenAiScan} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs">
                        <ScanLine className="w-3.5 h-3.5 text-workout-tempo" aria-hidden="true" />
                        AI scan
                    </button>
                    <button type="button" onClick={onOpenBarcode} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs">
                        <Camera className="w-3.5 h-3.5 text-accent-blue" aria-hidden="true" />
                        Barcode
                    </button>
                    <button type="button" onClick={onOpenLibrary} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs">
                        <BookOpen className="w-3.5 h-3.5 text-foreground-secondary" aria-hidden="true" />
                        Library
                    </button>
                </div>
            </div>
        </div>
    );
}
