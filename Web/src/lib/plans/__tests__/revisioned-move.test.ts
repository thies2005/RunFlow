/** @jest-environment node */
import { applyRevisionedWorkoutEdit } from '../revisioned-move';
import { prisma } from '@/lib/db';

jest.mock('@/lib/db', () => ({ prisma: { $transaction: jest.fn() } }));

const workout = {
    id: 'workout', goalId: 'goal', revision: 3,
    goal: { id: 'goal', planRevision: 7, requireWorkoutRevisions: true },
    scheduledDate: new Date('2026-03-29T07:30:00Z'),
    scheduledDateLocal: new Date('2026-03-29T00:00:00Z'),
    completedAt: new Date('2026-03-29T10:00:00Z'),
    isCompleted: true, linkedActivityId: 'activity',
    createdAt: new Date('2026-03-01T00:00:00Z'),
    updatedAt: new Date('2026-03-29T10:30:00Z'),
    structuredSteps: { steps: [] },
};
const tx = {
    $queryRaw: jest.fn(),
    workout: { findUniqueOrThrow: jest.fn(), update: jest.fn() },
    goal: { findUniqueOrThrow: jest.fn() },
    planSnapshot: { findUnique: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    activity: { findFirst: jest.fn() },
    adaptedWorkout: { updateMany: jest.fn(), upsert: jest.fn() },
};
const move = {
    actorId: 'athlete', workoutId: 'workout', requestKey: 'move-key',
    body: { expectedPlanRevision: 7, expectedWorkoutRevision: 3, scheduledDate: '2026-03-30' },
};

describe('revisioned workout Move and Undo', () => {
    const previousFlag = process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE;

    beforeEach(() => {
        jest.resetAllMocks();
        process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE = 'true';
        jest.mocked(prisma.$transaction).mockImplementation(callback => callback(tx as never));
        tx.$queryRaw.mockResolvedValue([{ id: workout.id }]);
        tx.workout.findUniqueOrThrow.mockResolvedValue(workout);
        tx.workout.update.mockImplementation(async ({ data }) => ({
            ...workout, goal: undefined, ...data, revision: 4, scheduledDateLocal: data.scheduledDate,
        }));
        tx.goal.findUniqueOrThrow.mockResolvedValue({ planRevision: 8 });
        tx.planSnapshot.create.mockResolvedValue({ id: 'move-snapshot' });
    });

    afterAll(() => {
        if (previousFlag === undefined) delete process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE;
        else process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE = previousFlag;
    });

    it('updates only the scheduled date and records the owned before-image and result', async () => {
        expect(await applyRevisionedWorkoutEdit(move)).toMatchObject({
            status: 200,
            body: {
                scheduledDate: '2026-03-30', revision: 4, planRevision: 8, snapshotId: 'move-snapshot',
                replayed: false, isCompleted: true, linkedActivityId: 'activity', structuredSteps: { steps: [] },
            },
        });
        expect(tx.workout.update).toHaveBeenCalledWith({
            where: { id: 'workout' }, data: { scheduledDate: new Date('2026-03-30T00:00:00Z') },
        });
        expect(tx.planSnapshot.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                scope: 'workout_move', actorId: 'athlete', requestKey: 'move-key',
                snapshot: [{ id: 'workout', scheduledDate: '2026-03-29T07:30:00.000Z' }],
            }),
        }));
    });

    it('replays a committed response before validating the live base or rollout flag', async () => {
        await applyRevisionedWorkoutEdit(move);
        const { data: snapshot } = tx.planSnapshot.create.mock.calls[0][0];
        const { data: { result } } = tx.planSnapshot.update.mock.calls[0][0];
        tx.planSnapshot.findUnique.mockResolvedValue({ requestHash: snapshot.requestHash, result });
        tx.workout.findUniqueOrThrow.mockResolvedValue({ ...workout, revision: 10 });
        delete process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE;

        expect(await applyRevisionedWorkoutEdit(move)).toMatchObject({ status: 200, body: { ...result, replayed: true } });
        expect(await applyRevisionedWorkoutEdit({ ...move, body: { ...move.body, scheduledDate: '2026-04-01' } }))
            .toEqual({ status: 422, body: { error: 'IDEMPOTENCY_KEY_REUSED' } });
        expect(tx.workout.update).toHaveBeenCalledTimes(1);
    });

    it('returns only safe canonical values for conflicts and hides foreign workouts', async () => {
        expect(await applyRevisionedWorkoutEdit({ ...move, body: { ...move.body, expectedPlanRevision: 6 } }))
            .toEqual({
                status: 409,
                body: {
                    error: 'REVISION_CONFLICT', workoutId: 'workout', goalId: 'goal',
                    expected: { planRevision: 6, workoutRevision: 3 },
                    current: { planRevision: 7, workoutRevision: 3 },
                    canonical: { scheduledDate: '2026-03-29', isCompleted: true, revision: 3 },
                    resolution: 'REVIEW_CURRENT_STATE',
                },
            });
        tx.$queryRaw.mockResolvedValue([]);
        tx.planSnapshot.findUnique.mockClear();
        expect(await applyRevisionedWorkoutEdit(move)).toMatchObject({ status: 404 });
        expect(tx.planSnapshot.findUnique).not.toHaveBeenCalled();
        expect(tx.workout.update).not.toHaveBeenCalled();
    });

    it('undoes only an unchanged target even after unrelated plan revisions', async () => {
        const edited = { ...workout, scheduledDateLocal: new Date('2026-03-30T00:00:00Z'), revision: 4 };
        tx.workout.findUniqueOrThrow.mockResolvedValue({ ...edited, goal: { ...edited.goal, planRevision: 9 } });
        tx.planSnapshot.findFirst.mockResolvedValue({
            editMetadata: { kind: 'move', workoutId: 'workout', resultWorkoutRevision: 4, resultScheduledDate: '2026-03-30' },
            snapshot: [{ id: 'workout', scheduledDate: '2026-03-29T07:30:00.000Z' }],
        });
        const undo = { ...move, requestKey: 'undo-key', body: { expectedPlanRevision: 9, expectedWorkoutRevision: 4, undoSnapshotId: 'move-snapshot' } };
        expect(await applyRevisionedWorkoutEdit(undo)).toMatchObject({ status: 200, body: { scheduledDate: '2026-03-29' } });
        expect(tx.workout.update).toHaveBeenCalledWith({
            where: { id: 'workout' }, data: { scheduledDate: new Date('2026-03-29T07:30:00Z') },
        });
        tx.workout.findUniqueOrThrow.mockResolvedValue({ ...edited, revision: 5, goal: { ...edited.goal, planRevision: 10 } });
        expect(await applyRevisionedWorkoutEdit({ ...undo, body: { ...undo.body, expectedPlanRevision: 10, expectedWorkoutRevision: 5 } }))
            .toMatchObject({ status: 409 });
        expect(tx.workout.update).toHaveBeenCalledTimes(1);
    });

    it.each(['2026-02-29', '2026-03-30T00:00:00Z'])(
        'rejects invalid date-only input %s before touching storage', async scheduledDate => {
            expect(await applyRevisionedWorkoutEdit({ ...move, body: { ...move.body, scheduledDate } }))
                .toMatchObject({ status: 422 });
            expect(prisma.$transaction).not.toHaveBeenCalled();
        },
    );

    it('updates structuredSteps and workout fields on enrolled goals even when RUNFLOW_REVISIONED_WORKOUT_MOVE is unset', async () => {
        delete process.env.RUNFLOW_REVISIONED_WORKOUT_MOVE;
        const steps = { version: 2, source: 'editor', steps: [{ kind: 'step', type: 'warmup', duration: { kind: 'time', seconds: 600 } }] };
        const edit = {
            actorId: 'athlete',
            workoutId: 'workout',
            requestKey: 'edit-key',
            body: {
                expectedPlanRevision: 7,
                expectedWorkoutRevision: 3,
                description: 'Edited tempo session',
                targetDistance: 10000,
                structuredSteps: steps,
            },
        };
        expect(await applyRevisionedWorkoutEdit(edit)).toMatchObject({
            status: 200,
            body: {
                description: 'Edited tempo session',
                targetDistance: 10000,
                structuredSteps: steps,
                revision: 4,
                planRevision: 8,
                snapshotId: 'move-snapshot',
                replayed: false,
            },
        });
        expect(tx.workout.update).toHaveBeenCalledWith({
            where: { id: 'workout' },
            data: expect.objectContaining({
                description: 'Edited tempo session',
                targetDistance: 10000,
                structuredSteps: steps,
            }),
        });
        expect(tx.planSnapshot.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                scope: 'workout_edit',
                actorId: 'athlete',
                requestKey: 'edit-key',
            }),
        }));
    });

    it('rejects non-object/non-array structuredSteps with 422 before touching storage', async () => {
        expect(await applyRevisionedWorkoutEdit({
            actorId: 'athlete',
            workoutId: 'workout',
            requestKey: 'bad-steps-key',
            body: { expectedPlanRevision: 7, expectedWorkoutRevision: 3, structuredSteps: 'not-valid-json-object' },
        })).toMatchObject({ status: 422 });
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });
});
