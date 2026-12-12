import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.settings);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }

        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const result = await prisma.calendarStatusTag.deleteMany({
            where: { id, userId: user.id },
        });
        if (result.count === 0) {
            return NextResponse.json({ error: 'Status tag not found' }, { status: 404 });
        }

        return NextResponse.json({ deleted: true, id });
    } catch (error) {
        return handleError(error);
    }
}
