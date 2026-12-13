'use client';

import { useEffect, useState, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Upload, Link2, Unlink, CheckCircle2, CalendarArrowUp } from 'lucide-react';
import { toast } from 'sonner';
import { ActivityFileUploadModal } from '@/components/activities/ActivityFileUploadModal';

interface IntervalsConn {
    externalAthleteId: string | null;
    syncEnabled: boolean;
    autoPushWorkouts: boolean;
    autoPullActivities: boolean;
    lastSyncAt: string | null;
    lastError: string | null;
}

export function IntervalsConnectionCard() {
    const queryClient = useQueryClient();
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [connected, setConnected] = useState(false);
    const [conn, setConn] = useState<IntervalsConn | null>(null);
    const [athleteId, setAthleteId] = useState('0');
    const [apiKey, setApiKey] = useState('');
    const [saving, setSaving] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [pushing, setPushing] = useState(false);
    const [pushFeedback, setPushFeedback] = useState<{
        tone: 'success' | 'info' | 'warning' | 'error';
        message: string;
    } | null>(null);
    const [togglingAutoPush, setTogglingAutoPush] = useState(false);
    const [disconnecting, setDisconnecting] = useState(false);
    const [confirmDisconnect, setConfirmDisconnect] = useState(false);
    const [uploadOpen, setUploadOpen] = useState(false);

    const loadStatus = useCallback(async (opts?: { silent?: boolean }) => {
        if (!opts?.silent) setLoading(true);
        setLoadError(null);
        try {
            const res = await fetch('/api/integrations/intervals/connection');
            if (!res.ok) throw new Error('Could not load Intervals.icu connection status');
            const data = await res.json();
            setConnected(Boolean(data.connected));
            setConn(data.connection ?? null);
            if (data.connection?.externalAthleteId) {
                setAthleteId(data.connection.externalAthleteId);
            }
        } catch (err) {
            setLoadError(err instanceof Error ? err.message : 'Could not load connection status');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadStatus();
    }, [loadStatus]);

    async function handleConnect(e: React.FormEvent) {
        e.preventDefault();
        if (saving || !athleteId.trim() || !apiKey.trim()) return;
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
            await loadStatus({ silent: true });
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to connect');
        } finally {
            setSaving(false);
        }
    }

    async function handleSync() {
        if (syncing || pushing || disconnecting) return;
        setSyncing(true);
        try {
            const res = await fetch('/api/integrations/intervals/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ daysBack: 14 }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Intervals.icu sync failed');
            const pairedNote = data.pairedWorkouts > 0 ? `, paired ${data.pairedWorkouts} workout${data.pairedWorkouts === 1 ? '' : 's'}` : '';
            toast.success(
                `Synced ${data.activitiesImported} new activities, ${data.wellnessSynced} wellness days${pairedNote} (${data.activitiesDeduplicated} duplicates skipped)`
            );
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['activities'] }),
                queryClient.invalidateQueries({ queryKey: ['recent-activities'] }),
                queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
                queryClient.invalidateQueries({ queryKey: ['dashboard-data'] }),
                queryClient.invalidateQueries({ queryKey: ['analytics-stats'] }),
                queryClient.invalidateQueries({ queryKey: ['readiness-daily'] }),
                queryClient.invalidateQueries({ queryKey: ['readiness-history'] }),
                queryClient.invalidateQueries({ queryKey: ['readiness-adaptation'] }),
                queryClient.invalidateQueries({ queryKey: ['health-bootstrap'] }),
                queryClient.invalidateQueries({ queryKey: ['plan'] }),
                queryClient.invalidateQueries({ queryKey: ['plans'] }),
                queryClient.invalidateQueries({ queryKey: ['plan-advanced'] }),
                queryClient.invalidateQueries({ queryKey: ['calendar-fitness-history'] }),
            ]);
            await loadStatus({ silent: true });
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Sync failed');
        } finally {
            setSyncing(false);
        }
    }

    async function handlePushUpcoming() {
        if (pushing || syncing || disconnecting) return;
        setPushing(true);
        setPushFeedback(null);
        try {
            const res = await fetch('/api/integrations/intervals/push', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode: 'upcoming', daysAhead: 14 }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Failed to push upcoming workouts');
            if (Array.isArray(data.pushedWorkoutIds) && data.pushedWorkoutIds.length > 0 && typeof window !== 'undefined') {
                try {
                    const existingRaw = window.localStorage.getItem('runflow_intervals_pushed_ids');
                    const existing = existingRaw ? JSON.parse(existingRaw) : [];
                    const merged = new Set<string>(Array.isArray(existing) ? existing : []);
                    for (const id of data.pushedWorkoutIds) {
                        if (typeof id === 'string' && id) merged.add(id);
                    }
                    window.localStorage.setItem('runflow_intervals_pushed_ids', JSON.stringify(Array.from(merged).slice(-250)));
                } catch {
                    // Ignore storage errors
                }
            }
            if (data.total === 0) {
                const msg = 'No upcoming planned workouts found in the next 14 days';
                setPushFeedback({ tone: 'info', message: msg });
                toast.info(msg);
            } else if (data.failed > 0) {
                const msg = `Pushed ${data.pushed} of ${data.total} upcoming workouts (${data.failed} failed)`;
                setPushFeedback({ tone: 'warning', message: msg });
                toast.warning(msg);
            } else if (data.pushed === 0) {
                const msg = `Already pushed — all ${data.total} upcoming workout${data.total === 1 ? '' : 's'} are up to date in Intervals.icu`;
                setPushFeedback({ tone: 'info', message: msg });
                toast.info(msg);
            } else {
                const msg = `Pushed ${data.pushed} upcoming workout${data.pushed === 1 ? '' : 's'} to Intervals.icu (next ${data.daysAhead} days)`;
                setPushFeedback({ tone: 'success', message: msg });
                toast.success(msg);
            }
            await loadStatus({ silent: true });
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to push workouts';
            setPushFeedback({ tone: 'error', message: msg });
            toast.error(msg);
        } finally {
            setPushing(false);
        }
    }

    async function handleToggleAutoPush(nextValue: boolean) {
        if (togglingAutoPush || disconnecting) return;
        setTogglingAutoPush(true);
        try {
            const res = await fetch('/api/integrations/intervals/connection', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ autoPushWorkouts: nextValue }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Failed to update auto-push setting');
            setConn((prev) => data.connection ?? prev);
            toast.success(nextValue ? 'Auto-push enabled (next 14 days)' : 'Auto-push paused');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to update setting');
        } finally {
            setTogglingAutoPush(false);
        }
    }

    async function handleDisconnect() {
        if (disconnecting || syncing || pushing || togglingAutoPush) return;
        setDisconnecting(true);
        try {
            const res = await fetch('/api/integrations/intervals/connection', { method: 'DELETE' });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Failed to disconnect');
            }
            toast.success('Intervals.icu disconnected');
            setConnected(false);
            setConn(null);
            setConfirmDisconnect(false);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to disconnect');
        } finally {
            setDisconnecting(false);
        }
    }

    return (
        <div className="space-y-4 pt-3 border-t border-line">
            {/* Intervals.icu */}
            <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                    <h4 className="text-xs text-accent-blue font-semibold">Intervals.icu (Two-Way Sync)</h4>
                    {connected && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {conn?.externalAthleteId ? `Connected (${conn.externalAthleteId})` : 'Connected'}
                        </span>
                    )}
                </div>
                <p className="text-[11px] text-foreground-muted">
                    Pull activities &amp; wellness (HRV/sleep/readiness) and push structured workouts to Garmin, Huawei, Wahoo, Coros, MyWhoosh, and Zwift via Intervals.icu. Note: Huawei Health syncs only your single next planned Run/Walk/Hike within 7 days (Bike/Swim/Strength stay on Intervals.icu).
                </p>

                {loading ? (
                    <p className="text-[11px] text-foreground-muted">Checking Intervals.icu connection...</p>
                ) : loadError ? (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400">{loadError}</p>
                ) : connected ? (
                    <div className="space-y-2.5">
                        <div className="flex flex-wrap gap-2">
                            <button
                                type="button"
                                onClick={handlePushUpcoming}
                                disabled={pushing || syncing || disconnecting}
                                className="flex-1 min-w-[140px] py-2.5 bg-accent-blue text-white rounded-md hover:opacity-90 text-xs font-medium flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                <CalendarArrowUp className={`w-3.5 h-3.5 ${pushing ? 'animate-pulse' : ''}`} />
                                {pushing ? 'Pushing...' : 'Push Next 14 Days'}
                            </button>
                            <button
                                type="button"
                                onClick={handleSync}
                                disabled={syncing || pushing || disconnecting}
                                className="flex-1 min-w-[140px] py-2.5 border border-line text-foreground rounded-md hover:bg-surface-hover text-xs font-medium flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                                {syncing ? 'Syncing...' : 'Sync Last 14 Days'}
                            </button>
                            {confirmDisconnect ? (
                                <div className="flex items-center gap-1.5">
                                    <button
                                        type="button"
                                        disabled={disconnecting || syncing || pushing || togglingAutoPush}
                                        onClick={handleDisconnect}
                                        className="px-3 py-2.5 border border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-400 rounded-md hover:bg-rose-500/25 text-xs font-medium disabled:opacity-50"
                                    >
                                        {disconnecting ? 'Removing...' : 'Confirm'}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={disconnecting}
                                        onClick={() => setConfirmDisconnect(false)}
                                        className="px-2.5 py-2.5 border border-line text-foreground-muted rounded-md hover:text-foreground text-xs"
                                    >
                                        Cancel
                                    </button>
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => setConfirmDisconnect(true)}
                                    disabled={syncing || pushing || togglingAutoPush || disconnecting}
                                    className="px-3 py-2.5 border border-rose-500/30 text-rose-600 dark:text-rose-400 rounded-md hover:bg-rose-500/10 text-xs flex items-center gap-1.5 disabled:opacity-50"
                                >
                                    <Unlink className="w-3.5 h-3.5" />
                                    Disconnect
                                </button>
                            )}
                        </div>
                        {pushFeedback && (
                            <p
                                role="status"
                                aria-live="polite"
                                className={`text-[11px] font-medium rounded-md border px-2.5 py-1.5 ${
                                    pushFeedback.tone === 'error'
                                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                        : pushFeedback.tone === 'warning'
                                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                            : pushFeedback.tone === 'info'
                                                ? 'border-accent-blue/40 bg-accent-blue/10 text-accent-blue'
                                                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                }`}
                            >
                                {pushFeedback.message}
                            </p>
                        )}
                        <label className="flex items-center justify-between gap-3 rounded-md border border-line bg-surface/50 px-3 py-2 cursor-pointer">
                            <div className="min-w-0">
                                <div className="text-xs font-medium text-foreground">Auto-push next 14 days</div>
                                <div className="text-[10px] text-foreground-muted">
                                    Automatically sync upcoming planned workouts to Intervals.icu every 6 hours.
                                </div>
                            </div>
                            <input
                                type="checkbox"
                                checked={Boolean(conn?.autoPushWorkouts)}
                                disabled={togglingAutoPush || disconnecting}
                                onChange={(e) => handleToggleAutoPush(e.target.checked)}
                                aria-label="Auto-push next 14 days of planned workouts to Intervals.icu"
                                className="h-4 w-4 rounded border-line accent-accent-blue shrink-0"
                            />
                        </label>
                        {conn?.lastSyncAt && (
                            <p className="text-[10px] text-foreground-muted">
                                Last synced: {new Date(conn.lastSyncAt).toLocaleString()}
                            </p>
                        )}
                        {conn?.lastError && (
                            <p className="text-[10px] text-rose-600 dark:text-rose-400">Last error: {conn.lastError}</p>
                        )}
                    </div>
                ) : (
                    <form onSubmit={handleConnect} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                            type="text"
                            required
                            value={athleteId}
                            onChange={(e) => setAthleteId(e.target.value)}
                            placeholder="Athlete ID (e.g. i12345 or 0)"
                            aria-label="Intervals.icu Athlete ID"
                            className="rounded-md border border-line bg-background px-2.5 py-2 text-xs text-foreground"
                        />
                        <input
                            type="password"
                            required
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            placeholder="Intervals.icu API Key"
                            aria-label="Intervals.icu API Key"
                            className="rounded-md border border-line bg-background px-2.5 py-2 text-xs text-foreground"
                        />
                        <button
                            type="submit"
                            disabled={saving || !athleteId.trim() || !apiKey.trim()}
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

            <ActivityFileUploadModal isOpen={uploadOpen} onClose={() => setUploadOpen(false)} />
        </div>
    );
}
