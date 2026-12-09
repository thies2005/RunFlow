import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';

export async function DELETE(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const existing = await prisma.calendarStatusTag.findFirst({
            where: { id, userId: session.user.id },
            select: { id: true },
        });
        if (!existing) {
            return NextResponse.json({ error: 'Status tag not found' }, { status: 404 });
        }

        await prisma.calendarStatusTag.delete({ where: { id: existing.id } });
        return NextResponse.json({ deleted: true, id: existing.id });
    } catch (error) {
        return handleError(error);
    }
}
