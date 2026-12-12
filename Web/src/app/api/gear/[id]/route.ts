import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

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
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const body = await request.json().catch(() => null);
        const parsed = updateGearSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid update payload', details: parsed.error.flatten() }, { status: 400 });
        }

        const data = parsed.data;
        const txResult = await prisma.$transaction(async (tx) => {
            const existing = await tx.gear.findFirst({
                where: { id, userId: user.id },
            });
            if (!existing) {
                return { error: 'Gear not found', status: 404 as const };
            }
            const effectiveIsRetired = data.isRetired ?? existing.isRetired;
            if (effectiveIsRetired && data.isPrimary === true) {
                return { error: 'Retired gear cannot be set as primary', status: 400 as const };
            }
            const effectiveIsPrimary = effectiveIsRetired ? false : (data.isPrimary ?? existing.isPrimary);
            const effectiveType = data.type ?? existing.type;

            if (effectiveIsPrimary) {
                await tx.gear.updateMany({
                    where: { userId: user.id, type: effectiveType, isPrimary: true, id: { not: id } },
                    data: { isPrimary: false },
                });
            }
            const gear = await tx.gear.update({
                where: { id, userId: user.id },
                data: {
                    ...data,
                    isPrimary: effectiveIsPrimary,
                    ...(data.isRetired !== undefined
                        ? { retiredAt: data.isRetired ? (existing.retiredAt ?? new Date()) : null }
                        : {}),
                },
                include: { components: true },
            });
            return { gear };
        });

        if ('error' in txResult) {
            return NextResponse.json({ error: txResult.error }, { status: txResult.status });
        }

        return NextResponse.json({ gear: txResult.gear });
    } catch (error) {
        return handleError(error);
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json(
                { error: 'Too many requests' },
                { status: 429, headers: rateLimitHeaders(rateLimitResult) }
            );
        }

        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const result = await prisma.gear.deleteMany({
            where: { id, userId: user.id },
        });
        if (result.count === 0) {
            return NextResponse.json({ error: 'Gear not found' }, { status: 404 });
        }

        return NextResponse.json({ deleted: true });
    } catch (error) {
        return handleError(error);
    }
}
