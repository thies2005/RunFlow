'use client';

import React, { createContext, useContext, ReactNode, useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';

interface UnitContextType {
    useImperial: boolean;
    isLoading: boolean;
}

const UnitContext = createContext<UnitContextType>({
    useImperial: false,
    isLoading: true,
});

const UNITS_STORAGE_KEY = 'runflow-units';
const UNITS_SESSION_SYNC_KEY = 'runflow-units-synced';

export function UnitProvider({ children }: { children: ReactNode }) {
    const queryClient = useQueryClient();
    const { data: session, status } = useSession();
    const userKey = session?.user?.id || session?.user?.email || null;
    const storageKey = userKey ? `${UNITS_STORAGE_KEY}:${userKey}` : UNITS_STORAGE_KEY;
    const sessionSyncKey = userKey ? `${UNITS_SESSION_SYNC_KEY}:${userKey}` : null;

    // Local state to handle immediate storage sync and avoid flash if possible
    const [useImperial, setUseImperial] = useState(false);
    const [isInitialized, setIsInitialized] = useState(false);
    const [needsServerSync, setNeedsServerSync] = useState(false);

    // Load user-scoped unit preference and re-evaluate whenever auth state or account changes
    useEffect(() => {
        if (status === 'unauthenticated') {
            setUseImperial(false);
            setNeedsServerSync(false);
            setIsInitialized(true);
            return;
        }
        try {
            const saved = localStorage.getItem(storageKey);
            if (saved) {
                setUseImperial(saved === 'imperial');
            } else {
                setUseImperial(false);
            }
            const alreadySynced = sessionSyncKey ? sessionStorage.getItem(sessionSyncKey) === '1' : false;
            setNeedsServerSync(status === 'authenticated' && !(saved && alreadySynced));
        } catch (e) {
            console.error('Failed to read units from local storage', e);
            setNeedsServerSync(status === 'authenticated');
        } finally {
            setIsInitialized(true);
        }
    }, [status, storageKey, sessionSyncKey]);

    const { data: settings, isLoading: isQueryLoading } = useQuery({
        queryKey: ['user-settings', userKey],
        queryFn: async () => {
            const res = await fetch('/api/settings/update-vdot');
            if (!res.ok) throw new Error('Failed to fetch settings');
            return res.json();
        },
        enabled: status === 'authenticated' && isInitialized && needsServerSync,
        staleTime: 30 * 60 * 1000,
        refetchOnWindowFocus: false,
    });

    // Sync from server settings when available
    useEffect(() => {
        if (settings?.useImperial !== undefined) {
            setUseImperial(settings.useImperial);
            setNeedsServerSync(false);
            try {
                localStorage.setItem(storageKey, settings.useImperial ? 'imperial' : 'metric');
                if (sessionSyncKey) {
                    sessionStorage.setItem(sessionSyncKey, '1');
                }
            } catch {
                // Ignore storage errors
            }
        }
    }, [settings, storageKey, sessionSyncKey]);

    // Stay in sync when other components (e.g. BiometricsSubPage) invalidate or refetch ['user-settings']
    useEffect(() => {
        if (status !== 'authenticated') return;
        return queryClient.getQueryCache().subscribe((event) => {
            if (event.type !== 'updated' || event.query.queryKey[0] !== 'user-settings') return;
            if (event.action.type === 'invalidate') {
                try {
                    if (sessionSyncKey) {
                        sessionStorage.removeItem(sessionSyncKey);
                    }
                } catch {
                    // Ignore storage errors
                }
                setNeedsServerSync(true);
            } else if (event.action.type === 'success') {
                const nextUseImperial = (event.query.state.data as { useImperial?: boolean } | undefined)?.useImperial;
                if (typeof nextUseImperial === 'boolean') {
                    setUseImperial(nextUseImperial);
                    setNeedsServerSync(false);
                    try {
                        localStorage.setItem(storageKey, nextUseImperial ? 'imperial' : 'metric');
                        if (sessionSyncKey) {
                            sessionStorage.setItem(sessionSyncKey, '1');
                        }
                    } catch {
                        // Ignore storage errors
                    }
                }
            }
        });
    }, [queryClient, status, storageKey, sessionSyncKey]);

    // Safe access to local storage
    const getStoredUnit = () => {
        if (typeof window === 'undefined') return null;
        try {
            return localStorage.getItem(storageKey);
        } catch {
            return null;
        }
    };

    const value: UnitContextType = {
        useImperial,
        isLoading: !isInitialized || (isQueryLoading && !getStoredUnit()),
    };

    return React.createElement(
        UnitContext.Provider,
        { value },
        children
    );
}

export function useUnits(): UnitContextType {
    return useContext(UnitContext);
}

// Conversion constants
export const KM_PER_MILE = 1.609344;
const KM_TO_MILES = 1 / KM_PER_MILE;

export function formatSpeed(speedMs: number, useImperial: boolean): string {
    return (speedMs * 3.6 * (useImperial ? KM_TO_MILES : 1)).toFixed(1);
}

const METERS_TO_FEET = 3.28084;

/**
 * Format distance in meters to km or miles based on unit preference
 */
export function formatDistance(
    meters: number | null | undefined,
    useImperial: boolean,
    decimals: number = 2
): string {
    if (meters === null || meters === undefined || meters < 0) return '0';

    if (useImperial) {
        return ((meters / 1000) * KM_TO_MILES).toFixed(decimals);
    }
    return (meters / 1000).toFixed(decimals);
}

/**
 * Format distance with unit suffix
 */
export function formatDistanceWithUnit(
    meters: number | null | undefined,
    useImperial: boolean,
    decimals: number = 2
): string {
    const unit = useImperial ? 'mi' : 'km';
    return `${formatDistance(meters, useImperial, decimals)} ${unit}`;
}

/**
 * Format pace in seconds per km to M:SS/km or M:SS/mi string
 */
export function formatPace(
    secondsPerKm: number | null | undefined,
    useImperial: boolean
): string {
    if (secondsPerKm === null || secondsPerKm === undefined || !Number.isFinite(secondsPerKm) || secondsPerKm <= 0) return '--:--';

    let paceValue = secondsPerKm;
    const unit = useImperial ? '/mi' : '/km';

    if (useImperial) {
        paceValue = secondsPerKm / KM_TO_MILES;
    }

    const totalSecs = Math.round(paceValue);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}${unit}`;
}

/**
 * Format speed in m/s to pace string (M:SS/km or M:SS/mi)
 */
export function formatSpeedAsPace(
    speedMs: number | null | undefined,
    useImperial: boolean
): string {
    if (speedMs === null || speedMs === undefined || !Number.isFinite(speedMs) || speedMs <= 0) return '--:--';

    const paceSecsPerKm = 1000 / speedMs;
    return formatPace(paceSecsPerKm, useImperial);
}

/**
 * Get the unit label for distance
 */
export function getDistanceUnit(useImperial: boolean): string {
    return useImperial ? 'mi' : 'km';
}

/**
 * Get the unit label for pace
 */
export function getPaceUnit(useImperial: boolean): string {
    return useImperial ? '/mi' : '/km';
}

/**
 * Format elevation in meters to meters or feet based on unit preference
 */
export function formatElevation(
    meters: number | null | undefined,
    useImperial: boolean,
    decimals: number = 0
): string {
    if (meters === null || meters === undefined) return '0';

    if (useImperial) {
        return (meters * METERS_TO_FEET).toFixed(decimals);
    }
    return meters.toFixed(decimals);
}

/**
 * Get the unit label for elevation
 */
export function getElevationUnit(useImperial: boolean): string {
    return useImperial ? 'ft' : 'm';
}

/**
 * Format elevation with unit suffix
 */
export function formatElevationWithUnit(
    meters: number | null | undefined,
    useImperial: boolean,
    decimals: number = 0
): string {
    const unit = getElevationUnit(useImperial);
    return `${formatElevation(meters, useImperial, decimals)} ${unit}`;
}
