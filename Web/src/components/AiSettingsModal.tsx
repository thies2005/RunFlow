'use client';

import { useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Save,
    AlertCircle,
    Sliders,
    Key,
    Eye,
    EyeOff,
    Check,
    Loader2,
    Info,
    Zap,
    CheckCircle,
    XCircle,
} from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';

interface AiSettingsModalProps {
    isOpen: boolean;
    onClose: () => void;
}

interface AiSettings {
    adminAllowed: boolean;
    aiEnabled: boolean;
    hasCustomApiKey: boolean;
    customBaseUrl: string | null;
    customModel: string | null;
    feedbackMode: string;
    accessFitnessMetrics: boolean;
    accessActivityHistory: boolean;
    accessHeartRateData: boolean;
    accessGoals: boolean;
    accessTrainingPlan: boolean;
    accessPerformance: boolean;
    accessBiometrics: boolean;
    accessAllActivities: boolean;
    accessActivityLogs: boolean;
    accessNutritionLogs: boolean;
    customPromptAddition: string | null;
}

interface UsageInfo {
    messagesUsedToday: number;
    messagesUsedThisMonth: number;
    dailyLimit: number;
    monthlyLimit: number;
    canUse: boolean;
}

const DATA_ACCESS_OPTIONS = [
    {
        key: 'accessFitnessMetrics',
        label: 'Fitness Metrics',
        description: 'CTL, ATL, TSB (training load & form)',
    },
    {
        key: 'accessActivityHistory',
        label: 'Recent Activity',
        description: 'Your recent runs, distances, and times (Last 20)',
    },
    {
        key: 'accessHeartRateData',
        label: 'Heart Rate Data',
        description: 'HR zones, average & max HR',
    },
    {
        key: 'accessGoals',
        label: 'Goals & Races',
        description: 'Your race goals and targets',
    },
    {
        key: 'accessTrainingPlan',
        label: 'Training Plan',
        description: 'Scheduled workouts and progress',
    },
    {
        key: 'accessPerformance',
        label: 'Performance',
        description: 'VDOT and race predictions',
    },
    {
        key: 'accessBiometrics',
        label: 'Biometrics',
        description: 'Weight, height, age',
    },
    {
        key: 'accessAllActivities',
        label: 'All Activity History (Live Tool Search)',
        description: 'Allow AI tools to search older activities, compare workouts, and compute multi-month decoupling trends',
    },
    {
        key: 'accessActivityLogs',
        label: 'Activity Logs (Read Only)',
        description: 'Allows AI to see recent runs and workouts for proactive suggestions',
    },
    {
        key: 'accessNutritionLogs',
        label: 'Nutrition Logs (Read & Write)',
        description: 'Allows AI to see macros and log meals via Calorie Snap',
    },
];

const FEEDBACK_MODES = [
    { value: 'off', label: 'Off', description: 'No automatic feedback' },
    { value: 'on_demand', label: 'On Demand', description: 'Generate when you request it' },
    { value: 'auto', label: 'Automatic', description: 'Generate after each sync' },
    { value: 'both', label: 'Both', description: 'Auto-generate + on-demand refresh' },
];

