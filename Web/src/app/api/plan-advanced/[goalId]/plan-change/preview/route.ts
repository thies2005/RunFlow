import { previewPlanChange } from '@/lib/plans/plan-change';
import { invalidPlanChange, planChangePost } from '../handler';

export const POST = planChangePost(async ({ userId, goalId, body }) => {
    if (!Array.isArray(body.operations)) return invalidPlanChange();
    return previewPlanChange({ userId, goalId, operations: body.operations });
});
