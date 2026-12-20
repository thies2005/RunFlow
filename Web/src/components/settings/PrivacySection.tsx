'use client';

import { useState } from 'react';
import { notifyPrivacyChange } from '@/lib/pwa/authCacheEviction';
import { useSession } from 'next-auth/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ShieldCheck, ShieldOff } from 'lucide-react';

const labels = {
    TERMS: 'Terms of Service',
    PRIVACY: 'Privacy Policy',
    HEALTH_DATA: 'Health Data Processing',
};
type Grants = Record<keyof typeof labels, boolean>;

export function PrivacySection({ onBack }: { onBack: () => void }) {
    const { data: session } = useSession();
    const userId = session?.user?.id;
    return userId ? <AccountPrivacy key={userId} userId={userId} onBack={onBack} /> : null;
}

function AccountPrivacy({ userId, onBack }: { userId: string; onBack: () => void }) {
    const queryKey = ['privacy-consents', userId];
    const consent = useQuery<Grants>({
        queryKey,
        staleTime: 0,
        refetchOnMount: 'always',
        queryFn: async () => {
            const response = await fetch('/api/user/consent', { cache: 'no-store' });
            if (!response.ok) throw new Error('Unable to check consent');
            const data = await response.json();
            if (data.userId !== userId || Object.keys(labels).some(key => typeof data.active?.[key] !== 'boolean')) {
                throw new Error('Invalid consent status');
            }
            return data.active;
        },
    });
    const [showWithdrawConfirm, setShowWithdrawConfirm] = useState(false);
    const [isWithdrawing, setIsWithdrawing] = useState(false);
    const [message, setMessage] = useState('');
    const queryClient = useQueryClient();

    return (
        <div className="p-5 space-y-5">
            <div className="flex items-center gap-2">
                <button aria-label="Back to settings" onClick={onBack} className="text-foreground-muted hover:text-foreground"><ChevronLeft className="w-4 h-4" /></button>
                <h3 className="text-lg font-bold text-foreground">Privacy & Consent</h3>
            </div>

            {consent.isError ? (
                <p role="alert">Unable to verify consent. <button className="underline" onClick={() => consent.refetch()}>Retry</button></p>
            ) : consent.isPending || consent.isFetching ? (
                <p role="status">Checking consent…</p>
            ) : (
                <div className="bg-surface border border-line rounded-md p-4 space-y-3">
                    {Object.entries(labels).map(([key, label]) => {
                        const granted = consent.data[key as keyof Grants];
                        const Icon = granted ? ShieldCheck : ShieldOff;
                        return (
                            <div key={key} className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <Icon className={granted ? 'w-4 h-4 text-positive' : 'w-4 h-4 text-foreground-muted'} />
                                    <span className="text-sm text-foreground">{label}</span>
                                </div>
                                <span className="text-xs text-foreground">
                                    {granted ? (key === 'HEALTH_DATA' ? 'Granted' : 'Accepted') : 'Not granted'}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}

            {!consent.isFetching && consent.isSuccess && consent.data.HEALTH_DATA && (
                !showWithdrawConfirm ? (
                    <button onClick={() => setShowWithdrawConfirm(true)} className="w-full py-2.5 border border-accent-orange/30 text-accent-orange rounded-md hover:bg-accent-orange/10 text-xs flex items-center justify-center gap-2">
                        <ShieldOff className="w-3.5 h-3.5" /> Withdraw Health Data Consent
                    </button>
                ) : (
                    <div className="bg-accent-orange/10 border border-accent-orange/20 rounded-md p-4">
                        <p className="text-foreground-secondary text-xs mb-3 leading-relaxed">
                            <strong>Warning:</strong> Withdrawing health data consent will permanently delete all your activities, fitness metrics, health logs, supplements, and nutrition data.
                        </p>
                        <div className="flex gap-2">
                            <button onClick={() => setShowWithdrawConfirm(false)} className="flex-1 py-2 bg-background-tertiary text-foreground text-xs rounded-md hover:bg-surface-hover">Cancel</button>
                            <button
                                onClick={async () => {
                                    setIsWithdrawing(true);
                                    try {
                                        const res = await fetch('/api/user/consent', {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
                                            body: JSON.stringify({ consentType: 'HEALTH_DATA', action: 'WITHDRAWN', expectedUserId: userId }),
                                        });
                                        if (res.status === 409) {
                                            setMessage('Failed to withdraw consent. Account changed. Reload this page.');
                                            return;
                                        }
                                        if (!res.ok) throw new Error('Failed');
                                        notifyPrivacyChange('withdrawal', userId);
                                        queryClient.setQueryData(queryKey, { ...consent.data, HEALTH_DATA: false });
                                        setShowWithdrawConfirm(false);
                                        setMessage('Consent withdrawn. Health data deleted.');
                                        queryClient.invalidateQueries();
                                    } catch {
                                        const latest = await consent.refetch();
                                        if (latest.isSuccess && !latest.data.HEALTH_DATA) {
                                            notifyPrivacyChange('withdrawal', userId);
                                            void queryClient.invalidateQueries();
                                        }
                                        setMessage(latest.isSuccess && !latest.data.HEALTH_DATA
                                            ? 'Consent withdrawn. Health data deleted.'
                                            : 'Unable to confirm withdrawal. Check your connection and retry.');
                                    } finally {
                                        setIsWithdrawing(false);
                                    }
                                }}
                                disabled={isWithdrawing}
                                className="flex-1 py-2 bg-accent-orange hover:bg-accent-orange/90 text-white text-xs rounded-lg flex items-center justify-center gap-1 font-medium"
                            >
                                {isWithdrawing ? 'Processing...' : 'Confirm'}
                            </button>
                        </div>
                    </div>
                )
            )}

            {message && <p role="status" className={`text-sm ${message.includes('Failed') ? 'text-negative' : 'text-positive'}`}>{message}</p>}
        </div>
    );
}
