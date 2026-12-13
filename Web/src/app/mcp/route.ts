import { NextRequest, NextResponse } from 'next/server';
import { McpServer, MAX_MCP_BODY_BYTES, type McpPrompt, type McpResource, type McpTool } from '@/lib/mcp/server';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { validateMcpOAuthToken, isUserPaidPremium, getPublicOrigin, type McpScope } from '@/lib/mcp/oauth';
import { validateApiKey } from '@/lib/api/externalAuth';
import { checkRateLimitAsync, rateLimitHeaders } from '@/lib/rateLimit';
import { TELEMETRY_MCP_TOOLS } from '@/lib/mcp/tools/telemetry';
import { WORKOUT_MCP_TOOLS } from '@/lib/mcp/tools/workouts';
import { PLAN_MCP_TOOLS } from '@/lib/mcp/tools/plans';
import { prisma } from '@/lib/db';

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate',
};

const ALL_PERSONAL_MCP_TOOLS: McpTool[] = [
    ...TELEMETRY_MCP_TOOLS,
    ...PLAN_MCP_TOOLS,
    ...WORKOUT_MCP_TOOLS,
];

const PERSONAL_MCP_INSTRUCTIONS = [
    'RunFlow Personal MCP Server v3.0 for paid premium athletes.',
    'LOW-FATIGUE AGENT EXECUTION PROTOCOL (MANDATORY):',
    '1. NEVER loop over single-workout mutation tools (modify_workout, reschedule_workout, delete_workout, mark_workout_status, create_structured_workout) when modifying 2 or more workouts. ALWAYS batch mutations into a single atomic call using modify_workouts_batch, import_plan_workouts_batch, reschedule_workouts_batch, shift_plan_dates, delete_workouts_batch, or mark_workouts_status_batch so the user only sees ONE confirmation prompt.',
    '2. When creating a custom multi-week training plan (such as a cycling, MyWhoosh, strength, or hybrid plan), ALWAYS call create_custom_training_plan with phaseBlocks and workouts in a single atomic turn rather than calling create_training_plan (which runs the standard running/triathlon template generator).',
    '3. When inspecting an entire training plan (includeAllWorkouts: true), keep includeStructuredSteps: false (the default) so all workouts fit comfortably in context without truncation.',
    '4. Before or after destructive bulk changes, use list_plan_snapshots and restore_plan_snapshot for instant single-turn rollback.',
].join('\n');

const PERSONAL_MCP_PROMPTS: McpPrompt[] = [
    {
        name: 'weekly_review',
        description: 'Structured weekly endurance coaching review combining training load (CTL/ATL/TSB), compliance, and readiness.',
        arguments: [
            { name: 'focus', description: 'Optional focus area (e.g. fatigue, pacing, marathon build, cycling)', required: false },
        ],
        handler: (args) => ({
            description: 'Weekly endurance training review',
            messages: [{
                role: 'user',
                content: {
                    type: 'text',
                    text: [
                        'Run a structured weekly training review using my RunFlow data.',
                        '1. Inspect my recent activities, fitness trend (CTL/ATL/TSB), health/readiness logs, and active training plan.',
                        '2. Compare planned vs. completed workouts, call out any missing data or uncertainty explicitly, and highlight aerobic efficiency or fatigue signals.',
                        '3. Propose concrete adjustments for the upcoming week (do not mutate my plan until I approve).',
                        ...(args.focus ? [`Additional focus: ${args.focus}`] : []),
                    ].join('\n'),
                },
            }],
        }),
    },
    {
        name: 'race_taper_check',
        description: 'Evaluate current fatigue, freshness (TSB), and upcoming taper workouts before a target race.',
        arguments: [
            { name: 'goalId', description: 'Optional goal ID if reviewing a specific race', required: false },
        ],
        handler: (args) => ({
            description: 'Pre-race taper and readiness check',
            messages: [{
                role: 'user',
                content: {
                    type: 'text',
                    text: [
                        'Audit my race taper and readiness in RunFlow.',
                        '1. Read my active goal(s), current fitness/fatigue/form (CTL/ATL/TSB), and scheduled workouts through race day.',
                        '2. Check whether volume drops appropriately while preserving race-pace sharpness and avoiding unnecessary fatigue.',
                        '3. Present any recommended taper adjustments clearly with load trade-offs before applying changes.',
                        ...(args.goalId ? [`Target goalId: ${args.goalId}`] : []),
                    ].join('\n'),
                },
            }],
        }),
    },
    {
        name: 'return_from_illness',
        description: 'Conservative return-to-training plan adjustment after illness, injury, or missed training days.',
        arguments: [
            { name: 'daysMissed', description: 'Number of missed training days', required: false },
            { name: 'symptoms', description: 'Brief context (e.g. mild cold, fever, calf tightness)', required: false },
        ],
        handler: (args) => ({
            description: 'Conservative return-to-training assessment',
            messages: [{
                role: 'user',
                content: {
                    type: 'text',
                    text: [
                        'Help me safely return to training using my RunFlow plan and health/readiness data.',
                        '1. Check my recent missed sessions, readiness/health logs, and upcoming key workouts.',
                        '2. Propose a conservative ramp-back over the next 7-14 days without making medical diagnoses.',
                        '3. Show the exact proposed workout edits and wait for my confirmation before modifying my plan.',
                        ...(args.daysMissed ? [`Missed days: ${args.daysMissed}`] : []),
                        ...(args.symptoms ? [`Context: ${args.symptoms}`] : []),
                    ].join('\n'),
                },
            }],
        }),
    },
];

