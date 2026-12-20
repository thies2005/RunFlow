import { coachProposalKey } from '@/lib/plans/coach-proposal';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/db';

export function identifyCoachRequest(userId: string, body: Record<string, unknown>) {
    if (body.requestId === undefined) return null; // Existing mobile clients.
    const parsed = z.uuid().safeParse(body.requestId);
    if (!parsed.success || body.athleteId !== userId) {
        throw new Error('Invalid Coach request identity');
    }
    const { message, activityId, activityIds, clientLocalDate, sessionId, mode, modelOverride } = body;
    const payloadHash = createHash('sha256').update(JSON.stringify([
        parsed.data, message, activityId, activityIds, clientLocalDate, sessionId, mode, modelOverride,
    ])).digest('hex');
    return { userId, requestId: parsed.data, payloadHash };
}

export async function hydrateCoachProposals(userId: string, messages: { role: string; metadata: unknown }[]) {
    // Resolve current receipt state in one query. A saved proposal can be
    // opened on another device long after the original stream ended.
    const proposals = messages.flatMap(message => {
        const metadata = message.metadata as { cards?: { type: string; data?: Record<string, unknown> }[] } | null;
        if (message.role !== 'assistant' || !Array.isArray(metadata?.cards)) return [];
        return metadata.cards.flatMap(card => {
            const data = card?.data;
            if (card?.type !== 'plan_change_proposal' || typeof data?.proposalHash !== 'string') return [];
            return [{ data, key: coachProposalKey(data.proposalHash) }];
        });
    });
    if (proposals.length) {
        const receipts = await prisma.planSnapshot.findMany({
            where: { actorId: userId, scope: 'plan_change', operation: 'apply_plan_change',
                requestKey: { in: proposals.map(p => p.key) }, goal: { userId, deletedAt: null } },
            select: { id: true, goalId: true, requestKey: true, editMetadata: true },
        });
        const byKey = new Map(receipts.map(r => [r.requestKey, r]));
        for (const { data, key } of proposals) {
            const receipt = byKey.get(key);
            const edit = receipt?.editMetadata as Record<string, unknown> | null;
            if (receipt && receipt.goalId === data.goalId && edit?.proposalHash === data.proposalHash) {
                data.receiptId = receipt.id;
                data.undone = Boolean(edit?.undoResult);
            }
        }
    }
}

type RequestKey = NonNullable<ReturnType<typeof identifyCoachRequest>>;
export type CoachClaim = RequestKey & { claimId: string };

// Acquire before charging or calling the provider. A process killed mid-stream
// leaves a reclaimable lease. The final transaction checks the exact owner.
export async function claimCoachRequest(key: RequestKey): Promise<CoachClaim | Response> {
    const { userId, requestId } = key;
    const claim = { ...key, claimId: randomUUID() };
    const created = await prisma.coachReceipt.createMany({ data: [claim], skipDuplicates: true });
    if (created.count) return claim;
    const receipt = await prisma.coachReceipt.findUnique({ where: { userId_requestId: { userId, requestId } } });
    if (!receipt || !receipt.replyId) {
        const acquired = await prisma.coachReceipt.updateMany({
            where: { ...key, replyId: null, claimedAt: { lt: new Date(Date.now() - 10 * 60_000) } },
            data: { claimId: claim.claimId, claimedAt: new Date() },
        });
        if (acquired.count) return claim;
        return Response.json({ error: 'This request is already in progress. Check history or retry in a moment.' }, { status: 409 });
    }
    const reply = receipt.payloadHash === key.payloadHash && await prisma.chatMessage.findFirst({
        where: { id: receipt.replyId, userId, role: 'assistant' },
        select: { content: true, sessionId: true, metadata: true },
    });
    if (!reply) {
        return Response.json({ error: 'This request was already processed. Check your diary before sending a new message.' }, { status: 409 });
    }
    await hydrateCoachProposals(userId, [{ ...reply, role: 'assistant' }]);
    const metadata = reply.metadata as { cards?: unknown[]; confirmedWidgets?: string[] } | null;
    const events = [
        { sessionId: reply.sessionId }, { token: reply.content },
        ...(metadata?.cards ?? []).map(card => ({ card })),
        { confirmedWidgets: metadata?.confirmedWidgets ?? [] },
    ];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' },
    });
}