export default function AiSettingsModal({ isOpen, onClose }: AiSettingsModalProps) {
    const queryClient = useQueryClient();

    // Form state
    const [customBaseUrl, setCustomBaseUrl] = useState('');
    const [customApiKey, setCustomApiKey] = useState('');
    const [customModel, setCustomModel] = useState('');
    const [showApiKey, setShowApiKey] = useState(false);
    const [aiEnabled, setAiEnabled] = useState(false);
    const [feedbackMode, setFeedbackMode] = useState('on_demand');
    const [dataAccess, setDataAccess] = useState<Record<string, boolean>>({});
    const [customPrompt, setCustomPrompt] = useState('');
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');

    // API key testing state
    const [testingKey, setTestingKey] = useState(false);
    const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

    // Fetch current settings
    const { data, isLoading, isError } = useQuery({
        queryKey: ['ai-settings'],
        queryFn: async () => {
            const res = await fetch('/api/ai/settings');
            if (!res.ok) throw new Error('Failed to fetch settings');
            return res.json() as Promise<{
                settings: AiSettings;
                usage: UsageInfo;
                isByok: boolean;
                limits: { dailyLimit: number; monthlyLimit: number };
            }>;
        },
        enabled: isOpen,
    });

    useEffect(() => {
        if (!isOpen) {
            setCustomApiKey('');
            setShowApiKey(false);
            setTestResult(null);
        }
    }, [isOpen]);

    // Initialize form when data loads
    useEffect(() => {
        if (data?.settings) {
            const s = data.settings;
            setAiEnabled(s.aiEnabled);
            setCustomBaseUrl(s.customBaseUrl || '');
            setCustomModel(s.customModel || '');
            setFeedbackMode(s.feedbackMode);
            setCustomPrompt(s.customPromptAddition || '');
            setDataAccess({
                accessFitnessMetrics: s.accessFitnessMetrics,
                accessActivityHistory: s.accessActivityHistory,
                accessHeartRateData: s.accessHeartRateData,
                accessGoals: s.accessGoals,
                accessTrainingPlan: s.accessTrainingPlan,
                accessPerformance: s.accessPerformance,
                accessBiometrics: s.accessBiometrics,
                accessAllActivities: s.accessAllActivities,
                accessActivityLogs: s.accessActivityLogs,
                accessNutritionLogs: s.accessNutritionLogs,
            });
            // Don't populate API key for security
            setCustomApiKey('');
        }
    }, [data]);

    // Save mutation
    const saveMutation = useMutation({
        mutationFn: async (updates: Record<string, unknown>) => {
            const res = await fetch('/api/ai/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates),
            });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Failed to save settings');
            }
            return res.json();
        },
        onSuccess: () => {
            setCustomApiKey('');
            setShowApiKey(false);
            setTestResult(null);
            setSuccess('Settings saved!');
            setError('');
            queryClient.invalidateQueries({ queryKey: ['ai-settings'] });
            setTimeout(() => setSuccess(''), 3000);
        },
        onError: (err: Error) => {
            setError(err.message);
            setSuccess('');
        },
    });

    const validBaseUrl = !customBaseUrl.trim() || (() => {
        try { const url = new URL(customBaseUrl); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
    })();

    const handleSave = () => {
        if (!validBaseUrl) { setError('Enter a valid HTTPS provider URL without credentials.'); return; }
        const updates: Record<string, unknown> = {
            aiEnabled,
            feedbackMode,
            customPromptAddition: customPrompt || null,
            ...dataAccess,
        };

        // Only send API key if user entered a new one
        if (customApiKey) {
            updates.customApiKey = customApiKey;
            updates.customBaseUrl = customBaseUrl || 'https://api.openai.com/v1';
            updates.customModel = customModel || 'gpt-4o-mini';
        } else if (data?.settings && customBaseUrl !== data?.settings?.customBaseUrl) {
            updates.customBaseUrl = customBaseUrl || null;
        }
        if (!customApiKey && data?.settings && customModel !== data?.settings?.customModel) {
            updates.customModel = customModel || null;
        }

        saveMutation.mutate(updates);
    };

    const handleRemoveApiKey = () => {
        saveMutation.mutate({
            customApiKey: null,
            customBaseUrl: null,
            customModel: null,
        });
    };

    const toggleAllAccess = (enabled: boolean) => {
        const newAccess: Record<string, boolean> = {};
        DATA_ACCESS_OPTIONS.forEach((opt) => {
            newAccess[opt.key] = enabled;
        });
        setDataAccess(newAccess);
    };

    const handleTestApiKey = async () => {
        if (!validBaseUrl) { setTestResult({ success: false, message: 'Enter a valid HTTPS provider URL without credentials.' }); return; }
        if (!customApiKey) {
            setTestResult({ success: false, message: 'Please enter an API key to test' });
            return;
        }

        setTestingKey(true);
        setTestResult(null);

        try {
            const res = await fetch('/api/ai/test-key', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    apiKey: customApiKey,
                    baseUrl: customBaseUrl || 'https://api.openai.com/v1',
                    model: customModel || 'gpt-4o-mini',
                }),
            });

            const data = await res.json();

            if (data.success) {
                setTestResult({ success: true, message: `✓ API key works! Model: ${data.model}` });
            } else {
                setTestResult({ success: false, message: data.error || 'API key test failed' });
            }
        } catch {
            setTestResult({ success: false, message: 'Connection error - check your base URL' });
        } finally {
            setTestingKey(false);
        }
    };

    if (!isOpen) return null;

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title="AI Features"
            icon={<Sliders className="w-6 h-6 text-accent-orange" aria-hidden="true" />}
            maxWidth="lg"
        >
            <div className="flex flex-col max-h-[75vh]">
                {/* Content */}
                <div className="flex-1 overflow-y-auto pr-2 space-y-6">
                    {isLoading ? (
                        <div className="flex items-center justify-center py-12">
                            <Loader2 className="w-8 h-8 text-accent-orange animate-spin" />
                        </div>
                    ) : isError ? (
                        <p role="alert" className="text-sm text-negative">Unable to load AI access settings. Close and try again.</p>
                    ) : (
                        <>
                            {/* Master Toggle */}
                            <div className={`p-4 rounded-md border transition-all ${data?.settings?.adminAllowed
                                ? aiEnabled
                                    ? 'bg-accent-orange/10 border-accent-orange/50'
                                    : 'bg-background-tertiary border-line'
                                : 'bg-negative/5 border-negative/30 grayscale'
                                }`}>
                                <div className="flex items-center justify-between gap-4">
                                    <div className="flex-1">
                                        <h3 className={`font-semibold ${!data?.settings?.adminAllowed ? 'text-foreground-muted' : 'text-foreground'}`}>
                                            Enable AI Features
                                        </h3>
                                        <p className="text-xs text-foreground-muted mt-1">
                                            {data?.settings?.adminAllowed
                                                ? 'Toggle all AI coaching and activity analysis features'
                                                : 'AI access has not been granted by an administrator.'}
                                        </p>
                                    </div>
                                    <button
                                        onClick={() => setAiEnabled(!aiEnabled)} role="switch" aria-checked={aiEnabled} aria-label="Enable AI features"
                                        disabled={!data?.settings?.adminAllowed}
                                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-hidden ${aiEnabled ? 'bg-accent-orange' : 'bg-foreground/15'
                                            } ${!data?.settings?.adminAllowed ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                                    >
                                        <span
                                            className={`${aiEnabled ? 'translate-x-6' : 'translate-x-1'
                                                } inline-block h-4 w-4 transform rounded-full bg-background transition-transform`}
                                        />
                                    </button>
                                </div>

                                {!data?.settings?.adminAllowed && (
                                    <div className="mt-3 flex items-start gap-2 text-[11px] text-workout-tempo bg-workout-tempo/10 p-2 rounded-md border border-workout-tempo/30">
                                        <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                                        <span>Contact your administrator to request AI access. Once granted, you can enable the shared service or configure a personal provider key.</span>
                                    </div>
                                )}
                            </div>

                            {data?.settings?.adminAllowed && <div className="space-y-6">

                                {/* Usage Stats (if enabled and not using own key) */}
                                {data?.settings?.aiEnabled && !data.isByok && data.usage && (
                                    <div className="bg-background-tertiary rounded-md p-4">
                                        <h3 className="text-sm font-medium text-foreground-muted mb-2">Usage</h3>
                                        <div className="grid grid-cols-2 gap-4 text-sm">
                                            <div>
                                                <p className="text-foreground-muted">Today</p>
                                                <p className="text-foreground font-mono tabular-nums">
                                                    {data?.usage.messagesUsedToday} / {data?.usage.dailyLimit}
                                                </p>
                                            </div>
                                            <div>
                                                <p className="text-foreground-muted">This Month</p>
                                                <p className="text-foreground font-mono tabular-nums">
                                                    {data?.usage.messagesUsedThisMonth} / {data?.usage.monthlyLimit}
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* API Key Section */}
                                <div className="space-y-3">
                                    <h3 className="text-sm font-medium text-foreground-muted flex items-center gap-2">
                                        <Key className="w-4 h-4" />
                                        Your API Key (Optional)
                                    </h3>
                                    <p className="text-xs text-foreground-muted">
                                        Optionally use your own OpenAI-compatible provider. Provider charges and limits may apply.
                                    </p>

                                    <div className="space-y-2">
                                        <div className="flex flex-wrap gap-2 mb-1">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCustomBaseUrl('https://api.openai.com/v1');
                                                    setCustomModel('gpt-4o-mini');
                                                }}
                                                className="text-xs px-2 py-0.5 bg-background-tertiary hover:bg-surface-hover text-foreground-muted rounded border border-line transition"
                                            >
                                                OpenAI Preset
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCustomBaseUrl('https://integrate.api.nvidia.com/v1');
                                                    setCustomModel('moonshotai/kimi-k2.5');
                                                }}
                                                className="text-xs px-2 py-0.5 bg-background-tertiary hover:bg-surface-hover text-foreground-muted rounded border border-line transition"
                                            >
                                                NVIDIA (Kimi) Preset
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCustomBaseUrl('https://open.bigmodel.cn/api/paas/v4');
                                                    setCustomModel('glm-4-plus');
                                                }}
                                                className="text-xs px-2 py-0.5 bg-background-tertiary hover:bg-surface-hover text-foreground-muted rounded border border-line transition"
                                            >
                                                Zhipu AI (GLM) Preset
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCustomBaseUrl('https://openrouter.ai/api/v1');
                                                    setCustomModel('deepseek/deepseek-r1:free');
                                                }}
                                                className="text-xs px-2 py-0.5 bg-background-tertiary hover:bg-surface-hover text-foreground-muted rounded border border-line transition"
                                            >
                                                OpenRouter Preset
                                            </button>
                                        </div>

                                        <Input
                                            id="customBaseUrl" label="Provider base URL" name="ai-provider-base-url" autoComplete="off" aria-invalid={!validBaseUrl} aria-describedby={!validBaseUrl ? "provider-url-error" : undefined}
                                            type="url"
                                            placeholder="Base URL (default: https://api.openai.com/v1)"
                                            value={customBaseUrl}
                                            onChange={(e) => setCustomBaseUrl(e.target.value)}
                                            className="!bg-background-tertiary border-line"
                                        />

                                        {!validBaseUrl && <p id="provider-url-error" role="alert" className="text-sm text-negative">Enter a valid HTTPS URL without credentials.</p>}
                                        <div className="relative">
                                            <label htmlFor="customApiKey" className="block text-sm font-medium mb-1">Provider API key</label>
                                            <input
                                                id="customApiKey" name="ai-provider-secret" autoComplete="new-password"
                                                type={showApiKey ? 'text' : 'password'}
                                                placeholder={data?.settings?.hasCustomApiKey ? '••••••••••••••••' : 'API Key'}
                                                value={customApiKey}
                                                onChange={(e) => setCustomApiKey(e.target.value)}
                                                className="w-full bg-background-tertiary border border-line rounded-md px-3 py-2 pr-10 text-foreground text-sm focus:border-accent-orange focus:outline-hidden"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => setShowApiKey(!showApiKey)} aria-label={showApiKey ? "Hide API key" : "Show API key"} aria-pressed={showApiKey}
                                                className="absolute right-2 bottom-2.5 text-foreground-muted hover:text-foreground-muted"
                                            >
                                                {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                            </button>
                                        </div>

                                        <Input
                                            id="customModel" label="Provider model" name="ai-provider-model" autoComplete="off"
                                            type="text"
                                            placeholder="Model (default: gpt-4o-mini)"
                                            value={customModel}
                                            onChange={(e) => setCustomModel(e.target.value)}
                                            className="!bg-background-tertiary border-line"
                                        />

                                        {/* Test API Key Button */}
                                        <button
                                            onClick={handleTestApiKey}
                                            disabled={testingKey || !customApiKey || !validBaseUrl || !aiEnabled}
                                            className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-foreground hover:bg-foreground/85 disabled:bg-foreground/15 disabled:text-foreground-muted text-background rounded-md text-sm font-medium transition"
                                        >
                                            {testingKey ? (
                                                <>
                                                    <Loader2 className="w-4 h-4 animate-spin" />
                                                    Testing...
                                                </>
                                            ) : (
                                                <>
                                                    <Zap className="w-4 h-4" />
                                                    Test API Key
                                                </>
                                            )}
                                        </button>

                                        {/* Test Result Feedback */}
                                        {testResult && (
                                            <div className={`flex items-center gap-2 text-sm p-2 rounded-md ${testResult.success
                                                ? 'bg-positive/10 text-positive border border-positive/30'
                                                : 'bg-negative/10 text-negative border border-negative/30'
                                                }`}>
                                                {testResult.success ? (
                                                    <CheckCircle className="w-4 h-4 flex-shrink-0" />
                                                ) : (
                                                    <XCircle className="w-4 h-4 flex-shrink-0" />
                                                )}
                                                <span>{testResult.message}</span>
                                            </div>
                                        )}
                                    </div>

                                    {data?.settings?.hasCustomApiKey && (
                                        <button
                                            onClick={handleRemoveApiKey}
                                            className="text-xs text-negative hover:text-negative"
                                        >
                                            Remove my API key
                                        </button>
                                    )}
                                </div>

                                {/* Data Access Section */}
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between">
                                        <h3 className="text-sm font-medium text-foreground-muted">Data Access</h3>
                                        <div className="flex gap-2">
                                            <button
                                                onClick={() => toggleAllAccess(true)}
                                                className="text-xs text-accent-orange hover:text-accent-orange/80"
                                            >
                                                Enable All
                                            </button>
                                            <span className="text-foreground-secondary">|</span>
                                            <button
                                                onClick={() => toggleAllAccess(false)}
                                                className="text-xs text-foreground-muted hover:text-foreground-muted"
                                            >
                                                Disable All
                                            </button>
                                        </div>
                                    </div>
                                    <p className="text-xs text-foreground-muted">
                                        Choose what data the AI coach can access
                                    </p>

                                    <div className="space-y-2">
                                        {DATA_ACCESS_OPTIONS.map((option) => (
                                            <label
                                                key={option.key}
                                                className="flex items-start gap-3 p-2 rounded-md hover:bg-surface-hover cursor-pointer"
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={dataAccess[option.key] || false}
                                                    onChange={(e) =>
                                                        setDataAccess((prev) => ({
                                                            ...prev,
                                                            [option.key]: e.target.checked,
                                                        }))
                                                    }
                                                    className="mt-1 w-4 h-4 rounded border-line bg-background-tertiary text-accent-orange focus:ring-accent-orange"
                                                />
                                                <div>
                                                    <p className="text-sm text-foreground">{option.label}</p>
                                                    <p className="text-xs text-foreground-muted">{option.description}</p>
                                                </div>
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                {/* Feedback Mode Section */}
                                <div className="space-y-3">
                                    <h3 className="text-sm font-medium text-foreground-muted">Activity Feedback</h3>
                                    <p className="text-xs text-foreground-muted">
                                        When should AI analyze your activities?
                                    </p>

                                    <div className="grid grid-cols-2 gap-2">
                                        {FEEDBACK_MODES.map((mode) => (
                                            <button
                                                key={mode.value}
                                                onClick={() => setFeedbackMode(mode.value)}
                                                aria-pressed={feedbackMode === mode.value}
                                                className={`p-3 rounded-md border text-left transition-colors ${feedbackMode === mode.value
                                                    ? 'border-accent-orange bg-accent-orange/10'
                                                    : 'border-line hover:border-line-strong'
                                                    }`}
                                            >
                                                <p className={`text-sm font-medium ${feedbackMode === mode.value ? 'text-accent-orange' : 'text-foreground'
                                                    }`}>
                                                    {mode.label}
                                                </p>
                                                <p className="text-xs text-foreground-muted">{mode.description}</p>
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {/* Custom Prompt Section */}
                                <div className="space-y-3">
                                    <h3 className="text-sm font-medium text-foreground-muted flex items-center gap-2">
                                        Custom Instructions
                                        <Info className="w-4 h-4 text-foreground-muted" />
                                    </h3>
                                    <p className="text-xs text-foreground-muted">
                                        Add context about your training (e.g., injuries, preferences)
                                    </p>
                                    <Textarea
                                        id="customPrompt"
                                        value={customPrompt}
                                        onChange={(e) => setCustomPrompt(e.target.value)}
                                        placeholder="I'm recovering from a knee injury and should avoid high-intensity work..."
                                        rows={3}
                                        className="!bg-background-tertiary border-line"
                                    />
                                </div>

                                {/* Error/Success Messages */}
                                {error && (
                                    <div className="flex items-center gap-2 text-negative text-sm bg-negative/10 p-3 rounded-md">
                                        <AlertCircle className="w-4 h-4" />
                                        {error}
                                    </div>
                                )}
                                {success && (
                                    <div className="flex items-center gap-2 text-positive text-sm bg-positive/10 p-3 rounded-md">
                                        <Check className="w-4 h-4" />
                                        {success}
                                    </div>
                                )}
                            </div>}
                        </>
                    )}
                </div>

                {/* Footer */}
                <div className="pt-4 mt-6 border-t border-glass-border flex justify-end gap-3">
                    <button
                        onClick={onClose}
                        className="px-4 py-2 text-foreground-muted hover:text-foreground transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={saveMutation.isPending || !validBaseUrl || !data?.settings?.adminAllowed}
                        className="px-4 py-2 bg-foreground hover:bg-foreground/85 text-background rounded-md flex items-center gap-2 disabled:opacity-50 transition-colors"
                    >
                        {saveMutation.isPending ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                            <Save className="w-4 h-4" />
                        )}
                        Save Settings
                    </button>
                </div>
            </div>
        </Modal>
    );
}
