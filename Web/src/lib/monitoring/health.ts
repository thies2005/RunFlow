import { prisma } from '../db';
import { getRealTimeStats } from './request-tracker';

export interface HealthCheckResult {
    status: 'healthy' | 'unhealthy';
    timestamp: string;
    checks: {
        database: {
            status: 'healthy' | 'unhealthy';
            latency?: number;
            error?: string;
        };
        strava: {
            status: 'healthy' | 'unhealthy';
            error?: string;
        };
        aiProviders: {
            status: 'healthy' | 'degraded' | 'unhealthy';
            activeProviders?: number;
            error?: string;
        };
        memory: {
            status: 'healthy' | 'unhealthy';
            usedMB: number;
            totalMB: number;
            percentage: number;
        };
    };
}

interface MetricEntry {
    timestamp: number;
    responseTime: number;
    error: boolean;
}

const metricsBuffer: MetricEntry[] = [];
const MAX_METRICS = 1000;
const METRICS_TTL = 5 * 60 * 1000;

const startTime = Date.now();

export async function checkDatabaseHealth(): Promise<{ status: 'healthy' | 'unhealthy'; latency?: number; error?: string }> {
    const start = Date.now();

    try {
        await prisma.$queryRaw`SELECT 1`;
        const latency = Date.now() - start;

        if (latency > 5000) {
            return { status: 'unhealthy', latency, error: `Database latency too high: ${latency}ms` };
        }

        return { status: 'healthy', latency };
    } catch (error) {
        return { status: 'unhealthy', error: error instanceof Error ? error.message : 'Unknown error' };
    }
}

export async function checkStravaHealth(): Promise<{ status: 'healthy' | 'unhealthy'; error?: string }> {
    try {
        if (!process.env.STRAVA_CLIENT_ID || !process.env.STRAVA_CLIENT_SECRET) {
            return { status: 'unhealthy', error: 'Strava credentials not configured' };
        }

        return { status: 'healthy' };
    } catch (error) {
        return { status: 'unhealthy', error: error instanceof Error ? error.message : 'Unknown error' };
    }
}

export async function checkAiProvidersHealth(): Promise<{
    status: 'healthy' | 'degraded' | 'unhealthy';
    activeProviders?: number;
    error?: string;
}> {
    const hasEnvProvider = Boolean(
        process.env.OPENAI_API_KEY ||
        process.env.ANTHROPIC_API_KEY ||
        process.env.GOOGLE_AI_API_KEY
    );

    try {
        const [activeProviders, globalSettings] = await Promise.all([
            prisma.aiProvider.findMany({
                where: { isActive: true },
                select: { id: true, apiKey: true },
            }),
            prisma.globalAiSettings.findUnique({
                where: { id: 'singleton' },
                select: { defaultApiKey: true },
            }),
        ]);

        const configuredProviders = activeProviders.filter(
            (provider) => Boolean(provider.apiKey && provider.apiKey.trim())
        );
        if (configuredProviders.length > 0) {
            return { status: 'healthy', activeProviders: configuredProviders.length };
        }

        if (globalSettings?.defaultApiKey && globalSettings.defaultApiKey.trim()) {
            return { status: 'healthy', activeProviders: 1 };
        }

        if (hasEnvProvider) {
            return { status: 'healthy' };
        }

        return {
            status: 'degraded',
            activeProviders: 0,
            error: activeProviders.length > 0
                ? 'Active AI providers found, but none have an API key configured'
                : 'No active AI provider configured',
        };
    } catch (error) {
        if (hasEnvProvider) {
            return {
                status: 'degraded',
                error: 'AI provider database check failed; environment fallback configured',
            };
        }
        return {
            status: 'degraded',
            error: error instanceof Error ? error.message : 'Failed to verify AI providers',
        };
    }
}

export function recordMetric(responseTime: number, isError: boolean = false): void {
    const now = Date.now();

    metricsBuffer.push({ timestamp: now, responseTime, error: isError });

    while (metricsBuffer.length > 0 && now - metricsBuffer[0].timestamp > METRICS_TTL) {
        metricsBuffer.shift();
    }

    while (metricsBuffer.length > MAX_METRICS) {
        metricsBuffer.shift();
    }
}

export function getRecentMetrics(): { errorRate: number; avgResponseTime: number; uptime: number } {
    const now = Date.now();
    const uptime = (now - startTime) / 1000;

    if (metricsBuffer.length === 0) {
        const stats = getRealTimeStats();
        return {
            errorRate: stats.errorRate / 100,
            avgResponseTime: stats.avgResponseTime,
            uptime,
        };
    }

    const errorCount = metricsBuffer.filter(m => m.error).length;
    const errorRate = errorCount / metricsBuffer.length;

    const totalResponseTime = metricsBuffer.reduce((sum, m) => sum + m.responseTime, 0);
    const avgResponseTime = totalResponseTime / metricsBuffer.length;

    return { errorRate, avgResponseTime, uptime };
}

export function getMemoryUsage(): { usedMB: number; totalMB: number; percentage: number; status: 'healthy' | 'unhealthy' } {
    const usage = process.memoryUsage();
    const rssMB = Math.round(usage.rss / 1024 / 1024);
    
    let containerLimitMB = 8192;
    try {
        if (process.env.NODE_OPTIONS) {
            const matches = Array.from(
                process.env.NODE_OPTIONS.matchAll(/--max-old-space-size(?:=|\s+)(\d+)/g)
            );
            const lastMatch = matches[matches.length - 1];
            if (lastMatch) {
                const parsed = parseInt(lastMatch[1], 10);
                if (Number.isFinite(parsed) && parsed > 0) {
                    containerLimitMB = parsed;
                }
            }
        }
    } catch {}

    const percentage = (rssMB / containerLimitMB) * 100;
    let status: 'healthy' | 'unhealthy' = 'healthy';

    if (percentage > 90) {
        status = 'unhealthy';
    }

    return { usedMB: rssMB, totalMB: containerLimitMB, percentage, status };
}

export async function getHealthStatus(): Promise<HealthCheckResult> {
    const [dbCheck, stravaCheck, aiProvidersCheck] = await Promise.all([
        checkDatabaseHealth(),
        checkStravaHealth(),
        checkAiProvidersHealth(),
    ]);
    const memory = getMemoryUsage();

    const criticalChecks = [dbCheck.status, memory.status];
    const overallStatus = criticalChecks.includes('unhealthy') ? 'unhealthy' : 'healthy';

    return {
        status: overallStatus,
        timestamp: new Date().toISOString(),
        checks: {
            database: dbCheck,
            strava: stravaCheck,
            aiProviders: aiProvidersCheck,
            memory,
        },
    };
}