const PERSONAL_MCP_RESOURCES: McpResource[] = [
    {
        uri: 'runflow://coaching/protocol',
        name: 'RunFlow Coaching & Execution Protocol',
        description: 'Mandatory batching, safety, and snapshot rollback guidelines for RunFlow MCP clients.',
        mimeType: 'text/plain',
        handler: () => PERSONAL_MCP_INSTRUCTIONS,
    },
];

const paidMcpServer = new McpServer({
    name: 'runflow-personal',
    version: '3.0.0',
    instructions: PERSONAL_MCP_INSTRUCTIONS,
    tools: ALL_PERSONAL_MCP_TOOLS,
    prompts: PERSONAL_MCP_PROMPTS,
    resources: PERSONAL_MCP_RESOURCES,
});

async function authenticatePaidUser(request: Request): Promise<{
    user: any;
    userId: string;
    isPaidPremium: boolean;
    authType: 'oauth' | 'api_key';
    scope: McpScope;
} | null> {
    const authHeader = request.headers.get('authorization');
    if (!authHeader) return null;

    // 1. Check OAuth Bearer token (rf_mcp_...)
    const oauthMatch = authHeader.match(/^Bearer\s+(rf_mcp_\S+)$/i);
    if (oauthMatch) {
        const oauthResult = await validateMcpOAuthToken(oauthMatch[1]);
        if (oauthResult && oauthResult.valid) {
            return {
                user: oauthResult.user,
                userId: oauthResult.userId,
                isPaidPremium: oauthResult.isPaidPremium,
                authType: 'oauth',
                scope: oauthResult.scope,
            };
        }
        return null;
    }

    // 2. Check API key (rf_...)
    const apiKeyResult = await validateApiKey(authHeader);
    if (apiKeyResult) {
        const user = await prisma.user.findUnique({
            where: { id: apiKeyResult.userId },
            select: {
                id: true,
                name: true,
                email: true,
                isAdmin: true,
                aiSettings: {
                    select: {
                        usageTier: true,
                        aiEnabled: true,
                    },
                },
            },
        });

        if (user) {
            return {
                user,
                userId: user.id,
                isPaidPremium: isUserPaidPremium(user),
                authType: 'api_key',
                scope: 'mcp:read',
            };
        }
    }

    return null;
}

export async function OPTIONS() {
    return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
    });
}

export async function DELETE() {
    return new Response(null, {
        status: 204,
        headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version',
        },
    });
}

