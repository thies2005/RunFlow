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
            issuer: origin,
            authorization_endpoint: `${origin}/mcp/oauth/authorize`,
            token_endpoint: `${origin}/mcp/oauth/token`,
            registration_endpoint: `${origin}/mcp/oauth/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
            scopes_supported: [...ALLOWED_MCP_SCOPES],
        },
        {
            headers: CORS_HEADERS,
        }
    );
}
