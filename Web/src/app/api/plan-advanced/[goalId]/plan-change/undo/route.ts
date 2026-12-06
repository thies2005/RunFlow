import { undoPlanChange } from '@/lib/plans/plan-change';
import { invalidPlanChange, planChangePost } from '../handler';

export const POST = planChangePost(async ({ userId, goalId, body }) => {
    if (typeof body.receiptId !== 'string') return invalidPlanChange();
    return undoPlanChange({ userId, goalId, receiptId: body.receiptId });
}, true);
