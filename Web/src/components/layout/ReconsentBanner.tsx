'use client';

import { useState, useEffect, useRef } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { evictAuthBoundCaches } from '@/lib/pwa/authCacheEviction';
import { signOut, useSession } from 'next-auth/react';
import { CheckCircle, Shield } from 'lucide-react';
import Link from 'next/link';
import { POLICY_VERSIONS } from '@/lib/policyVersion';

export default function ReconsentBanner({ onActiveChange }: { onActiveChange?: (active: boolean) => void }) {
    const pathname = usePathname();
    const search = useSearchParams();
    const managingAccount = pathname === '/settings' && search.get('tab') === 'app-settings';
    const isPolicyPage =
        pathname === '/terms' ||
        pathname?.startsWith('/terms/') ||
        pathname === '/privacy' ||
        pathname?.startsWith('/privacy/');
    const { data: session, status } = useSession();
    const [checkFailed, setCheckFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [needsConsent, setNeedsConsent] = useState(false);
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        onActiveChange?.(!loading && (needsConsent || checkFailed));
    }, [loading, needsConsent, checkFailed, onActiveChange]);

    // Checkboxes
    const [termsAccepted, setTermsAccepted] = useState(false);
    const [privacyAccepted, setPrivacyAccepted] = useState(false);
    const [healthAccepted, setHealthAccepted] = useState(false);
    const [ageAccepted, setAgeAccepted] = useState(false);

    useEffect(() => {
        const checkConsentStatus = async () => {
            if (status !== 'authenticated') {
                setLoading(false);
                return;
            }

            setLoading(true);
            setCheckFailed(false);
            const userKey = session?.user?.id || session?.user?.email;
            const policyStamp = Object.values(POLICY_VERSIONS).join('|');
            const cacheKey = userKey ? `runflow-consent-ok:${userKey}:${policyStamp}` : null;
            if (cacheKey) {
                try {
                    if (sessionStorage.getItem(cacheKey) === '1') {
                        setLoading(false);
                        return;
                    }
                } catch {
                    // Ignore storage errors
                }
            }

            try {
                const res = await fetch('/api/user/consent/check');
                if (!res.ok) throw new Error('Unable to verify consent');
                const data = await res.json();
                if (typeof data.needsReconsent !== 'boolean') throw new Error('Invalid consent status');

                if (data.needsReconsent) {
                    setNeedsConsent(true);
                } else if (cacheKey) {
                    try {
                        sessionStorage.setItem(cacheKey, '1');
                    } catch {
                        // Ignore storage errors
                    }
                }
            } catch {
                setCheckFailed(true);
            } finally {
                setLoading(false);
            }
        };

        checkConsentStatus();
    }, [status, session?.user?.id, session?.user?.email, attempt]);

    const handleAcceptAll = async () => {
        setSubmitting(true);
        setError(null);
        try {
            const consentTypes = ['TERMS', 'PRIVACY', 'HEALTH_DATA', 'AGE_REQUIREMENT'];

            // Prepare payload for a single batch request
            const consents = consentTypes.map(type => ({
                consentType: type,
                action: 'GRANTED'
            }));

            const response = await fetch('/api/user/consent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ consents, expectedUserId: session?.user?.id }),
            });

            if (response.status === 409) {
                setError('Your account changed. Reload this page before confirming permissions.');
                return;
            }
            if (!response.ok) {
                throw new Error('Failed to update consents');
            }

            const userKey = session?.user?.id || session?.user?.email;
            if (userKey) {
                try {
                    sessionStorage.setItem(`runflow-consent-ok:${userKey}:${Object.values(POLICY_VERSIONS).join('|')}`, '1');
                } catch {
                    // Ignore storage errors
                }
            }

            setNeedsConsent(false);
        } catch (err) {
            console.error('Failed to submit re-consent:', err);
            setError('A network error occurred. Please check your connection and try again.');
        } finally {
            setSubmitting(false);
        }
    };

    const dialogRef = useRef<HTMLDialogElement>(null);
    const showDialog = !loading && (needsConsent || checkFailed) && !isPolicyPage && !managingAccount && status === 'authenticated';
    useEffect(() => {
        const dialog = dialogRef.current;
        if (!showDialog || !dialog) return;
        dialog.showModal();
        return () => dialog.close();
    }, [showDialog]);

    if (managingAccount || loading || (!needsConsent && !checkFailed) || status !== 'authenticated') return null;

    if (isPolicyPage) {
        return (
            <div className="fixed inset-x-0 bottom-0 z-50 px-4 py-3 pb-safe bg-background-secondary border-t border-line shadow-lg">
                <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-sm text-foreground">
                        <Shield className="w-4 h-4 text-accent-orange shrink-0" />
                        <span>Reviewing policy details. Return to complete your consent.</span>
                    </div>
                    <Link
                        href="/"
                        className="bg-accent-orange hover:bg-accent-orange/90 text-white text-xs font-medium py-2 px-4 rounded-md transition-colors"
                    >
                        Return to RunFlow
                    </Link>
                </div>
            </div>
        );
    }

    const allAccepted = termsAccepted && privacyAccepted && healthAccepted && ageAccepted;

    return (
        <dialog
            ref={dialogRef}
            onCancel={event => event.preventDefault()}
            aria-modal="true"
            aria-label="Important Legal Update (GDPR Compliance)"
            className="fixed inset-x-0 top-auto bottom-0 m-0 max-w-none w-full max-h-[95dvh] overflow-y-auto p-4 pb-safe text-foreground bg-background-secondary border-y border-line backdrop:bg-black/40"
        >
            <div className="max-w-4xl mx-auto">
                <div className="flex flex-col md:flex-row gap-6 items-start md:items-center">

                    {checkFailed ? (
                        <p role="alert">We could not verify your consent. Check your connection and try again.</p>
                    ) : <>
                    <div className="flex-1 space-y-2">
                        <div className="flex items-center gap-2 text-accent-orange font-semibold">
                            <Shield className="w-5 h-5" />
                            <h3>Important Legal Update (GDPR Compliance)</h3>
                        </div>
                        <p className="text-sm text-foreground-muted">
                            To continue using RunFlow, we require your explicit consent to our updated policies regarding your personal training data.
                        </p>
                        {error && (
                            <p role="alert" className="text-sm text-negative mt-1">{error}</p>
                        )}
                    </div>

                    <div className="flex-1 w-full space-y-3 bg-background-tertiary p-4 rounded-md border border-line">
                        <label className="flex items-start gap-3 cursor-pointer group">
                            <div className="relative flex items-start pt-0.5">
                                <input type="checkbox" className="peer sr-only" checked={termsAccepted} onChange={(e) => setTermsAccepted(e.target.checked)} />
                                <div className="w-5 h-5 rounded-sm border border-line-strong peer-focus:border-accent-orange peer-checked:bg-accent-orange peer-checked:border-accent-orange transition-colors flex items-center justify-center">
                                    <svg className={`w-3.5 h-3.5 text-white transition-opacity ${termsAccepted ? 'opacity-100' : 'opacity-0'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                </div>
                            </div>
                            <span className="text-xs text-foreground-muted leading-tight">
                                I accept the updated <Link href="/terms" className="text-accent-orange hover:underline">Terms of Service</Link>.
                            </span>
                        </label>

                        <label className="flex items-start gap-3 cursor-pointer group">
                            <div className="relative flex items-start pt-0.5">
                                <input type="checkbox" className="peer sr-only" checked={privacyAccepted} onChange={(e) => setPrivacyAccepted(e.target.checked)} />
                                <div className="w-5 h-5 rounded-sm border border-line-strong peer-focus:border-accent-orange peer-checked:bg-accent-orange peer-checked:border-accent-orange transition-colors flex items-center justify-center">
                                    <svg className={`w-3.5 h-3.5 text-white transition-opacity ${privacyAccepted ? 'opacity-100' : 'opacity-0'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                </div>
                            </div>
                            <span className="text-xs text-foreground-muted leading-tight">
                                I accept the updated <Link href="/privacy" className="text-accent-orange hover:underline">Privacy Policy</Link>.
                            </span>
                        </label>

                        <label className="flex items-start gap-3 cursor-pointer group">
                            <div className="relative flex items-start pt-0.5">
                                <input type="checkbox" className="peer sr-only" checked={healthAccepted} onChange={(e) => setHealthAccepted(e.target.checked)} />
                                <div className="w-5 h-5 rounded-sm border border-line-strong peer-focus:border-accent-orange peer-checked:bg-accent-orange peer-checked:border-accent-orange transition-colors flex items-center justify-center">
                                    <svg className={`w-3.5 h-3.5 text-white transition-opacity ${healthAccepted ? 'opacity-100' : 'opacity-0'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                </div>
                            </div>
                            <span className="text-xs text-foreground-muted leading-tight">
                                I consent to the processing of my health and fitness data (GDPR Art. 9) for analytics.
                            </span>
                        </label>

                        <label className="flex items-start gap-3 cursor-pointer group">
                            <div className="relative flex items-start pt-0.5">
                                <input type="checkbox" className="peer sr-only" checked={ageAccepted} onChange={(e) => setAgeAccepted(e.target.checked)} />
                                <div className="w-5 h-5 rounded-sm border border-line-strong peer-focus:border-accent-orange peer-checked:bg-accent-orange peer-checked:border-accent-orange transition-colors flex items-center justify-center">
                                    <svg className={`w-3.5 h-3.5 text-white transition-opacity ${ageAccepted ? 'opacity-100' : 'opacity-0'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                </div>
                            </div>
                            <span className="text-xs text-foreground-muted leading-tight">
                                I confirm I am at least 16 years old.
                            </span>
                        </label>
                    </div>

                    </>}
                    <div className="flex-shrink-0 flex flex-col items-center gap-2">
                        {checkFailed ? (
                            <button type="button" className="btn-primary px-4 py-2" onClick={() => setAttempt(n => n + 1)}>Retry</button>
                        ) : <button
                            onClick={handleAcceptAll}
                            disabled={submitting || !allAccepted}
                            className="bg-accent-orange hover:bg-accent-orange/90 text-white font-medium py-3 px-6 rounded-md transition-colors flex items-center justify-center gap-2 min-w-[160px] disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {submitting ? 'Updating...' : 'Accept & Continue'}
                            {!submitting && <CheckCircle className="w-4 h-4" />}
                        </button>}
                        <Link className="text-sm underline" href="/settings?tab=app-settings">Manage account and data</Link>
                        <button type="button" disabled={submitting} className="px-4 py-2 text-sm underline"
                            onClick={async () => {
                                await evictAuthBoundCaches();
                                await signOut({ callbackUrl: '/login' });
                            }}>
                            Sign out
                        </button>
                    </div>

                </div>
            </div>
        </dialog>
    );
}
