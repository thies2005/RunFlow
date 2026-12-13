import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { McpServer, MAX_MCP_BODY_BYTES } from '@/lib/mcp/server';
import { readBodyWithLimit } from '@/lib/api/bodyLimit';
import { checkRateLimitAsync, getClientIdentifier, rateLimitHeaders, type RateLimitConfig, type RateLimitResult } from '@/lib/rateLimit';
import { calculateVdotPacesTool, exportPlanUrlTool, generateRunningPlanTool } from './tools';

const PUBLIC_MCP_RATE_LIMIT: RateLimitConfig = {
    limit: 10,
    windowSeconds: 3600,
    prefix: 'mcp-public',
};

// Operator tier for bulk testing (e.g. plan generation from a local agent):
// a bearer token matching PUBLIC_MCP_TOKEN via Authorization: Bearer unlocks a
// high-volume bucket (separate from CRON_SECRET and never accepted in query strings).
// Anonymous callers keep the 10/hour public limit.
// Operator hourly cap is configurable: PUBLIC_MCP_OPERATOR_LIMIT = requests per
// hour (unset or invalid → 600; 0 → unlimited).
const OPERATOR_HOURLY_LIMIT = (() => {
    const raw = Number.parseInt(process.env.PUBLIC_MCP_OPERATOR_LIMIT ?? '', 10);
    return Number.isFinite(raw) && raw >= 0 ? raw : 600;
})();

const OPERATOR_MCP_RATE_LIMIT: RateLimitConfig = {
    limit: OPERATOR_HOURLY_LIMIT,
    windowSeconds: 3600,
    prefix: 'mcp-public-operator',
};

function operatorTokenMatches(provided: string, expected: string): boolean {
    if (!provided || !expected) return false;
    const providedBuf = Buffer.from(provided, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (providedBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(providedBuf, expectedBuf);
}

function isOperatorRequest(request: NextRequest): boolean {
    const authHeader = request.headers.get('authorization');
    if (!authHeader || !/^Bearer\s+/i.test(authHeader)) return false;
    const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!bearer) return false;
    const dedicated = process.env.PUBLIC_MCP_TOKEN || '';
    return dedicated ? operatorTokenMatches(bearer, dedicated) : false;
}

async function checkPublicMcpRateLimit(request: NextRequest): Promise<RateLimitResult | null> {
    if (isOperatorRequest(request)) {
        if (OPERATOR_HOURLY_LIMIT === 0) {
            return null; // unlimited
        }
        return checkRateLimitAsync('operator', OPERATOR_MCP_RATE_LIMIT);
    }
    return checkRateLimitAsync(getClientIdentifier(request), PUBLIC_MCP_RATE_LIMIT);
}

const publicMcpServer = new McpServer({
    name: 'runflow-mcp-public',
    version: '2.4.0',
    instructions: 'Stateless running and endurance training plan generator and VDOT calculator by RunFlow.',
    tools: [
        generateRunningPlanTool,
        calculateVdotPacesTool,
        exportPlanUrlTool,
    ],
});

export async function GET(request: NextRequest) {
    const rateLimitResult = await checkPublicMcpRateLimit(request);
    if (rateLimitResult && !rateLimitResult.allowed) {
        return NextResponse.json(
            { error: 'Rate limit exceeded' },
            { status: 429, headers: rateLimitHeaders(rateLimitResult) }
        );
    }

    return publicMcpServer.handleHttpRequest(request, { request });
}

export async function POST(request: NextRequest) {
    const rateLimitResult = await checkPublicMcpRateLimit(request);
    if (rateLimitResult && !rateLimitResult.allowed) {
        return NextResponse.json(
            { error: 'Rate limit exceeded' },
            { status: 429, headers: rateLimitHeaders(rateLimitResult) }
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
            { status: 413 }
        );
    }

    try {
        const body = rawBody ? JSON.parse(rawBody) : null;
        if (Array.isArray(body)) {
            if (body.length > 10) {
                return NextResponse.json(
                    {
                        jsonrpc: '2.0',
                        id: null,
                        error: {
                            code: -32600,
                            message: 'Invalid Request: Public MCP batch size exceeds maximum of 10 requests',
                        },
                    },
                    { status: 400 }
                );
            }
            const toolCalls = body.filter((item: unknown) => Boolean(item && typeof item === 'object' && (item as { method?: string }).method === 'tools/call')).length;
            for (let i = 1; i < toolCalls; i++) {
                const extraLimit = await checkPublicMcpRateLimit(request);
                if (extraLimit && !extraLimit.allowed) {
                    return NextResponse.json(
                        { error: 'Rate limit exceeded' },
                        { status: 429, headers: rateLimitHeaders(extraLimit) }
                    );
                }
            }
        }
    } catch {
        // Malformed JSON is handled downstream by publicMcpServer.handleHttpRequest
    }

    return publicMcpServer.handleHttpRequest(request, { request }, rawBody);
}

export async function OPTIONS(request: NextRequest) {
    return publicMcpServer.handleHttpRequest(request, { request });
}
