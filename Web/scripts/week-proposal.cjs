// Run through athlete-e2e.cjs --proposal on a disposable DB with revision triggers.
const assert = require('node:assert/strict');

module.exports = async function proposal({ context, page, db, user, out }) {
    const goalId = user.goal;
    const endpoint = '/api/plan-advanced/' + goalId + '/plan-change/';
    const request = context.request;
    const original = (await db.query(`SELECT id, notes, "scheduledDate", revision FROM "Workout"
        WHERE "goalId"=$1 AND NOT "isCompleted" ORDER BY "scheduledDate" DESC LIMIT 1`, [goalId])).rows[0];
    const workout = async () => (await db.query('SELECT id, notes, "scheduledDate", revision FROM "Workout" WHERE id=$1', [original.id])).rows[0];
    const operations = [{ type: 'MOVE', workoutId: original.id,
        scheduledDate: new Date(+original.scheduledDate + 86400000).toISOString().slice(0, 10) }];
    const approve = tab => tab.getByRole('button', { name: 'Approve & Apply to Plan' });
    const undo = tab => tab.getByRole('button', { name: 'Undo', exact: true });
    const peer = await context.newPage();
    peer.setDefaultTimeout(10000);
    // Only the AI boundary is synthetic. Use a real server preview and store the
    // equivalent assistant card to exercise the production history reader.
    await context.route('**/api/ai/settings', r => r.fulfill({ json: { settings: { adminAllowed: true, aiEnabled: true } } }));
    async function propose() {
        const res = await request.post(endpoint + 'preview', { data: { operations } });
        assert.equal(res.status(), 200);
        const data = { ...await res.json(), goalId };
        assert.equal(data.changes.length, 1);
        const card = { type: 'plan_change_proposal', data };
        const { session } = await (await request.post('/api/ai/chat/sessions', { data: { title: 'Training week' } })).json();
        const path = '/chat?sessionId=' + session.id;
        await page.goto(path, { waitUntil: 'networkidle' });
        await page.route('**/api/ai/chat', async route => {
            await db.query(`INSERT INTO "ChatMessage" (id,"userId","sessionId",role,content,metadata)
                VALUES ($1,$2,$3,'assistant','Review the new day',$4)`,
            ['week-' + session.id, user.id, session.id, { cards: [card] }]);
            await route.fulfill({ contentType: 'text/event-stream',
                body: [{ token: 'Review the new day' }, { card }].map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n' });
        }, { times: 1 });
        await page.getByLabel('Message Coach').fill('Move my last workout one day later');
        await page.getByLabel('Send message').click();
        await approve(page).waitFor();
        return { data, path };
    }
    const { data, path } = await propose();
    const idempotencyKey = 'chat-' + data.proposalHash.slice(0, 48);
    const receipts = async () => (await db.query(`SELECT id, "editMetadata" FROM "PlanSnapshot"
        WHERE "actorId"=$1 AND "requestKey"=$2`, [user.id, idempotencyKey])).rows;
    assert.deepEqual(await receipts(), []);
    await peer.goto(path);
    await approve(peer).waitFor();
    await page.route('**/plan-change/apply', async route => {
        assert.equal((await route.fetch()).status(), 200);
        await route.abort('connectionreset');
    }, { times: 1 });
    await approve(page).click();
    await page.getByText(/Network error applying|Could not confirm/).waitFor();
    assert.equal((await receipts()).length, 1);
    assert.equal((await workout()).scheduledDate.toISOString().slice(0, 10), operations[0].scheduledDate);
    const historyRefresh = () => peer.waitForResponse(r =>
        new URL(r.url()).pathname === '/api/ai/chat/history' && r.status() === 200);
    const refreshed = historyRefresh();
    await approve(peer).click();
    await undo(peer).waitFor();
    assert((await (await refreshed).json()).messages.some(m => m.metadata?.cards?.[0]?.data?.receiptId));
    assert.equal((await workout()).revision, original.revision + 1);
    await page.reload({ waitUntil: 'networkidle' });
    const recovered = await undo(page).isVisible();
    console.log('After lost response and retry, Undo available on reload:', recovered);
    // Keep the applied conversation in this tab's query cache while the other
    // tab undoes it. A full page reload here would hide stale local card state.
    await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
    await page.waitForURL(url => url.pathname === '/chat' && !url.search);
    await undo(page).waitFor({ state: 'hidden' });
    const afterUndo = historyRefresh();
    await undo(peer).click();
    assert((await (await afterUndo).json()).messages.some(m => m.metadata?.cards?.[0]?.data?.undone));
    await peer.getByText(/Change undone/).waitFor();
    assert.deepEqual(await workout(), { ...original, revision: original.revision + 2 });
    assert((await receipts())[0].editMetadata.undoResult);
    const refresh = Promise.withResolvers();
    await page.route('**/api/ai/chat/history?*', async route => {
        await refresh.promise;
        await route.continue();
    }, { times: 1 });
    try {
        await page.locator(`a[href="${path}"]`).first().click();
        await undo(page).waitFor();
    } finally {
        refresh.resolve();
    }
    await page.getByText('Change undone.', { exact: true }).waitFor();
    assert.equal(await undo(page).count(), 0);
    assert.equal(await approve(page).count(), 0);
    console.log('Reopened cached proposal reflects undo from another tab');
    const replay = await request.post(endpoint + 'apply', { data: {
        operations, expectedPlanRevision: data.basePlanRevision, proposalHash: data.proposalHash, idempotencyKey,
    } });
    const body = await replay.json();
    assert.equal((await receipts()).length, 1);
    assert.equal((await workout()).revision, original.revision + 2);
    await peer.reload({ waitUntil: 'networkidle' });
    if (await approve(peer).isVisible()) await approve(peer).click();
    await peer.waitForLoadState('networkidle');
    await peer.screenshot({ path: out + '/replayed.png' });
    console.log('Replay after undo:', replay.status(), body.undone, 'shows Applied:', await undo(peer).isVisible());
    await propose();
    const edit = notes => request.patch('/api/workouts/' + original.id, { data: { notes } });
    assert.equal((await edit('Manual update')).status(), 200);
    await approve(page).click();
    await page.getByText(/training plan changed/).waitFor();
    assert.equal((await workout()).notes, 'Manual update');
    assert.equal((await edit(original.notes)).status(), 200);
    assert(recovered);
    assert.equal(body.undone, true);
    assert(await peer.getByText(/Change undone/).isVisible());
    console.log('Proposal replay, undo, history and stale edit passed');
};
