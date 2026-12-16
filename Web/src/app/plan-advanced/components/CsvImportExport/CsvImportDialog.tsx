'use client';

import { CsvImportMode, confirmReplacement, type CsvMode } from '@/components/CsvImportMode';
import { useDialogA11y } from '@/app/plan-advanced/hooks/useDialogA11y';
import { useState, useCallback, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import Papa from 'papaparse';
import { X, Upload, Loader2, CheckCircle2 } from 'lucide-react';
import { FormatSelector, type CsvFormat } from './FormatSelector';
import { CsvPreview } from './CsvPreview';

interface CsvImportDialogProps {
    goalId: string;
    isOpen: boolean;
    onClose: () => void;
    onImported: () => void;
}

interface PreviewResponse {
    previewId: string;
    totalRows: number;
    validRows: number;
    invalidRows: number;
    errors: Array<{ row: number; message: string }>;
    skipped: number;
    planName?: string;
    sampleWorkouts: Array<Record<string, unknown>>;
}

/**
 * Strip a leading `section,field,value` metadata block (exported by RunFlow)
 * so client-side PapaParse previews the actual workout table instead of
 * treating the 3-column metadata table as the header row.
 */
function stripLeadingMetadataTable(csvText: string): string {
    const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (lines.length === 0) return csvText;

    const firstNorm = lines[0].trim().toLowerCase().replace(/["'\s]/g, '');
    if (firstNorm !== 'section,field,value') {
        return csvText;
    }

    for (let i = 1; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        const normalized = trimmed
            .split(',')
            .map((col) => col.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
        if (
            normalized.includes('date') &&
            (normalized.includes('workouttype') ||
                normalized.includes('type') ||
                normalized.includes('activitytype') ||
                normalized.includes('title'))
        ) {
            return lines.slice(i).join('\n');
        }
    }

    return csvText;
}

export function CsvImportDialog({ goalId, isOpen, onClose, onImported }: CsvImportDialogProps) {
    const { dialogRef, titleId } = useDialogA11y(isOpen, () => handleClose());
    const [format, setFormat] = useState<CsvFormat>('runflow');
    const [autoDetected, setAutoDetected] = useState<string | undefined>();
    const [file, setFile] = useState<File | null>(null);
    const [parsedRows, setParsedRows] = useState<Array<Record<string, unknown>>>([]);
    const [parseErrors, setParseErrors] = useState<Array<{ row: number; message: string }>>([]);
    const [isDragOver, setIsDragOver] = useState(false);
    const [step, setStep] = useState<'upload' | 'preview' | 'confirming'>('upload');
    const [mode, setMode] = useState<CsvMode>('merge');
    const [previewData, setPreviewData] = useState<PreviewResponse | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const previewMutation = useMutation({
        mutationFn: async () => {
            if (!file) throw new Error('No file selected');
            const formData = new FormData();
            formData.append('file', file);
            formData.append('formatHint', format);

            const res = await fetch(`/api/plan-advanced/${goalId}/csv/import`, {
                method: 'POST',
                body: formData,
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Failed to parse CSV');
            }
            return res.json() as Promise<PreviewResponse>;
        },
        onSuccess: (data) => {
            setPreviewData(data);
            setStep('preview');
        },
        onError: (err: Error) => {
            toast.error(err.message);
        },
    });

    const confirmMutation = useMutation({
        mutationFn: async () => {
            if (!previewData?.previewId) throw new Error('No preview data');
            const res = await fetch(`/api/plan-advanced/${goalId}/csv/import`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ previewId: previewData.previewId, confirm: true, mode, plan: { name: previewData.planName || file?.name.replace(/\.csv$/i, '') } }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Failed to import');
            }
            return res.json();
        },
        onSuccess: (data) => {
            toast.success(`Imported ${data.created} workouts`);
            if (data.goalId) {
                window.location.href = `/plan-advanced/${encodeURIComponent(data.goalId)}`;
                return;
            }
            onImported();
            handleClose();
        },
        onError: (err: Error) => {
            toast.error(err.message);
            setPreviewData(null);
            setStep('preview');
        },
    });

    const handleFile = useCallback((selectedFile: File) => {
        if (!selectedFile.name.endsWith('.csv')) {
            toast.error('Please select a .csv file');
            return;
        }

        setFile(selectedFile);

        selectedFile.text().then((rawText) => {
            const previewText = stripLeadingMetadataTable(rawText);

            Papa.parse<Record<string, string>>(previewText, {
                header: true,
                skipEmptyLines: true,
                preview: 10,
                complete: (results: Papa.ParseResult<Record<string, string>>) => {
                    const rows = results.data;
                    setParsedRows(rows);

                    if (results.meta.fields && results.meta.fields.length > 0) {
                        const headers = results.meta.fields;
                        const normalized = headers.map((h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));

                        if (
                            (normalized.includes('workoutday') ||
                                (normalized.includes('date') && normalized.includes('title') && !normalized.includes('workouttype'))) &&
                            (normalized.includes('totaldistance') || normalized.includes('distance') || normalized.includes('planneddistanceinmeters'))
                        ) {
                            setAutoDetected('trainingpeaks');
                            setFormat('trainingpeaks');
                        } else if (normalized.includes('date') && normalized.includes('activitytype')) {
                            setAutoDetected('finalsurge');
                            setFormat('finalsurge');
                        } else if (
                            (normalized.includes('date') && normalized.includes('workouttype')) ||
                            (normalized.includes('date') && normalized.includes('type') && normalized.includes('distancekm'))
                        ) {
                            setAutoDetected('runflow');
                            setFormat('runflow');
                        }
                    }

                    const errors: Array<{ row: number; message: string }> = [];
                    results.errors.forEach((err: Papa.ParseError) => {
                        errors.push({ row: err.row ?? 0, message: err.message });
                    });
                    setParseErrors(errors);
                    setStep('preview');
                },
                error: (err: Error) => {
                    toast.error(`Failed to parse CSV: ${err.message}`);
                },
            });
        }).catch((err: Error) => {
            toast.error(`Failed to read CSV: ${err.message}`);
        });
    }, []);

    const handleDrop = useCallback(
        (e: React.DragEvent) => {
            e.preventDefault();
            setIsDragOver(false);
            const droppedFile = e.dataTransfer.files[0];
            if (droppedFile) handleFile(droppedFile);
        },
        [handleFile],
    );

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setIsDragOver(true);
    }, []);

    const handleDragLeave = useCallback(() => {
        setIsDragOver(false);
    }, []);

    const handleClose = () => {
        if (previewMutation.isPending || confirmMutation.isPending) return;
        setMode('merge');
        setFile(null);
        setParsedRows([]);
        setParseErrors([]);
        setPreviewData(null);
        setStep('upload');
        setAutoDetected(undefined);
        setFormat('runflow');
        onClose();
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
            <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className="bg-background-secondary border border-glass-border rounded-md w-full max-w-lg mx-4 max-h-[85vh] flex flex-col">
                <div className="flex items-center justify-between p-4 border-b border-glass-border shrink-0">
                    <h2 id={titleId} className="text-sm font-semibold text-foreground flex items-center gap-2">
                        <Upload className="w-4 h-4 text-accent-orange" />
                        Import CSV
                    </h2>
                    <button
                        type="button"
                        onClick={handleClose}
                        aria-label="Close CSV import"
                        className="p-1 rounded-md text-foreground-muted hover:text-foreground-secondary hover:bg-background-tertiary transition-colors"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    {step === 'upload' && (
                        <>
                            <div
                                onDrop={handleDrop}
                                onDragOver={handleDragOver}
                                onDragLeave={handleDragLeave}
                                onClick={() => fileInputRef.current?.click()}
                                className={`border-2 border-dashed rounded-md p-8 text-center cursor-pointer transition-colors ${
                                    isDragOver
                                        ? 'border-accent-orange/50 bg-accent-orange/5'
                                        : 'border-foreground/20 bg-background-secondary hover:border-foreground/30 hover:bg-background-tertiary'
                                }`}
                            >
                                <Upload className={`w-8 h-8 mx-auto mb-3 ${isDragOver ? 'text-accent-orange' : 'text-foreground-muted'}`} />
                                <p className="text-sm text-foreground-secondary font-medium">
                                    Drop your CSV file here
                                </p>
                                <button type="button" onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }} className="block mx-auto mt-1 text-sm text-positive underline">Choose CSV file</button>
                                <p className="text-[10px] text-foreground-muted mt-2">
                                    Supports .csv files from MyWhoosh/Custom schedules, TrainingPeaks, FinalSurge, or RunFlow
                                </p>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        const sampleCsv = [
                                            'date,workout_type,phase,name,description,distance_m,duration_s,pace_s_km,hr_zone,structured_steps',
                                            '2026-10-26,RIDE_INTERVALS,BASE,Sweet Spot 3x10m,10m Warmup + 3x10m @ 90% FTP + 10m Cooldown,,3600,,3,',
                                            '2026-10-28,EASY,BASE,Easy Aerobic Run,Easy Zone 2 run,8000,2640,330,2,',
                                            '2026-10-31,LONG_RIDE,BASE,Endurance Ride 90m,Zone 2 sustained indoor/outdoor ride,,5400,,2,',
                                        ].join('\n');
                                        const blob = new Blob([sampleCsv], { type: 'text/csv;charset=utf-8;' });
                                        const url = URL.createObjectURL(blob);
                                        const a = document.createElement('a');
                                        a.href = url;
                                        a.download = 'runflow_plan_template.csv';
                                        document.body.appendChild(a);
                                        a.click();
                                        URL.revokeObjectURL(url);
                                        document.body.removeChild(a);
                                    }}
                                    className="mt-3 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-positive/40 bg-positive/10 text-positive text-[11px] font-medium hover:bg-positive/20"
                                >
                                    Download Sample CSV Template
                                </button>
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept=".csv"
                                    className="hidden"
                                    onChange={(e) => {
                                        const f = e.target.files?.[0];
                                        if (f) handleFile(f);
                                    }}
                                />
                            </div>

                            <FormatSelector value={format} onChange={(f) => setFormat(f)} autoDetected={autoDetected} />
                        </>
                    )}

                    {(step === 'preview' || step === 'confirming') && (
                        <>
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-xs text-foreground-secondary font-medium">{file?.name}</p>
                                    <p className="text-[10px] text-foreground-muted">{(file?.size ? (file.size / 1024).toFixed(1) : 0)} KB</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setStep('upload');
                                        setFile(null);
                                        setParsedRows([]);
                                        setParseErrors([]);
                                        setPreviewData(null);
                                    }}
                                    className="text-xs text-foreground-muted hover:text-foreground-secondary transition-colors"
                                >
                                    Change file
                                </button>
                            </div>

                            <FormatSelector value={format} onChange={(f) => setFormat(f)} autoDetected={autoDetected} />

                            {previewMutation.isPending && (
                                <div className="flex flex-col items-center py-8 gap-3">
                                    <Loader2 className="w-6 h-6 text-accent-orange animate-spin" />
                                    <p className="text-xs text-foreground-muted">Parsing CSV...</p>
                                </div>
                            )}

                            {!previewMutation.isPending && !previewData && (
                                <CsvPreview
                                    rows={parsedRows}
                                    format={format}
                                    errors={parseErrors}
                                />
                            )}

                            {!previewMutation.isPending && previewData && (
                                <>
                                    <CsvImportMode value={mode} onChange={setMode} />
                                    <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-background-tertiary border border-glass-border">
                                        <CheckCircle2 className="w-4 h-4 text-positive shrink-0" />
                                        <div className="flex-1 min-w-0">
                                            <p className="text-xs text-foreground-secondary">
                                                {previewData.validRows} valid workouts found
                                            </p>
                                            {previewData.invalidRows > 0 && (
                                                <p className="text-[10px] text-workout-tempo">
                                                    {previewData.invalidRows} rows skipped or had errors
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                    <CsvPreview
                                        rows={previewData.sampleWorkouts}
                                        format={format}
                                        errors={previewData.errors}
                                        isServerPreview
                                    />
                                </>
                            )}

                            {step === 'confirming' && (
                                <div className="flex flex-col items-center py-4 gap-3">
                                    <Loader2 className="w-6 h-6 text-accent-orange animate-spin" />
                                    <p className="text-xs text-foreground-muted">Importing workouts...</p>
                                </div>
                            )}
                        </>
                    )}
                </div>

                <div className="flex items-center justify-between p-4 border-t border-glass-border shrink-0">
                    {step === 'upload' ? (
                        <button
                            type="button"
                            onClick={handleClose}
                            className="px-3 py-1.5 rounded-md text-xs text-foreground-secondary hover:text-foreground transition-colors"
                        >
                            Cancel
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={() => {
                                setStep('upload');
                                setFile(null);
                                setParsedRows([]);
                                setParseErrors([]);
                                setPreviewData(null);
                            }}
                            className="px-3 py-1.5 rounded-md text-xs text-foreground-secondary hover:text-foreground transition-colors"
                            disabled={previewMutation.isPending || confirmMutation.isPending}
                        >
                            Back
                        </button>
                    )}

                    {step === 'upload' ? null : step === 'preview' ? (
                        <div className="flex items-center gap-2">
                            {!previewData && (
                                <button
                                    type="button"
                                    onClick={() => previewMutation.mutate()}
                                    disabled={previewMutation.isPending}
                                    className="flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-foreground/15 text-foreground text-xs font-medium hover:bg-foreground/20 transition-colors disabled:opacity-50"
                                >
                                    {previewMutation.isPending && <Loader2 className="w-3 h-3 animate-spin" />}
                                    Parse Server-Side
                                </button>
                            )}
                            {previewData && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (mode === 'replace' && !confirmReplacement()) return;
                                        setStep('confirming');
                                        confirmMutation.mutate();
                                    }}
                                    disabled={confirmMutation.isPending}
                                    className="flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-accent-orange text-white text-xs font-medium hover:bg-accent-orange/85 transition-colors disabled:opacity-50"
                                >
                                    {confirmMutation.isPending && <Loader2 className="w-3 h-3 animate-spin" />}
                                    Confirm Import ({previewData.validRows})
                                </button>
                            )}
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    );
}
