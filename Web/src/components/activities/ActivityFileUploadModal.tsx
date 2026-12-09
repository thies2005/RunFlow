'use client';

import { useState, useRef } from 'react';
import { Upload, X, FileCheck2, AlertCircle } from 'lucide-react';
import { toast } from 'sonner';

interface ActivityFileUploadModalProps {
    isOpen: boolean;
    onClose: () => void;
    onUploaded?: () => void;
}

export function ActivityFileUploadModal({ isOpen, onClose, onUploaded }: ActivityFileUploadModalProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [file, setFile] = useState<File | null>(null);
    const [customName, setCustomName] = useState('');
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    if (!isOpen) return null;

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
            if (data.deduplicated) {
                toast.info(data.message || 'Activity already exists (deduplicated).');
            } else {
                const pairNote = data.pairedWorkouts > 0 ? ' and paired with your planned workout' : '';
                toast.success(`Imported "${data.activity?.name || file.name}"${pairNote}`);
            }
            setFile(null);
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-md rounded-xl border border-line bg-background-secondary p-5 shadow-xl space-y-4">
                <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-foreground">Import Activity File</h2>
                    <button
                        type="button"
                        onClick={onClose}
                        className="rounded p-1 text-foreground-muted hover:text-foreground"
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
                        onClick={() => fileInputRef.current?.click()}
                        className="cursor-pointer rounded-lg border-2 border-dashed border-line bg-background p-6 text-center hover:border-accent-blue/60 transition-colors"
                    >
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".fit,.gpx,.tcx"
                            className="hidden"
                            onChange={(e) => {
                                const selected = e.target.files?.[0] ?? null;
                                setFile(selected);
                                setError(null);
                            }}
                        />
                        {file ? (
                            <div className="flex flex-col items-center gap-1.5">
                                <FileCheck2 className="w-7 h-7 text-emerald-400" />
                                <span className="text-sm font-medium text-foreground">{file.name}</span>
                                <span className="text-[11px] text-foreground-muted">
                                    {(file.size / 1024).toFixed(1)} KB · Click to change
                                </span>
                            </div>
                        ) : (
                            <div className="flex flex-col items-center gap-1.5">
                                <Upload className="w-7 h-7 text-foreground-muted" />
                                <span className="text-sm font-medium text-foreground">Choose .FIT, .GPX, or .TCX file</span>
                                <span className="text-[11px] text-foreground-muted">Automatic deduplication &amp; workout pairing</span>
                            </div>
                        )}
                    </div>

                    <div>
                        <label className="block text-xs text-foreground-muted mb-1">Custom Title (optional)</label>
                        <input
                            type="text"
                            value={customName}
                            onChange={(e) => setCustomName(e.target.value)}
                            placeholder="Leave blank to use file title"
                            className="w-full rounded-md border border-line bg-background px-3 py-1.5 text-sm text-foreground"
                        />
                    </div>

                    {error && (
                        <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{error}</span>
                        </div>
                    )}

                    <div className="flex justify-end gap-2 pt-1">
                        <button
                            type="button"
                            onClick={onClose}
                            className="rounded-md border border-line px-3 py-1.5 text-xs text-foreground-muted hover:text-foreground"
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
