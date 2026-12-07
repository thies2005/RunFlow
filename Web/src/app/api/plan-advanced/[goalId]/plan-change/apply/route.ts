import { applyPlanChange } from '@/lib/plans/plan-change';
import { invalidPlanChange, planChangePost } from '../handler';

export const POST = planChangePost(async ({ userId, goalId, body, headers }) => {
    const { operations, expectedPlanRevision, proposalHash } = body;
    const idempotencyKey = headers.get('Idempotency-Key') ?? body.idempotencyKey;
    if (!Array.isArray(operations) || typeof expectedPlanRevision !== 'number' ||
        typeof proposalHash !== 'string' || typeof idempotencyKey !== 'string') {
        return invalidPlanChange();
    }
    return applyPlanChange({ userId, goalId, operations, expectedPlanRevision, proposalHash, idempotencyKey });
}, true);
