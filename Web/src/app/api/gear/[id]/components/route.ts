import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

const createComponentSchema = z.object({
    name: z.string().trim().min(1).max(120),
    type: z.enum(['CHAIN', 'TIRES', 'CASSETTE', 'BRAKE_PADS', 'INSOLES', 'OTHER']).default('OTHER'),
    installedDistanceMeters: z.number().min(0).max(500_000_000).optional(),
    maxDistanceMeters: z.number().min(1000).max(500_000_000).nullable().optional(),
});

const updateComponentSchema = z.object({
    componentId: z.string().min(1),
    isRetired: z.boolean().optional(),
    maxDistanceMeters: z.number().min(1000).max(500_000_000).nullable().optional(),
    name: z.string().trim().min(1).max(120).optional(),
});

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }
        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const gear = await prisma.gear.findFirst({
            where: { id, userId: user.id },
        });
        if (!gear) {
            return NextResponse.json({ error: 'Gear not found' }, { status: 404 });
        }

        const body = await request.json().catch(() => null);
        const parsed = createComponentSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid component payload', details: parsed.error.flatten() }, { status: 400 });
        }

        let installedDistanceMeters = parsed.data.installedDistanceMeters;
        if (installedDistanceMeters === undefined) {
            const agg = await prisma.activity.aggregate({
                where: { userId: user.id, gearId: gear.id },
                _sum: { distance: true },
            });
            installedDistanceMeters = gear.initialDistanceMeters + (agg._sum.distance ?? 0);
        }

        const component = await prisma.gearComponent.create({
            data: {
                gearId: gear.id,
                name: parsed.data.name,
                type: parsed.data.type,
                installedDistanceMeters,
                maxDistanceMeters: parsed.data.maxDistanceMeters ?? null,
            },
        });

        return NextResponse.json({ component }, { status: 201 });
    } catch (error) {
        return handleError(error);
    }
}

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }
        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const gear = await prisma.gear.findFirst({
            where: { id, userId: user.id },
            select: { id: true },
        });
        if (!gear) {
            return NextResponse.json({ error: 'Gear not found' }, { status: 404 });
        }

        const body = await request.json().catch(() => null);
        const parsed = updateComponentSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid component update' }, { status: 400 });
        }

        const { componentId, ...updates } = parsed.data;
        const existing = await prisma.gearComponent.findFirst({
            where: { id: componentId, gearId: gear.id },
            select: { id: true, retiredAt: true },
        });
        if (!existing) {
            return NextResponse.json({ error: 'Component not found' }, { status: 404 });
        }

        const updated = await prisma.gearComponent.update({
            where: { id: componentId },
            data: {
                ...updates,
                ...(updates.isRetired !== undefined ? { retiredAt: updates.isRetired ? (existing.retiredAt ?? new Date()) : null } : {}),
            },
        });

        return NextResponse.json({ component: updated });
    } catch (error) {
        return handleError(error);
    }
}
