import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';

const updateGearSchema = z.object({
    name: z.string().trim().min(1).max(120).optional(),
    type: z.enum(['SHOE', 'BIKE', 'OTHER']).optional(),
    brand: z.string().trim().max(80).nullable().optional(),
    model: z.string().trim().max(80).nullable().optional(),
    initialDistanceMeters: z.number().min(0).max(500_000_000).optional(),
    maxDistanceMeters: z.number().min(1000).max(500_000_000).nullable().optional(),
    purchasePrice: z.number().min(0).max(100_000).nullable().optional(),
    isPrimary: z.boolean().optional(),
    isRetired: z.boolean().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
});

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const existing = await prisma.gear.findFirst({
            where: { id, userId: session.user.id },
        });
        if (!existing) {
            return NextResponse.json({ error: 'Gear not found' }, { status: 404 });
        }

        const body = await request.json();
        const parsed = updateGearSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid update payload', details: parsed.error.flatten() }, { status: 400 });
        }

        const data = parsed.data;
        const updated = await prisma.$transaction(async (tx) => {
            if (data.isPrimary) {
                await tx.gear.updateMany({
                    where: { userId: session.user.id, type: data.type ?? existing.type, isPrimary: true, id: { not: id } },
                    data: { isPrimary: false },
                });
            }
            return tx.gear.update({
                where: { id },
                data: {
                    ...data,
                    ...(data.isRetired !== undefined ? { retiredAt: data.isRetired ? new Date() : null } : {}),
                },
                include: { components: true },
            });
        });

        return NextResponse.json({ gear: updated });
    } catch (error) {
        return handleError(error);
    }
}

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
        const existing = await prisma.gear.findFirst({
            where: { id, userId: session.user.id },
            select: { id: true },
        });
        if (!existing) {
            return NextResponse.json({ error: 'Gear not found' }, { status: 404 });
        }

        await prisma.gear.delete({ where: { id } });
        return NextResponse.json({ deleted: true });
    } catch (error) {
        return handleError(error);
    }
}
