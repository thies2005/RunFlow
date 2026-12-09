'use client';

import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, Upload, Link2, Unlink, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { ActivityFileUploadModal } from '@/components/activities/ActivityFileUploadModal';

interface IntervalsConn {
    externalAthleteId: string | null;
    syncEnabled: boolean;
    lastSyncAt: string | null;
    lastError: string | null;
}

export function IntervalsConnectionCard() {
    const [connected, setConnected] = useState(false);
    const [conn, setConn] = useState<IntervalsConn | null>(null);
    const [athleteId, setAthleteId] = useState('0');
    const [apiKey, setApiKey] = useState('');
    const [saving, setSaving] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [uploadOpen, setUploadOpen] = useState(false);

    const loadStatus = useCallback(async () => {
        try {
            const res = await fetch('/api/integrations/intervals/connection');
            if (!res.ok) return;
            const data = await res.json();
            setConnected(Boolean(data.connected));
            setConn(data.connection ?? null);
            if (data.connection?.externalAthleteId) {
                setAthleteId(data.connection.externalAthleteId);
            }
        } catch {
            // ignore
        }
    }, []);

    useEffect(() => {
        loadStatus();
    }, [loadStatus]);

    async function handleConnect(e: React.FormEvent) {
        e.preventDefault();
        if (!athleteId.trim() || !apiKey.trim()) return;
        setSaving(true);
        try {
            const res = await fetch('/api/integrations/intervals/connection', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ athleteId: athleteId.trim(), apiKey: apiKey.trim() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Failed to connect Intervals.icu');
            toast.success('Intervals.icu connected');
            setApiKey('');
            await loadStatus();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to connect');
        } finally {
            setSaving(false);
        }
    }

    async function handleSync() {
        setSyncing(true);
        try {
            const res = await fetch('/api/integrations/intervals/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ daysBack: 14 }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Intervals.icu sync failed');
            toast.success(
                `Synced ${data.activitiesImported} new activities, ${data.wellnessSynced} wellness days (${data.activitiesDeduplicated} duplicates skipped)`
            );
            await loadStatus();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Sync failed');
        } finally {
            setSyncing(false);
        }
    }

    async function handleDisconnect() {
        try {
            const res = await fetch('/api/integrations/intervals/connection', { method: 'DELETE' });
            if (!res.ok) throw new Error('Failed to disconnect');
            toast.success('Intervals.icu disconnected');
            setConnected(false);
            setConn(null);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to disconnect');
        }
    }

    return (
        <div className="space-y-4 pt-3 border-t border-line">
            {/* Intervals.icu */}
            <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                    <h4 className="text-xs text-accent-blue font-semibold">Intervals.icu (Two-Way Sync)</h4>
                    {connected && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Connected ({conn?.externalAthleteId})
                        </span>
                    )}
                </div>
                <p className="text-[11px] text-foreground-muted">
                    Pull activities &amp; wellness (HRV/sleep/readiness) and push structured workouts to Garmin, Wahoo, Zwift, and Coros via Intervals.icu.
                </p>

                {connected ? (
                    <div className="space-y-2">
                        <div className="flex gap-2">
                            <button
                                type="button"
                                onClick={handleSync}
                                disabled={syncing}
                                className="flex-1 py-2.5 border border-line text-foreground rounded-md hover:bg-surface-hover text-xs font-medium flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                                {syncing ? 'Syncing...' : 'Sync Last 14 Days'}
                            </button>
                            <button
                                type="button"
                                onClick={handleDisconnect}
                                className="px-3 py-2.5 border border-rose-500/30 text-rose-400 rounded-md hover:bg-rose-500/10 text-xs flex items-center gap-1.5"
                            >
                                <Unlink className="w-3.5 h-3.5" />
                                Disconnect
                            </button>
                        </div>
                        {conn?.lastSyncAt && (
                            <p className="text-[10px] text-foreground-muted">
                                Last synced: {new Date(conn.lastSyncAt).toLocaleString()}
                            </p>
                        )}
                        {conn?.lastError && (
                            <p className="text-[10px] text-rose-400">Last error: {conn.lastError}</p>
                        )}
                    </div>
                ) : (
                    <form onSubmit={handleConnect} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                            type="text"
                            value={athleteId}
                            onChange={(e) => setAthleteId(e.target.value)}
                            placeholder="Athlete ID (e.g. i12345 or 0)"
                            className="rounded-md border border-line bg-background px-2.5 py-2 text-xs text-foreground"
                        />
                        <input
                            type="password"
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            placeholder="Intervals.icu API Key"
                            className="rounded-md border border-line bg-background px-2.5 py-2 text-xs text-foreground"
                        />
                        <button
                            type="submit"
                            disabled={saving || !apiKey.trim()}
                            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-accent-blue px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                        >
                            <Link2 className="w-3.5 h-3.5" />
                            {saving ? 'Connecting...' : 'Connect'}
                        </button>
                    </form>
                )}
            </div>

            {/* Direct File Upload */}
            <div className="space-y-2 pt-3 border-t border-line">
                <h4 className="text-xs text-foreground font-semibold">Direct File Import (.FIT / .GPX / .TCX)</h4>
                <p className="text-[11px] text-foreground-muted">
                    Upload workouts directly from any watch or trainer without needing Strava. Duplicates are automatically detected.
                </p>
                <button
                    type="button"
                    onClick={() => setUploadOpen(true)}
                    className="w-full py-2.5 border border-line text-foreground rounded-md hover:bg-surface-hover text-xs font-medium flex items-center justify-center gap-2"
                >
                    <Upload className="w-3.5 h-3.5" />
                    Import .FIT, .GPX, or .TCX File
                </button>
            </div>

            <ActivityFileUploadModal
                isOpen={uploadOpen}
                onClose={() => setUploadOpen(false)}
            />
        </div>
    );
}
