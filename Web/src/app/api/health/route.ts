import { NextRequest, NextResponse } from 'next/server';
import { getHealthStatus } from '@/lib/monitoring/health';
import { requireAdmin, COOKIE_NAME } from '@/lib/admin/auth';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const health = await getHealthStatus();

        // Check for admin authentication only when credentials are supplied
        const authHeader = request.headers.get('authorization');
        const hasAdminCredential = Boolean(
            /^bearer\s+/i.test(authHeader ?? '') || request.cookies.get(COOKIE_NAME)?.value
        );
        let isAdmin = false;
        if (hasAdminCredential) {
            const adminResult = await requireAdmin(request);
            isAdmin = 'admin' in adminResult;
        }

        // For unauthenticated requests, return minimal info (for Docker/load balancer)
        if (!isAdmin) {
            const status = health.status;
            let statusCode = 200;
            if (health.status === 'unhealthy') {
                statusCode = 503;
            } else if (health.checks?.database?.status === 'unhealthy') {
                statusCode = 503;
            }
            return NextResponse.json({ status }, { status: statusCode });
        }

        // For admin, return full details
        if (health.status === 'unhealthy') {
            return NextResponse.json(health, { status: 503 });
        }

        return NextResponse.json(health);
    } catch {
        return NextResponse.json({ status: 'unhealthy' }, { status: 503 });
    }
}

export async function HEAD() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const timeoutPromise = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Database health check timed out')), 4500);
        });
        const queryPromise = prisma.$queryRaw`SELECT 1`;
        queryPromise.catch(() => {});
        await Promise.race([
            queryPromise,
            timeoutPromise,
        ]);
        return new NextResponse(null, { status: 200 });
    } catch {
        return new NextResponse(null, { status: 503 });
    } finally {
        if (timer) clearTimeout(timer);
    }
}
