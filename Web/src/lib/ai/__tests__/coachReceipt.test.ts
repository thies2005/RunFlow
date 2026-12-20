/** @jest-environment node */
import { prisma } from '@/lib/db';
import { claimCoachRequest, identifyCoachRequest } from '../coachReceipt';

jest.mock('@/lib/db', () => ({ prisma: {
    coachReceipt: { createMany: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
    chatMessage: { findFirst: jest.fn() }, planSnapshot: { findMany: jest.fn() },
} }));

const intent = { message: 'Log lunch', athleteId: 'runner', requestId: '2a5a9383-8620-4d80-8b5a-8d130804f947' };
const key = identifyCoachRequest('runner', intent)!;
const receipts = prisma.coachReceipt;

beforeEach(() => {
    jest.resetAllMocks();
    (receipts.createMany as jest.Mock).mockResolvedValue({ count: 0 });
    (receipts.findUnique as jest.Mock).mockResolvedValue({ ...key, replyId: 'reply' });
});

it('binds a send to the account and payload while accepting mobile clients without a key', () => {
    expect(identifyCoachRequest('runner', { message: 'Hello' })).toBeNull();
    expect(() => identifyCoachRequest('other', intent)).toThrow();
    expect(identifyCoachRequest('runner', { ...intent, sessionId: 'different' })?.payloadHash).not.toBe(key.payloadHash);
});

it('refuses concurrent owners and permits an expired claim to be taken over conditionally', async () => {
    (receipts.findUnique as jest.Mock).mockResolvedValue({ ...key, replyId: null });
    (receipts.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    expect(await claimCoachRequest(key)).toMatchObject({ status: 409 });
    expect(await claimCoachRequest(key)).toMatchObject({ ...key, claimId: expect.any(String) });
    expect(receipts.updateMany).toHaveBeenCalledWith({
        where: { ...key, replyId: null, claimedAt: { lt: expect.any(Date) } },
        data: { claimId: expect.any(String), claimedAt: expect.any(Date) },
    });
});

it('keeps a tombstone after chat deletion and refuses a changed payload', async () => {
    (prisma.chatMessage.findFirst as jest.Mock).mockResolvedValue(null);
    expect(await claimCoachRequest(key)).toMatchObject({ status: 409 });
    expect(await claimCoachRequest({ ...key, payloadHash: 'changed' })).toMatchObject({ status: 409 });
    expect(prisma.chatMessage.findFirst).toHaveBeenCalledTimes(1);
    expect(receipts.updateMany).not.toHaveBeenCalled();
});

it('replays the current undo status and confirmed diary markers without another provider call', async () => {
    const data = { proposalHash: '123', goalId: 'goal' };
    (prisma.chatMessage.findFirst as jest.Mock).mockResolvedValue({
        content: 'Review', sessionId: 's',
        metadata: { cards: [{ type: 'plan_change_proposal', data }], confirmedWidgets: ['marker'] },
    });
    (prisma.planSnapshot.findMany as jest.Mock).mockResolvedValue([{
        id: 'snapshot', goalId: 'goal', requestKey: 'chat-123', editMetadata: { proposalHash: '123', undoResult: {} },
    }]);
    const response = await claimCoachRequest(key) as Response;
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('"undone":true');
    expect(text).toContain('"receiptId":"snapshot"');
    expect(text).toContain('"confirmedWidgets":["marker"]');
    expect(text).toContain('[DONE]');
    expect(prisma.planSnapshot.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ actorId: 'runner', goal: { userId: 'runner', deletedAt: null } }),
    }));
});
