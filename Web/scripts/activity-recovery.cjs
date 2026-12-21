// Disposable loopback database only. See docs/qa/activity-2026-12-20/REPORT.md.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { DATABASE_URL, QA_PASSWORD, CHROMIUM_PATH, NEXTAUTH_URL, QA_PGDATA } = process.env;
const origin = new URL(NEXTAUTH_URL).origin;
const url = new URL(DATABASE_URL);
assert.equal(origin, 'https://127.0.0.1:3449');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/runflow_qa');
assert(!url.search && QA_PASSWORD && QA_PGDATA);
const db = new Client({ connectionString: DATABASE_URL });
const baseline = process.argv.includes('--baseline');
const check = (label, actual, expected) => {
    console.log(label, actual);
    if (!baseline) assert.deepEqual(actual, expected, label);
};
async function athlete(browser, imperial, address) {
    const id = 'activity-' + randomUUID();
    const email = id + '@runflow.local';
    const result = await db.query(
        `INSERT INTO "User"
        (id,email,name,"passwordHash","emailVerified","authMethod","thresholdPace","healthTrackingEnabled","useImperial","updatedAt")
        SELECT $1,$2,'Activity Test',"passwordHash","emailVerified","authMethod",300,true,$3,now()
        FROM "User" WHERE email='qa@runflow.local'`,
        [id, email, imperial],
    );
    assert.equal(result.rowCount, 1);
    await db.query(
        `INSERT INTO "UserConsent" (id,"userId","consentType",action,"policyVersion")
        SELECT $1||kind,$1,kind,'GRANTED',version FROM (VALUES
        ('HEALTH_DATA','1.0'),('TERMS','2026-02-25'),('PRIVACY','2026-02-25'),('AGE_REQUIREMENT','1.0')) v(kind,version)`,
        [id],
    );
    await db.query(
        `INSERT INTO "Goal" (id,"userId",name,"updatedAt","raceDate")
        VALUES ($1,$1,'Activity goal',now(),now()+interval '60 days')`,
        [id],
    );
    const context = await browser.newContext({
        baseURL: origin,
        ignoreHTTPSErrors: true,
        serviceWorkers: 'block',
        timezoneId: 'UTC',
        extraHTTPHeaders: { 'X-Forwarded-For': address },
        viewport: { width: 390, height: 844 },
    });
    await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('response', (r) => {
        if (r.status() >= 400) console.log('HTTP', r.status(), new URL(r.url()).pathname);
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    await page.goto('/login');
    await button('Got it').click();
    await button('Email').click();
    await page.locator('#login-email').fill(email);
    await page.locator('#login-password').fill(QA_PASSWORD);
    await page.locator('form button[type=submit]').click();
    await page.waitForURL(origin + '/');
    await page.goto('/activities', { waitUntil: 'networkidle' });
    assert.equal((await (await context.request.get('/api/auth/session')).json()).user.id, id);
    const manual = async (title, type, time, distance, duration) => {
        await button('Add manual activity entry').click();
        await page.getByLabel('Title *', { exact: true }).fill(title);
        await page.getByLabel('Date & Time *').fill(time);
        await page.getByLabel('Type', { exact: true }).selectOption(type);
        await page.getByLabel(/^Dist \(/).fill(distance);
        await page.getByLabel('Dur (min) *').fill(duration);
    };
    const save = async (buttonName = 'Save Activity', path = '/api/activities') => {
        const response = page.waitForResponse((r) => r.url() === origin + path && r.request().method() === 'POST');
        await button(buttonName).click();
        return response;
    };
    return { id, context, page, manual, save, button };
}

async function run(browser) {
    await db.connect();
    const { rows } = await db.query(`SELECT current_database() db, inet_server_addr()::text host,
        inet_server_port() port, current_setting('data_directory') dir`);
    assert.deepEqual(rows, [{ db: 'runflow_qa', host: '127.0.0.1/32', port: Number(url.port), dir: QA_PGDATA }]);
    const subnet = Math.floor(Math.random() * 250) + 1;
    const { id, context, page, manual, save, button } = await athlete(browser, false, '127.0.' + subnet + '.51');
    const date = new Date().toISOString().slice(0, 10);
    const api = async (path) => {
        const response = await context.request.get('/api/' + path);
        assert.equal(response.status(), 200);
        return response.json();
    };
    const summary = async () => {
        await page.goto('/calendar', { waitUntil: 'networkidle' });
        return (await page.getByRole('region', { name: 'Calendar summary' }).innerText()).replace(/\s+/g, ' ');
    };
    await manual('Morning run', 'RUN', date + 'T00:01', '5', '25');
    const modal = page.getByRole('dialog', { name: 'Manual Entry' });
    const hold = Promise.withResolvers();
    const reached = page.waitForRequest((r) => r.url() === origin + '/api/activities' && r.method() === 'POST');
    await page.route(
        '**/api/activities',
        async (route) => {
            await hold.promise;
            await route.fulfill({ status: 503, body: 'Temporary error' });
        },
        { times: 1 },
    );
    await button('Save Activity').click();
    await reached;
    check('Fields locked during save', await modal.getByLabel('Title *').isDisabled(), true);
    await page.keyboard.press('Escape');
    check('Busy form stays open', await modal.isVisible(), true);
    hold.resolve();
    if (baseline && !(await modal.isVisible())) await button('Add manual activity entry').click();
    await modal.getByRole('alert').waitFor();
    check('Actionable recovery', (await modal.getByRole('alert').innerText()).includes('retry'), true);
    assert.equal(await modal.getByLabel('Title *').inputValue(), 'Morning run');
    if (!baseline) {
        const warning = page.waitForEvent('dialog');
        await page.evaluate(() => {
            setTimeout(() => location.reload(), 0);
        });
        const prompt = await warning;
        assert.equal(prompt.type(), 'beforeunload');
        await prompt.dismiss();
        assert.equal(await modal.getByLabel('Title *').inputValue(), 'Morning run');
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        const filtered = page.waitForResponse(
            (r) => r.url().includes('/api/activities?') && r.url().includes('source=manual'),
        );
        await page.getByLabel('Source', { exact: true }).selectOption('manual');
        assert.equal((await filtered).status(), 200);
        await button('Add manual activity entry').click();
        assert.equal(await modal.getByLabel('Title *').inputValue(), 'Morning run');
        console.log('Draft survived canceled refresh and source switch');
        // Lose the response after the database commit, then retry the unchanged form.
        let committedStatus;
        await page.route(
            '**/api/activities',
            async (route) => {
                const response = await route.fetch();
                committedStatus = response.status();
                await route.abort('failed');
            },
            { times: 1 },
        );
        await button('Save Activity').click();
        await modal.getByText(/could not be confirmed/).waitFor();
        assert.equal(committedStatus, 200);
        assert.equal(await modal.getByLabel('Title *').inputValue(), 'Morning run');
    }
    const saved = await save();
    assert.equal(saved.status(), 200);
    const result = await saved.json();
    const runId = result.id;
    if (!baseline) {
        assert.equal(result.duplicate, true);
        assert.deepEqual((await db.query('SELECT id FROM "Activity" WHERE "userId"=$1', [id])).rows, [{ id: runId }]);
        console.log('Retry after lost response kept exactly one run');
    }
    const fitness = await db.query(
        'SELECT "runningTss",trimp FROM "DailyFitness" WHERE "userId"=$1 ORDER BY date DESC LIMIT 1',
        [id],
    );
    assert.deepEqual(fitness.rows, [{ runningTss: 41.7, trimp: 62.5 }]);
    const dash = (await api('dashboard')).stats;
    check('Dashboard run TSS and TRIMP', [dash.weeklyActualTss, dash.weeklyActualTrimp], [42, 63]);
    const before = await summary();
    console.log('Calendar before rename', before);
    await page.goto('/activities', { waitUntil: 'networkidle' });
    await page.getByRole('button').filter({ hasText: 'Morning run' }).first().click();
    await button('Edit activity name').click();
    await page.getByLabel('Activity name input').fill('Run to gym');
    const renamed = page.waitForResponse(
        (r) => r.url().endsWith('/api/activities/' + runId) && r.request().method() === 'PATCH',
    );
    await button('Save activity name').click();
    assert.equal((await renamed).status(), 200);
    await page.getByRole('heading', { name: 'Run to gym' }).waitFor();
    await button('Close activity details').click();
    await page.waitForLoadState('networkidle');
    if (!baseline) await page.getByText('Run to gym', { exact: true }).filter({ visible: true }).waitFor();
    check(
        'List after rename',
        await page.getByText('Run to gym', { exact: true }).filter({ visible: true }).count(),
        1,
    );
    const after = await summary();
    console.log('Calendar after rename', after);
    check(
        'Stable mileage and load',
        before === after && after.includes('Run 5.0 km') && after.includes('TSS 42 /'),
        true,
    );
    await page.goto('/activities', { waitUntil: 'networkidle' });
    await manual('Indoor trainer', 'VIRTUAL_RIDE', date + 'T00:09', '15', '30');
    assert.equal((await save()).status(), 200);
    const rides = page.waitForResponse((r) => r.url().includes('/api/activities?') && r.url().includes('type=RIDE'));
    await button('Rides').click();
    assert.equal((await rides).status(), 200);
    if (!baseline) await page.getByText('Indoor trainer', { exact: true }).filter({ visible: true }).waitFor();
    check(
        'Rides includes trainer',
        await page.getByText('Indoor trainer', { exact: true }).filter({ visible: true }).count(),
        1,
    );
    check('Dashboard with trainer', (await api('dashboard')).stats.weeklyActualTss, 117);
    // Put both sentinel activities past two API page boundaries, with tied start times.
    await db.query(
        `INSERT INTO "Activity" (id,"userId",name,source,type,"startDate",distance,"movingTime","elapsedTime",trimp,"updatedAt")
        SELECT $1||'-walk-'||i,$1,'Walk '||i,'MANUAL','WALK',current_date+interval '20 minutes',10,10,10,1,now()
        FROM generate_series(1,2000) AS i`,
        [id],
    );
    const dense = (await api('dashboard')).stats;
    check('Dashboard dense week', [dense.weeklyActualDurationSec, dense.weeklyActualTss], [23300, 2117]);
    check('Calendar dense week', (await summary()).includes('TSS 2117 /'), true);
    await page.goto('/activities', { waitUntil: 'networkidle' });
    const peer = await athlete(browser, true, '127.0.' + subnet + '.52');
    await peer.manual('Miles', 'RUN', date + 'T00:01', '5', '40');
    check('Manual miles', await peer.page.getByLabel('Dist (mi) *').count(), 1);
    assert.equal((await peer.save()).status(), 200);
    check(
        'Five miles in metres',
        Math.round((await db.query('SELECT distance FROM "Activity" WHERE "userId"=$1', [peer.id])).rows[0].distance),
        8047,
    );
    if (!baseline) {
        const miles = peer.page.getByRole('button').filter({ hasText: 'Miles' }).first();
        await miles.waitFor();
        assert.match(await miles.innerText(), /5.0 mi/);
        assert.match(await miles.innerText(), /8:00\/mi/);
        await miles.click();
        const details = peer.page.getByRole('dialog', { name: 'Miles' });
        await details.getByText('5.00', { exact: true }).waitFor();
        await details.getByText('/mi', { exact: true }).waitFor();
        await peer.button('Close activity details').click();
        console.log('Imperial distance and pace verified in list and details');
    }
    await manual('Private draft', 'RUN', date + 'T00:30', '3', '14');
    // Simulate another tab replacing the session before the first tab receives a session event.
    const original = await context.cookies();
    await context.addCookies(await peer.context.cookies());
    assert.equal((await api('auth/session')).user.id, peer.id);
    check('Stale manual save', (await save()).status(), 409);
    await context.addCookies(original);
    if (!baseline) {
        await modal.getByText(/Account changed/).waitFor();
        await button('Discard draft').click();
        await context.addCookies(await peer.context.cookies());
        const stale = page.waitForResponse((r) => r.url().includes('/api/activities?'));
        await button('Refresh activities').click();
        assert.equal((await stale).status(), 409);
        assert.equal(await page.getByText('Miles', { exact: true }).count(), 0);
        for (const endpoint of [
            'analytics/history',
            'analytics/cycling',
            'analytics/stats',
            'dashboard',
            'plans',
            'calendar/status-tags',
        ]) {
            const result = await context.request.get('/api/' + endpoint, { headers: { 'X-RunFlow-Athlete': id } });
            assert.equal(result.status(), 409, endpoint);
        }
        await context.addCookies(original);
        console.log('Stale list refresh and six summary requests rejected');
    }
    await page.goto('/activities', { waitUntil: 'networkidle' });
    await button('Import activity file').click();
    const gpx = `<gpx version="1.1"><trk><name>Private file</name><type>running</type><trkseg>
        <trkpt lat="52" lon="4"><time>${date}T00:35:00Z</time></trkpt>
        <trkpt lat="52.01" lon="4"><time>${date}T00:40:00Z</time></trkpt>
        </trkseg></trk></gpx>`;
    await page
        .locator('input[type=file]')
        .setInputFiles({ name: 'run.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx) });
    await context.addCookies(await peer.context.cookies());
    check('Stale GPX upload', (await save('Import Activity', '/api/activities/upload')).status(), 409);
    if (!baseline) {
        await page
            .getByRole('dialog')
            .getByText(/Account changed/)
            .waitFor();
        await context.addCookies(original);
        const resume = Promise.withResolvers();
        const refreshing = page.waitForRequest((r) => r.url().includes('/api/activities?'));
        await page.route('**/api/activities?*', async (route) => {
            await resume.promise;
            await route.continue().catch(() => {});
        });
        try {
            assert.equal((await save('Import Activity', '/api/activities/upload')).status(), 201);
            await refreshing;
            await page.getByRole('dialog', { name: 'Import Activity File' }).waitFor({ state: 'hidden' });
        } finally {
            resume.resolve();
        }
        assert.equal(
            (
                await db.query('SELECT count(*)::int AS n FROM "Activity" WHERE "userId"=$1 AND source=$2', [
                    id,
                    'GPX_UPLOAD',
                ])
            ).rows[0].n,
            1,
        );
        console.log('Import confirmed while list refresh held');
    }
    check(
        'Peer row count',
        (await db.query('SELECT count(*)::int AS n FROM "Activity" WHERE "userId"=$1', [peer.id])).rows[0].n,
        1,
    );
}
(async () => {
    const browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
    try {
        await run(browser);
    } finally {
        await browser.close();
        await db.end();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
