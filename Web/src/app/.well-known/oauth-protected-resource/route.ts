import { NextRequest, NextResponse } from 'next/server';
import { getPublicOrigin, ALLOWED_MCP_SCOPES } from '@/lib/mcp/oauth';

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
    return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
    });
}

export async function GET(request: NextRequest) {
    const origin = getPublicOrigin(request);

    return NextResponse.json(
        {
            resource: `${origin}/mcp`,
            authorization_servers: [origin],
            bearer_methods_supported: ['header'],
            scopes_supported: [...ALLOWED_MCP_SCOPES],
        },
        {
            headers: CORS_HEADERS,
        }
    );
}
