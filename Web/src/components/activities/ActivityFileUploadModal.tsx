'use client';

import { useState, useRef, useEffect, useId, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Upload, X, FileCheck2, AlertCircle } from 'lucide-react';
import { toast } from 'sonner';

const MAX_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXT_RE = /\.(fit|gpx|tcx)$/i;

interface ActivityFileUploadModalProps {
    isOpen: boolean;
    onClose: () => void;
    onUploaded?: () => void;
}

export function ActivityFileUploadModal({ isOpen, onClose, onUploaded }: ActivityFileUploadModalProps) {
    const queryClient = useQueryClient();
    const titleId = useId();
    const nameInputId = useId();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [file, setFile] = useState<File | null>(null);
    const [customName, setCustomName] = useState('');
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isDragging, setIsDragging] = useState(false);

    const handleClose = useCallback(() => {
        if (uploading) return;
        setFile(null);
        setCustomName('');
        setError(null);
        setIsDragging(false);
        onClose();
    }, [uploading, onClose]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') handleClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, handleClose]);

    if (!isOpen) return null;

    function selectFile(candidate: File | null) {
        if (!candidate) return;
        if (!ALLOWED_EXT_RE.test(candidate.name)) {
            setError('Unsupported file format. Please choose a .FIT, .GPX, or .TCX file.');
            setFile(null);
            return;
        }
        if (candidate.size === 0) {
            setError('Selected file is empty.');
            setFile(null);
            return;
        }
        if (candidate.size > MAX_BYTES) {
            setError('File exceeds the 20 MB maximum size limit.');
            setFile(null);
            return;
        }
        setFile(candidate);
        setError(null);
    }

    async function handleUpload(e: React.FormEvent) {
        e.preventDefault();
        if (!file) return;
        setUploading(true);
        setError(null);
        try {
            const fd = new FormData();
            fd.append('file', file);
            if (customName.trim()) fd.append('name', customName.trim());

            const res = await fetch('/api/activities/upload', {
                method: 'POST',
                body: fd,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || 'Failed to upload activity file.');
            }
            if (data.enriched) {
                toast.success(`Enriched existing activity with ${file.name}`);
            } else if (data.deduplicated) {
                toast.info(data.message || 'Activity already exists (deduplicated).');
            } else {
                const pairNote = data.pairedWorkouts > 0 ? ' and paired with your planned workout' : '';
                toast.success(`Imported "${data.activity?.name || file.name}"${pairNote}`);
            }
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['activities'] }),
                queryClient.invalidateQueries({ queryKey: ['recent-activities'] }),
                queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
                queryClient.invalidateQueries({ queryKey: ['dashboard-data'] }),
                queryClient.invalidateQueries({ queryKey: ['analytics-stats'] }),
                queryClient.invalidateQueries({ queryKey: ['plan'] }),
                queryClient.invalidateQueries({ queryKey: ['plans'] }),
                queryClient.invalidateQueries({ queryKey: ['plan-advanced'] }),
                queryClient.invalidateQueries({ queryKey: ['calendar-fitness-history'] }),
            ]);
            setFile(null);
            if (fileInputRef.current) fileInputRef.current.value = '';
            setCustomName('');
            onUploaded?.();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Upload failed.');
        } finally {
            setUploading(false);
        }
    }

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onClick={(e) => {
                if (e.target === e.currentTarget) handleClose();
            }}
        >
            <div className="w-full max-w-md rounded-xl border border-line bg-background-secondary p-5 shadow-xl space-y-4">
                <div className="flex items-center justify-between">
                    <h2 id={titleId} className="text-base font-semibold text-foreground">Import Activity File</h2>
                    <button
                        type="button"
                        onClick={handleClose}
                        disabled={uploading}
                        className="rounded p-1 text-foreground-muted hover:text-foreground disabled:opacity-50"
                        aria-label="Close modal"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <p className="text-xs text-foreground-muted">
                    Upload <code className="font-mono">.FIT</code>, <code className="font-mono">.GPX</code>, or{' '}
                    <code className="font-mono">.TCX</code> files directly from Garmin, Coros, Wahoo, Apple Watch, or Zwift (up to 20 MB).
                </p>

                <form onSubmit={handleUpload} className="space-y-3">
                    <div
                        role="button"
                        tabIndex={0}
                        aria-label="Choose or drop a .FIT, .GPX, or .TCX activity file"
                        onClick={() => fileInputRef.current?.click()}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                fileInputRef.current?.click();
                            }
                        }}
                        onDragOver={(e) => {
                            e.preventDefault();
                            setIsDragging(true);
                        }}
                        onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                setIsDragging(false);
                            }
                        }}
                        onDrop={(e) => {
                            e.preventDefault();
                            setIsDragging(false);
                            const dropped = e.dataTransfer.files?.[0] ?? null;
                            selectFile(dropped);
                        }}
                        className={`cursor-pointer rounded-lg border-2 border-dashed bg-background p-6 text-center transition-colors ${
                            isDragging
                                ? 'border-accent-blue bg-accent-blue/10'
                                : 'border-line hover:border-accent-blue/60'
                        }`}
                    >
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".fit,.gpx,.tcx"
                            className="hidden"
                            onChange={(e) => {
                                selectFile(e.target.files?.[0] ?? null);
                                e.target.value = '';
                            }}
                        />
                        {file ? (
                            <div className="flex flex-col items-center gap-1.5">
                                <FileCheck2 className="w-7 h-7 text-emerald-500 dark:text-emerald-400" />
                                <span className="text-sm font-medium text-foreground">{file.name}</span>
                                <span className="text-[11px] text-foreground-muted">
                                    {(file.size / 1024).toFixed(1)} KB · Click or drop to replace
                                </span>
                            </div>
                        ) : (
                            <div className="flex flex-col items-center gap-1.5">
                                <Upload className="w-7 h-7 text-foreground-muted" />
                                <span className="text-sm font-medium text-foreground">
                                    {isDragging ? 'Drop your file here' : 'Drag & drop or choose .FIT, .GPX, or .TCX'}
                                </span>
                                <span className="text-[11px] text-foreground-muted">Automatic deduplication &amp; workout pairing</span>
                            </div>
                        )}
                    </div>

                    <div>
                        <label htmlFor={nameInputId} className="block text-xs text-foreground-muted mb-1">
                            Custom Title (optional)
                        </label>
                        <input
                            id={nameInputId}
                            type="text"
                            value={customName}
                            onChange={(e) => setCustomName(e.target.value)}
                            placeholder="Leave blank to use file title"
                            className="w-full rounded-md border border-line bg-background px-3 py-1.5 text-sm text-foreground"
                        />
                    </div>

                    {error && (
                        <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-600 dark:text-rose-300">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{error}</span>
                        </div>
                    )}

                    <div className="flex justify-end gap-2 pt-1">
                        <button
                            type="button"
                            onClick={handleClose}
                            disabled={uploading}
                            className="rounded-md border border-line px-3 py-1.5 text-xs text-foreground-muted hover:text-foreground disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={!file || uploading}
                            className="rounded-md bg-accent-blue px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                        >
                            {uploading ? 'Importing...' : 'Import Activity'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
