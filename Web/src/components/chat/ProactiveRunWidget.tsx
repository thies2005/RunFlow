'use client';

import React from 'react';
import { TrendingUp } from 'lucide-react';

export interface RecentActivity {
    id: string;
    name: string;
    type: string;
    distance: number;
    movingTime: number;
    startDate: string;
    averageHr?: number;
}

function getTimeAgo(dateString: string) {
    const activityDate = new Date(dateString);
    const ts = activityDate.getTime();
    if (!Number.isFinite(ts)) return '';
    const now = new Date();
    const diffMs = Math.max(0, now.getTime() - ts);
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 60) return `${diffMins} mins ago`;
    if (diffHours === 1) return `1 hour ago`;
    if (diffHours < 24) return `${diffHours} hours ago`;
    if (diffDays === 1) return `1 day ago`;
    return `${diffDays} days ago`;
}

function formatDurationShort(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
    const totalMins = Math.max(0, Math.round(seconds / 60));
    if (totalMins >= 60) {
        const h = Math.floor(totalMins / 60);
        const m = totalMins % 60;
        return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    return `${totalMins}m`;
}

interface ProactiveRunWidgetProps {
    activity: RecentActivity;
    onAutoFillChat: (_text: string) => void;
}

export default function ProactiveRunWidget({ activity, onAutoFillChat }: ProactiveRunWidgetProps) {
    if (!activity) return null;

    const upperType = (activity.type || '').toUpperCase();
    const isRide = upperType.includes('RIDE');
    const isSwim = upperType.includes('SWIM');
    const isStrength = upperType.includes('STRENGTH') || upperType.includes('WEIGHT') || upperType === 'WORKOUT';

    const distanceDisplay = isSwim
        ? `${Math.round(activity.distance)}`
        : (activity.distance / 1000).toFixed(1);
    const distanceUnit = isSwim ? 'm' : 'km';

    let secondLabel = 'Avg Pace';
    let secondValue = '-';
    let secondUnit = '/km';

    if (isStrength) {
        secondLabel = 'Duration';
        secondValue = formatDurationShort(activity.movingTime);
        secondUnit = '';
    } else if (isRide) {
        secondLabel = 'Avg Speed';
        secondValue = activity.movingTime > 0 && activity.distance > 0
            ? ((activity.distance / activity.movingTime) * 3.6).toFixed(1)
            : '-';
        secondUnit = 'km/h';
    } else if (isSwim) {
        secondLabel = 'Avg Pace';
        if (activity.distance > 0 && activity.movingTime > 0) {
            const totalSecs = Math.round(activity.movingTime / (activity.distance / 100));
            secondValue = `${Math.floor(totalSecs / 60)}:${(totalSecs % 60).toString().padStart(2, '0')}`;
        }
        secondUnit = '/100m';
    } else if (activity.distance > 0 && activity.movingTime > 0) {
        const totalSecs = Math.round(activity.movingTime / (activity.distance / 1000));
        secondValue = `${Math.floor(totalSecs / 60)}:${(totalSecs % 60).toString().padStart(2, '0')}`;
    }

    const sportNoun = isRide ? 'ride' : isSwim ? 'swim' : isStrength ? 'workout' : 'run';

    return (
        <div className="bg-background-secondary border border-line rounded-md p-4 hover:bg-surface-hover transition-colors group relative overflow-hidden">
            <div className="flex items-start justify-between mb-5">
                <div>
                    <h4 className="text-lg font-bold text-foreground mb-1">{activity.name}</h4>
                    <span className="text-sm text-foreground-muted">{getTimeAgo(activity.startDate)}</span>
                </div>
                <div className="w-10 h-10 rounded-md bg-background-tertiary flex items-center justify-center border border-line">
                    <TrendingUp className="w-5 h-5 text-accent-blue" />
                </div>
            </div>

            <div className="grid grid-cols-3 gap-2 mb-6">
                <div>
                    <p className="text-[10px] font-bold text-foreground-muted mb-1">{isStrength ? 'Session' : 'Distance'}</p>
                    <p className="text-lg font-bold font-mono tabular-nums text-foreground">
                        {isStrength ? 'Strength' : (
                            <>{distanceDisplay} <span className="text-sm text-foreground-muted font-normal">{distanceUnit}</span></>
                        )}
                    </p>
                </div>
                <div>
                    <p className="text-[10px] font-bold text-foreground-muted mb-1">{secondLabel}</p>
                    <p className="text-lg font-bold font-mono tabular-nums text-foreground">
                        {secondValue}{secondUnit ? <> <span className="text-sm text-foreground-muted font-normal">{secondUnit}</span></> : null}
                    </p>
                </div>
                <div>
                    <p className="text-[10px] font-bold text-foreground-muted mb-1">Avg HR</p>
                    <p className="text-lg font-bold font-mono tabular-nums text-negative">
                        {activity.averageHr ? Math.round(activity.averageHr) : '-'} <span className="text-sm text-foreground-muted font-normal">bpm</span>
                    </p>
                </div>
            </div>

            <button
                onClick={() => onAutoFillChat(`Can you analyze my execution and heart rate for my recent ${sportNoun} "${activity.name}"?`)}
                className="w-full flex items-center justify-center py-3 px-4 rounded-md bg-accent-blue/10 hover:bg-accent-blue/20 border border-accent-blue/30 text-accent-blue text-sm font-semibold transition-colors"
            >
                Ask AI to analyze session
            </button>
        </div>
    );
}
