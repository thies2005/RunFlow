/**
 * @jest-environment jsdom
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { addDays, format, startOfWeek } from 'date-fns';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CalendarView } from '../views/CalendarView';
import { fillFitness, getComplianceBand, resolveActivityTss } from '../Calendar/metrics';

jest.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'local' } } }) }));

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn() }),
}));

const fetchMock = jest.fn();

function renderCalendar() {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
        },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <CalendarView />
        </QueryClientProvider>,
    );
}

function jsonResponse(data: unknown, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => data,
    };
}

beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe('CalendarView advanced editor link', () => {
    it('shows an "Advanced Editor" link to the active goal\'s plan editor', async () => {
        fetchMock.mockImplementation(async (url: string) => {
            if (url.startsWith('/api/plans')) {
                return jsonResponse({
                    goals: [
                        {
                            id: 'goal-1',
                            isActive: true,
                            raceDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
                            raceType: 'HALF_MARATHON',
                            parentGoalId: null,
                            deletedAt: null,
                        },
                    ],
                });
            }
            if (url.startsWith('/api/plan-advanced/')) {
                return jsonResponse({ plan: { id: 'plan-1', workouts: [] } });
            }
            if (url.startsWith('/api/activities')) {
                return jsonResponse({ activities: [] });
            }
            if (url.startsWith('/api/analytics/history')) {
                return { ok: true, json: async () => ({ fitnessTrend: [] }) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        renderCalendar();

        const link = await screen.findByRole('link', { name: /advanced editor/i }, { timeout: 5000 });
        await waitFor(() => expect(link).toHaveAttribute('href', '/plan-advanced/goal-1'));
        expect(screen.getByRole('link', { name: /import plan/i })).toHaveAttribute('href', '/plan-advanced/goal-1?import=csv');
    });

    it('offers plan setup for import without an active goal', async () => {
        fetchMock.mockImplementation(async (url: string) => {
            if (url.startsWith('/api/plans')) {
                return jsonResponse({ goals: [] });
            }
            if (url.startsWith('/api/activities')) {
                return jsonResponse({ activities: [] });
            }
            if (url.startsWith('/api/analytics/history')) {
                return { ok: true, json: async () => ({ fitnessTrend: [] }) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        renderCalendar();

        // Let the queries settle before asserting absence
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(screen.queryByRole('link', { name: /advanced editor/i })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: /import plan/i })).toHaveAttribute('href', '/onboarding?step=4');
    });
});

describe('CalendarView single-workout Move', () => {
    const goalId = 'goal-1';
    const workoutId = 'run-1';
    const endpoint = `/api/plan-advanced/${goalId}/workouts/${workoutId}`;
    const monday = startOfWeek(new Date(), { weekStartsOn: 1 });
    const dates = [0, 1, 2, 3].map((offset) => format(addDays(monday, offset), 'yyyy-MM-dd'));

    function setupPlan({ enrolled = true, available = true } = {}) {
        const workout = {
            id: workoutId,
            scheduledDate: `${dates[0]}T12:00:00.000Z`,
            scheduledDateLocal: enrolled ? dates[0] : undefined,
            workoutType: 'EASY',
            phase: 'BASE',
            isCompleted: false,
            customName: 'Easy run',
            revision: enrolled ? 3 : undefined,
        };
        let plan = {
            id: goalId,
            planRevision: enrolled ? 10 : undefined,
            requireWorkoutRevisions: enrolled ? true : undefined,
            revisionedMoveAvailable: enrolled ? available : undefined,
            workouts: [workout],
        };
        const patch = jest.fn();

        fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (url === endpoint && init?.method === 'PATCH') {
                return patch(JSON.parse(String(init.body)), new Headers(init.headers).get('Idempotency-Key'));
            }
            if (url === '/api/plans?parentOnly=true') {
                return jsonResponse({ goals: [{ id: goalId, isActive: true, deletedAt: null }] });
            }
            if (url === `/api/plan-advanced/${goalId}`) return jsonResponse({ plan });
            if (url.startsWith('/api/activities')) return jsonResponse({ activities: [] });
            if (url.startsWith('/api/analytics/history')) {
                return { ok: true, json: async () => ({ fitnessTrend: [] }) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        function advance(day: string, workoutRevision: number, planRevision: number) {
            const updated = {
                ...workout,
                scheduledDate: `${day}T00:00:00.000Z`,
                scheduledDateLocal: day,
                revision: workoutRevision,
            };
            plan = { ...plan, planRevision, workouts: [updated] };
            return jsonResponse({
                workout: {
                    ...updated,
                    scheduledDate: day,
                    planRevision,
                    snapshotId: 'snapshot-1',
                    replayed: false,
                },
            });
        }

        renderCalendar();
        return { patch, advance };
    }

    async function openDrawer() {
        const user = userEvent.setup();
        const pill = await screen.findByRole('button', { name: /easy run/i });
        pill.focus();
        await user.keyboard('{Enter}');
        return screen.findByRole('dialog', { name: /planned workout details/i });
    }

    function moveTo(drawer: HTMLElement, day: string) {
        fireEvent.change(within(drawer).getByLabelText('Move to date'), { target: { value: day } });
        fireEvent.click(within(drawer).getByRole('button', { name: 'Move workout' }));
    }

    it('reaches the date control by keyboard and restores focus on close', async () => {
        setupPlan();
        const drawer = await openDrawer();
        await userEvent.tab();
        expect(within(drawer).getByLabelText('Move to date')).toHaveFocus();
        fireEvent(drawer, new Event('cancel', { cancelable: true }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /easy run/i })).toHaveFocus();
    });

    it('saves a date-only Move and undoes by receipt using the refreshed plan revision', async () => {
        const { patch, advance } = setupPlan();
        patch.mockImplementationOnce(() => advance(dates[1], 4, 11))
            .mockImplementationOnce(() => advance(dates[0], 5, 13));
        const drawer = await openDrawer();
        moveTo(drawer, dates[1]);
        const undo = await within(drawer).findByRole('button', { name: 'Undo move' });
        expect(patch).toHaveBeenNthCalledWith(1, {
            scheduledDate: dates[1], expectedPlanRevision: 10, expectedWorkoutRevision: 3,
        }, expect.stringMatching(/^[\da-f-]{36}$/i));

        advance(dates[1], 4, 12); // An unrelated workout changed after Move.
        fireEvent.click(undo);
        expect(await within(drawer).findByText(`Easy run restored to ${dates[0]}.`)).toBeInTheDocument();
        expect(patch).toHaveBeenNthCalledWith(2, {
            undoSnapshotId: 'snapshot-1', expectedPlanRevision: 12, expectedWorkoutRevision: 4,
        }, expect.stringMatching(/^[\da-f-]{36}$/i));
        expect(patch.mock.calls[0][1]).not.toBe(patch.mock.calls[1][1]);
    });

    it('reviews the requested and server days after a real 409 before submitting a fresh key', async () => {
        const { patch, advance } = setupPlan();
        patch.mockImplementationOnce(() => {
            advance(dates[2], 4, 11);
            return jsonResponse({
                error: 'REVISION_CONFLICT',
                current: { planRevision: 11, workoutRevision: 4 },
                canonical: { scheduledDate: dates[2], isCompleted: false, revision: 4 },
            }, 409);
        }).mockImplementationOnce(() => advance(dates[1], 5, 12));

        const drawer = await openDrawer();
        moveTo(drawer, dates[1]);
        const review = await within(drawer).findByRole('alert');
        expect(within(review).getByText('Requested day').nextElementSibling)
            .toHaveTextContent(format(addDays(monday, 1), 'EEE, MMM d, yyyy'));
        expect(within(review).getByText('Current server day').nextElementSibling)
            .toHaveTextContent(format(addDays(monday, 2), 'EEE, MMM d, yyyy'));
        expect(patch).toHaveBeenCalledTimes(1);

        fireEvent.click(within(drawer).getByRole('button', { name: 'Apply reviewed move' }));
        expect(await within(drawer).findByRole('button', { name: 'Undo move' })).toBeInTheDocument();
        expect(patch).toHaveBeenNthCalledWith(2, {
            scheduledDate: dates[1], expectedPlanRevision: 11, expectedWorkoutRevision: 4,
        }, expect.any(String));
        expect(patch.mock.calls[0][1]).not.toBe(patch.mock.calls[1][1]);
    });

    it('replays the exact request after a lost response and refuses Undo after the workout changed', async () => {
        const { patch, advance } = setupPlan();
        patch.mockRejectedValueOnce(new TypeError('Network disconnected'))
            .mockImplementationOnce(() => advance(dates[1], 4, 11));
        const drawer = await openDrawer();
        moveTo(drawer, dates[1]);

        fireEvent.click(await within(drawer).findByRole('button', { name: 'Retry request' }));
        const undo = await within(drawer).findByRole('button', { name: 'Undo move' });
        expect(patch.mock.calls[1]).toEqual(patch.mock.calls[0]);

        advance(dates[3], 5, 12);
        fireEvent.click(undo);
        expect(await within(drawer).findByRole('alert')).toHaveTextContent('Undo is unavailable');
        expect(within(drawer).queryByRole('button', { name: 'Apply reviewed Undo' })).not.toBeInTheDocument();
        expect(patch).toHaveBeenCalledTimes(2);
    });

    it('blocks legacy Move for an enrolled workout when the revisioned feature is disabled', async () => {
        const { patch } = setupPlan({ available: false });
        const drawer = await openDrawer();
        expect(within(drawer).getByText('Move is unavailable for this workout.')).toBeInTheDocument();
        expect(within(drawer).queryByLabelText('Move to date')).not.toBeInTheDocument();
        expect(patch).not.toHaveBeenCalled();
    });

    it('keeps sending the legacy timestamp for older backends', async () => {
        const { patch } = setupPlan({ enrolled: false });
        patch.mockReturnValue(jsonResponse({}));
        const drawer = await openDrawer();
        moveTo(drawer, dates[1]);
        await waitFor(() => expect(patch).toHaveBeenCalledWith(
            { scheduledDate: `${dates[1]}T12:00:00.000Z` }, null,
        ));
        expect(within(drawer).queryByRole('button', { name: 'Undo move' })).not.toBeInTheDocument();
    });
});

describe('Calendar metrics hydration & bike compliance', () => {
    it('resolves bikeTss and HR TRIMP fallback for compliance bands', () => {
        expect(resolveActivityTss({ bikeTss: 82, tss: null, trimp: 60 })).toBe(82);
        expect(resolveActivityTss({ bikeTss: null, tss: null, trimp: 100 })).toBe(85);
        expect(getComplianceBand(resolveActivityTss({ bikeTss: 82, tss: null, trimp: 60 }), 80, false)).toBe('green');
        expect(getComplianceBand(resolveActivityTss({ bikeTss: null, tss: null, trimp: 100 }), 85, false)).toBe('green');
    });

    it('hydrates fillFitness from history and ignores missed past plannedTss', () => {
        const weekStart = new Date(2026, 4, 4); // Mon 2026-05-04
        const weeks = [
            {
                weekStart,
                weekEnd: new Date(2026, 4, 10),
                label: 'May 4 – May 10',
                days: [
                    {
                        date: '2026-05-04',
                        trimp: 0,
                        tss: 0,
                        plannedTss: 120,
                        distance: 0,
                        duration: 0,
                        runDistance: 0,
                        bikeDistance: 0,
                        bikeDuration: 0,
                        vdots: [],
                        activities: [],
                        workouts: [],
                    },
                    {
                        date: '2026-05-06',
                        trimp: 0,
                        tss: 0,
                        plannedTss: 100,
                        distance: 0,
                        duration: 0,
                        runDistance: 0,
                        bikeDistance: 0,
                        bikeDuration: 0,
                        vdots: [],
                        activities: [],
                        workouts: [],
                    },
                ],
                trimp: 0,
                tss: 0,
                plannedTss: 220,
                distance: 0,
                runDistance: 0,
                bikeDistance: 0,
                bikeDuration: 0,
                avgVdot: null,
                ctl: 0,
                atl: 0,
                tsb: 0,
            },
        ];

        fillFitness(weeks, {
            initialCtl: 0,
            initialAtl: 0,
            todayKey: '2026-05-05',
            history: [{ date: '2026-05-05', ctl: 40, atl: 50, tsb: -10 }],
        });

        expect(weeks[0].ctl).toBeGreaterThan(35);
        expect(weeks[0].atl).toBeGreaterThan(25);
        expect(weeks[0].tsb).toBe(weeks[0].ctl - weeks[0].atl);
    });
});

describe('calendar activity history', () => {
    const activity = {
        id: 'run', type: 'RUN', trainingType: 'RIDE', name: 'Run to gym', startDate: new Date().toISOString(),
        movingTime: 1500, distance: 5000, load: { tss: 42, trimp: 62.5, estimated: true },
    };
    function respond(secondPage: () => ReturnType<typeof jsonResponse>) {
        fetchMock.mockImplementation(async (url: string) => {
            if (url.startsWith('/api/plans')) return jsonResponse({ goals: [{id:'g', isActive:true}] });
            if (url.startsWith('/api/plan-advanced/')) return jsonResponse({ plan: { id:'g', workouts: [{
                id:'workout', workoutType:'EASY', scheduledDate: activity.startDate, plannedTss: 10,
            }] } });
            if (url.startsWith('/api/activities?')) {
                const offset = new URL(url, 'http://localhost').searchParams.get('offset');
                if (offset === '0') return jsonResponse({ activities: [activity], total: 2 });
                if (offset === '1') return secondPage();
                throw new Error('Invalid offset');
            }
            return jsonResponse({});
        });
    }

    it('hides totals when offline pauses the first activity request', () => {
        onlineManager.setOnline(false);
        try {
            const view = renderCalendar();
            expect(screen.getByText('Loading calendar totals…')).toBeInTheDocument();
            expect(screen.queryByRole('region', { name: 'Calendar summary' })).toBeNull();
            expect(fetchMock).not.toHaveBeenCalled();
            view.unmount();
        } finally {
            onlineManager.setOnline(true);
        }
    });

    it('sums pages and uses sport even when the name and workout tag imply other activities', async () => {
        respond(() => jsonResponse({ activities: [{ ...activity, id: 'second', name: 'Core', trainingType: 'STRENGTH' }], total: 2 }));
        renderCalendar();
        const summary = await screen.findByRole('region', { name: 'Calendar summary' });
        expect(summary).toHaveTextContent('84 / 10');
        expect(summary).toHaveTextContent('Run 10.0 km');
        expect(summary).toHaveTextContent('Bike 0.0h');
    });

    it.each(['failed', 'empty', 'duplicate', 'changed'])('hides incomplete totals after a %s page and allows retry', async cause => {
        let retry = false;
        respond(() => {
            if (retry) return jsonResponse({activities:[{ ...activity, id:'second' }], total:2});
            if (cause === 'failed') return jsonResponse({}, 503);
            if (cause === 'empty') return jsonResponse({activities:[], total:2});
            if (cause === 'changed') return jsonResponse({activities:[activity], total:3});
            return jsonResponse({activities:[activity], total:2});
        });
        renderCalendar();
        await screen.findByText(/Could not load your training calendar/);
        expect(screen.queryByText('Run to gym')).toBeNull();
        expect(screen.queryByRole('region', { name:'Calendar summary' })).toBeNull();
        retry = true;
        fireEvent.click(screen.getByRole('button', {name:'Retry'}));
        expect(await screen.findByRole('region', {name:'Calendar summary'})).toHaveTextContent('84 / 10');
    });
});
