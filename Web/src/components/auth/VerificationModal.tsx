
import { useState, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '@/components/ui/Modal';

interface VerificationModalProps {
    isOpen: boolean;
    onClose: () => void;
    email: string;
    onVerified: () => void;
}

export default function VerificationModal({ isOpen, onClose, email, onVerified }: VerificationModalProps) {
    const [code, setCode] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

    const handleCodeChange = (index: number, value: string) => {
        const newValue = value.toUpperCase();
        const currentCodeArray = code.split('').concat(Array(6).fill('')).slice(0, 6);

        // Handle paste event (values longer than 1 character)
        if (newValue.length > 1) {
            const pastedCode = newValue.slice(0, 6);
            setCode(pastedCode);
            if (pastedCode.length === 6) {
                inputRefs.current[5]?.focus();
            } else {
                inputRefs.current[pastedCode.length]?.focus();
            }
            return;
        }

        currentCodeArray[index] = newValue;
        const newCode = currentCodeArray.join('');
        setCode(newCode);

        if (newValue && index < 5) {
            inputRefs.current[index + 1]?.focus();
        }
    };

    const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Backspace' && !code[index] && index > 0) {
            inputRefs.current[index - 1]?.focus();
        }
    };

    if (!isOpen) return null;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsLoading(true);

        try {
            const res = await fetch('/api/auth/verify-email', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, code }),
            });

            const data = await res.json();

            if (!res.ok) {
                throw new Error(data.error || 'Verification failed');
            }

            toast.success('Email verified successfully!');
            onVerified();
        } catch (error: any) {
            toast.error(error.message);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} maxWidth="md" title="Verify email" hideCloseButton>
            <div className="text-center mb-6">
                <p className="text-foreground-secondary mt-2">
                    We sent a 6-character code to <span className="font-medium text-foreground">{email}</span>
                </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-6">
                <div className="flex justify-center gap-2">
                    {Array.from({ length: 6 }).map((_, i) => (
                        <input
                            key={i}
                            ref={(el) => { inputRefs.current[i] = el; }}
                            type="text"
                            aria-label={`Verification character ${i + 1} of 6`}
                            autoComplete={i === 0 ? 'one-time-code' : 'off'}
                            value={code[i] || ''}
                            onChange={(e) => handleCodeChange(i, e.target.value)}
                            onKeyDown={(e) => handleKeyDown(i, e)}
                            className="min-w-0 w-12 h-14 text-center font-mono text-2xl font-semibold bg-background-secondary border border-line rounded-md focus:ring-2 focus:ring-accent-orange outline-hidden uppercase transition-colors"
                            maxLength={6}
                        />
                    ))}
                </div>

                <div className="flex gap-3">
                    <button
                        type="button"
                        onClick={onClose}
                        className="flex-1 py-2.5 px-4 text-sm font-medium text-foreground bg-background-tertiary hover:bg-surface-hover rounded-md transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={isLoading || code.length !== 6}
                        className="flex-1 py-2.5 px-4 text-sm font-medium text-white bg-accent-orange hover:bg-accent-orange/90 disabled:opacity-50 disabled:text-foreground-muted disabled:cursor-not-allowed rounded-md transition-colors flex items-center justify-center gap-2"
                    >
                        {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                        Verify
                    </button>
                </div>
            </form>
        </Modal>
    );
}
