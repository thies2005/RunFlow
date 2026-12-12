import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { prisma } from '@/lib/db';
import { handleError } from '@/lib/errors/handler';
import { checkRateLimitAsync, getClientIdentifier, RATE_LIMITS, rateLimitHeaders } from '@/lib/rateLimit';

const createGearSchema = z.object({
    name: z.string().trim().min(1).max(120),
    type: z.enum(['SHOE', 'BIKE', 'OTHER']).default('SHOE'),
    brand: z.string().trim().max(80).optional().nullable(),
    model: z.string().trim().max(80).optional().nullable(),
    initialDistanceMeters: z.number().min(0).max(500_000_000).default(0),
    maxDistanceMeters: z.number().min(1000).max(500_000_000).optional().nullable(),
    purchasePrice: z.number().min(0).max(100_000).optional().nullable(),
    isPrimary: z.boolean().default(false),
    notes: z.string().trim().max(500).optional().nullable(),
});

export async function GET(request: NextRequest) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }
        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const [gearList, activityStats] = await Promise.all([
            prisma.gear.findMany({
                where: { userId: user.id },
                include: {
                    components: {
                        orderBy: [{ isRetired: 'asc' }, { installedAt: 'desc' }],
                    },
                },
                orderBy: [{ isRetired: 'asc' }, { isPrimary: 'desc' }, { updatedAt: 'desc' }],
            }),
            prisma.activity.groupBy({
                by: ['gearId'],
                where: { userId: user.id, gearId: { not: null } },
                _sum: { distance: true },
                _count: { _all: true },
            }),
        ]);

        const statsByGear = new Map(
            activityStats
                .filter((s) => s.gearId != null)
                .map((s) => [s.gearId!, { distance: s._sum.distance ?? 0, count: s._count._all }])
        );

        const enriched = gearList.map((g) => {
            const stat = statsByGear.get(g.id) ?? { distance: 0, count: 0 };
            const totalDistanceMeters = g.initialDistanceMeters + stat.distance;
            const totalKm = totalDistanceMeters / 1000;
            const wearPct = g.maxDistanceMeters && g.maxDistanceMeters > 0
                ? Math.round((totalDistanceMeters / g.maxDistanceMeters) * 100)
                : null;
            const costPerKm = g.purchasePrice != null && totalKm > 0
                ? Math.round((g.purchasePrice / totalKm) * 100) / 100
                : null;

            const components = g.components.map((c) => {
                const compMeters = Math.max(0, totalDistanceMeters - c.installedDistanceMeters);
                const compWearPct = c.maxDistanceMeters && c.maxDistanceMeters > 0
                    ? Math.round((compMeters / c.maxDistanceMeters) * 100)
                    : null;
                return {
                    ...c,
                    currentDistanceMeters: compMeters,
                    wearPct: compWearPct,
                };
            });

            return {
                ...g,
                loggedDistanceMeters: stat.distance,
                activityCount: stat.count,
                totalDistanceMeters,
                wearPct,
                costPerKm,
                needsReplacement: wearPct !== null && wearPct >= 100 && !g.isRetired,
                approachingRetirement: wearPct !== null && wearPct >= 85 && wearPct < 100 && !g.isRetired,
                components,
            };
        });

        return NextResponse.json({ gear: enriched });
    } catch (error) {
        return handleError(error);
    }
}

export async function POST(request: NextRequest) {
    try {
        const rateLimitResult = await checkRateLimitAsync(getClientIdentifier(request), RATE_LIMITS.general);
        if (!rateLimitResult.allowed) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rateLimitHeaders(rateLimitResult) });
        }
        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
        }
        const parsed = createGearSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid gear payload', details: parsed.error.flatten() }, { status: 400 });
        }

        const data = parsed.data;
        const defaultMax = data.maxDistanceMeters === undefined ? (data.type === 'SHOE' ? 700_000 : data.type === 'BIKE' ? 20_000_000 : null) : data.maxDistanceMeters;

        const created = await prisma.$transaction(async (tx) => {
            if (data.isPrimary) {
                await tx.gear.updateMany({
                    where: { userId: user.id, type: data.type, isPrimary: true },
                    data: { isPrimary: false },
                });
            }
            return tx.gear.create({
                data: {
                    userId: user.id,
                    name: data.name,
                    type: data.type,
                    brand: data.brand ?? null,
                    model: data.model ?? null,
                    initialDistanceMeters: data.initialDistanceMeters,
                    maxDistanceMeters: defaultMax,
                    purchasePrice: data.purchasePrice ?? null,
                    isPrimary: data.isPrimary,
                    notes: data.notes ?? null,
                },
                include: { components: true },
            });
        });

        return NextResponse.json({ gear: created }, { status: 201 });
    } catch (error) {
        return handleError(error);
    }
}