export async function GET(request: NextRequest) {
    const origin = getPublicOrigin(request);
    const auth = await authenticatePaidUser(request);

    if (!auth) {
        return new Response(
            JSON.stringify({ error: 'unauthorized', message: 'Authentication required' }),
            {
                status: 401,
                headers: {
                    ...CORS_HEADERS,
                    'Content-Type': 'application/json',
                    'WWW-Authenticate': `Bearer realm="RunFlow MCP", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
                },
            }
        );
    }

    if (!auth.isPaidPremium) {
        return NextResponse.json(
            {
                jsonrpc: '2.0',
                id: null,
                error: {
                    code: -32002,
                    message: 'RunFlow Personal MCP requires an active Paid Premium account (Tier 2/3).',
                },
            },
            { status: 403, headers: CORS_HEADERS }
        );
    }

    const rateLimit = await checkRateLimitAsync(auth.userId, {
        limit: 60,
        windowSeconds: 60,
        prefix: 'mcp-paid',
    });

    if (!rateLimit.allowed) {
        return NextResponse.json(
            {
                jsonrpc: '2.0',
                id: null,
                error: {
                    code: -32000,
                    message: 'Rate limit exceeded: 60 requests per minute allowed.',
                },
            },
            {
                status: 429,
                headers: {
                    ...CORS_HEADERS,
                    ...rateLimitHeaders(rateLimit),
                },
            }
        );
    }

    return paidMcpServer.handleHttpRequest(request, {
        userId: auth.userId,
        user: auth.user,
        isPaidPremium: auth.isPaidPremium,
        authType: auth.authType,
        scope: auth.scope,
    });
}

const LEGACY_WRITE_MCP_TOOL_ALIASES = new Set([
    'log_workout_completion',
    'save_coaching_summary',
]);

const WRITE_MCP_TOOLS = new Set([
    ...Array.from(LEGACY_WRITE_MCP_TOOL_ALIASES),
    ...ALL_PERSONAL_MCP_TOOLS
        .filter(t => t.annotations?.readOnlyHint !== true)
        .map(t => t.name),
]);

export async function POST(request: NextRequest) {
    const origin = getPublicOrigin(request);
    const auth = await authenticatePaidUser(request);

    if (!auth) {
        return new Response(
            JSON.stringify({ error: 'unauthorized', message: 'Authentication required' }),
            {
                status: 401,
                headers: {
                    ...CORS_HEADERS,
                    'Content-Type': 'application/json',
                    'WWW-Authenticate': `Bearer realm="RunFlow MCP", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
                },
            }
        );
    }

    if (!auth.isPaidPremium) {
        return NextResponse.json(
            {
                jsonrpc: '2.0',
                id: null,
                error: {
                    code: -32002,
                    message: 'RunFlow Personal MCP requires an active Paid Premium account (Tier 2/3).',
                },
            },
            { status: 403, headers: CORS_HEADERS }
        );
    }

    // Rate limiting: 60 req / min per authenticated userId
    const rateLimit = await checkRateLimitAsync(auth.userId, {
        limit: 60,
        windowSeconds: 60,
        prefix: 'mcp-paid',
    });

    if (!rateLimit.allowed) {
        return NextResponse.json(
            {
                jsonrpc: '2.0',
                id: null,
                error: {
                    code: -32000,
                    message: 'Rate limit exceeded: 60 requests per minute allowed.',
                },
            },
            {
                status: 429,
                headers: {
                    ...CORS_HEADERS,
                    ...rateLimitHeaders(rateLimit),
                },
            }
        );
    }

    const rawBody = await readBodyWithLimit(request, MAX_MCP_BODY_BYTES);
    if (rawBody === null) {
        return NextResponse.json(
            {
                jsonrpc: '2.0',
                id: null,
                error: {
                    code: -32600,
                    message: 'Request body too large (max 512KB)',
                },
            },
            { status: 413, headers: CORS_HEADERS }
        );
    }

    let body: any = null;
    try {
        body = rawBody ? JSON.parse(rawBody) : null;
    } catch {}

    if (body && typeof body === 'object') {
        const requests = Array.isArray(body) ? body : [body];
        let toolCallCount = 0;
        for (const req of requests) {
            if (req && req.method === 'tools/call') {
                toolCallCount++;
                const toolName = req.params?.name;
                if ((auth.authType === 'api_key' || auth.scope === 'mcp:read') && toolName && WRITE_MCP_TOOLS.has(toolName)) {
                    return NextResponse.json(
                        {
                            jsonrpc: '2.0',
                            id: req.id ?? null,
                            error: {
                                code: -32003,
                                message: auth.authType === 'api_key'
                                    ? 'External API keys (rf_*) are read-only; authorize via MCP OAuth 2.1 for write tools'
                                    : 'OAuth token with mcp:read scope is read-only; re-authorize with mcp:full for write tools',
                            },
                        },
                        { status: 403, headers: CORS_HEADERS }
                    );
                }
            }
        }
        for (let i = 1; i < toolCallCount; i++) {
            const extraLimit = await checkRateLimitAsync(auth.userId, {
                limit: 60,
                windowSeconds: 60,
                prefix: 'mcp-paid',
            });
            if (!extraLimit.allowed) {
                return NextResponse.json(
                    {
                        jsonrpc: '2.0',
                        id: null,
                        error: {
                            code: -32000,
                            message: 'Rate limit exceeded: batch tool calls exceed 60 requests per minute allowance.',
                        },
                    },
                    {
                        status: 429,
                        headers: {
                            ...CORS_HEADERS,
                            ...rateLimitHeaders(extraLimit),
                        },
                    }
                );
            }
        }
    }

    return paidMcpServer.handleHttpRequest(request, {
        userId: auth.userId,
        user: auth.user,
        isPaidPremium: auth.isPaidPremium,
        authType: auth.authType,
        scope: auth.scope,
    }, rawBody);
}
