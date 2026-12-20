// Production browser checks. Run only on a disposable local design-QA database.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { DATABASE_URL, QA_PASSWORD, QA_OUT, CHROMIUM_PATH, NEXTAUTH_URL } = process.env;
const origin = new URL(NEXTAUTH_URL).origin;
const dbUrl = new URL(DATABASE_URL);
assert.equal(new URL(origin).protocol, 'https:');
for (const url of [new URL(origin), dbUrl]) assert.equal(url.hostname, '127.0.0.1');
assert.equal(dbUrl.pathname, '/runflow_qa');
assert(QA_PASSWORD && QA_OUT);
const db = new Client({ connectionString: DATABASE_URL });
const rows = async (sql, ...args) => (await db.query(sql, args)).rows;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const idle = page => page.waitForLoadState('networkidle');
const custom = page => page.getByText('Custom Name', { exact: true }).locator('../input');
const notes = page => page.getByText('Notes', { exact: true }).locator('../textarea');
const close = page => button(page, 'Close workout editor').click();
const current = page => page.locator('#week-' + monday);
let monday, nextMonday;

async function fixture(multi) {
    const id = randomUUID(), goal = randomUUID(), email = 'studio-' + id + '@runflow.local';
    const [instance] = await rows(`SELECT current_database() db, inet_server_addr()::text host, inet_server_port() port,
        current_setting('data_directory') dir, date_trunc('week', now() at time zone 'UTC')::date::text monday,
        (date_trunc('week', now() at time zone 'UTC')::date+7)::text next`);
    assert.equal(instance.db, 'runflow_qa');
    assert.equal(instance.host, '127.0.0.1/32');
    assert.equal(instance.port, Number(dbUrl.port));
    assert.equal(instance.dir, process.env.QA_PGDATA);
    monday = instance.monday;
    nextMonday = instance.next;
    await rows(`INSERT INTO "User" (id,email,name,"emailVerified","passwordHash","authMethod","updatedAt","trainingTimezone","ftpWatts")
        SELECT $1,$2,'Studio Athlete',"emailVerified","passwordHash","authMethod",now(),'UTC',220
        FROM "User" WHERE email='qa@runflow.local'`, id, email);
    if (multi) {
        // Calendar opens the most recently created active plan. Equal creation
        // timestamps would break the tie by random fixture ID.
        await rows(`INSERT INTO "Goal" (id,"userId",name,"raceType",sport,"planStartDate","raceDate","createdAt","updatedAt")
            VALUES ($1,$2,'Winter tri','SPRINT_TRI','TRIATHLON',$3::date-35,$3::date+42,now(),now()),
                   ($4,$2,'Spring run','FIVE_K','RUN',$3::date+49,$3::date+100,now()-interval '1 day',now())`, goal, id, monday, randomUUID());
        await rows(`INSERT INTO "Workout" (id,"goalId","scheduledDate","workoutType",sport,description,"targetDistance","targetDuration","plannedTss","updatedAt")
            VALUES ($1,$2,$3::date+time '12:00','SWIM','SWIM','Pool',1200,1800,25,now()),
                   ($4,$2,$3::date+1+time '12:00','RIDE','BIKE','Trainer',null,1800,35,now()),
                   ($5,$2,$3::date+3+time '12:00','EASY','RUN','Recovery',6000,2100,38,now()),
                   ($6,$2,$3::date+5+time '12:00','STRENGTH','STRENGTH','Gym',null,2700,20,now())`,
            randomUUID(), goal, monday, randomUUID(), randomUUID(), randomUUID());
    }
    if (multi) {
        await rows(`INSERT INTO "Workout" (id,"goalId","scheduledDate","workoutType",sport,description,"updatedAt")
            VALUES ($1,$2,$3::date+13+time '12:00','EASY','RUN','Next block',now())`, randomUUID(),goal,monday);
    }
    return { goal, id, email };
}

async function login(page, email) {
    await page.goto('/login');
    await idle(page);
    if (await button(page, 'Got it').isVisible()) await button(page, 'Got it').click();
    await button(page, 'Email').click();
    await page.locator('#login-email').fill(email);
    await page.locator('#login-password').fill(QA_PASSWORD);
    const checked = page.waitForResponse(r => r.url().endsWith("/api/user/consent/check"));
    await page.locator('form button[type=submit]').click();
    await page.waitForURL(url => ['/', '/onboarding'].includes(url.pathname));
    await idle(page);
    const dialog = page.getByRole('dialog', { name: /Legal Update/ });
    if ((await (await checked).json()).needsReconsent) {
        await dialog.waitFor();
        for (const box of await dialog.getByRole('checkbox').all()) await box.press('Space');
        await button(page, 'Accept & Continue').click();
        await dialog.waitFor({ state: 'hidden' });
    }
}
async function athlete(browser, multi) {
    const user = await fixture(multi);
    const ctx = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, serviceWorkers: 'block',
        extraHTTPHeaders: { 'X-Forwarded-For': multi ? '127.0.0.32' : '127.0.0.31' },
        timezoneId: 'UTC', reducedMotion: 'reduce', viewport: multi ? {width:768,height:1024} : {width:360,height:800} });
    await ctx.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    ctx.setDefaultTimeout(15000);
    const page = await ctx.newPage();
    await login(page, user.email);
    return { ...user, ctx, page };
}

async function firstWeek(browser) {
    const { page, id, ctx } = await athlete(browser, false);
    // Login may already have opened the plan-only shortcut. Exercise the
    // full onboarding wizard, whose Skip skips import rather than plan creation.
    await page.goto('/onboarding?step=0', {waitUntil:'networkidle'});
    await page.getByText('Step 1 of 5', {exact:true}).waitFor();
    await page.getByText('Skip for now', { exact: true }).click();
    await page.getByRole('heading', {name:'Experience Level'}).waitFor();
    await page.getByText('Intermediate', { exact: true }).click();
    await button(page, 'Continue').click();
    await page.locator('input[placeholder*="Berlin"]').fill('Winter 5K');
    await button(page, 'Generate Training Plan').click();
    const prescription = new Date().getUTCDay() === 0 ? /Today · Long Run: 6.3km/ : /Next up:.*Long Run: 6.3km/;
    await page.getByText(prescription).first().waitFor({ timeout: 30000 });
    await page.screenshot({path: QA_OUT + '/new-week.png'});
    await button(page, 'Complete').first().click();
    await page.getByLabel('Mark as completed').check();
    await button(page, 'Save').click();
    await page.getByText('Completed · manual').first().waitFor();
    await page.reload({waitUntil:'networkidle'});
    await page.getByText('Completed · manual').first().waitFor();
    const [result] = await rows(`SELECT count(*)::int done,
        (SELECT count(*)::int FROM "Activity" WHERE "userId"=$1) activities
        FROM "Workout" w JOIN "Goal" g ON w."goalId"=g.id WHERE g."userId"=$1 AND w."isCompleted"`, id);
    assert.deepEqual(result, {done:1, activities:0});
    const completion = (await page.locator('body').innerText()).match(/\d+ \/ \d+ TSS/)?.[0];
    assert.equal(completion, '42 / 42 TSS');
    console.log('First plan and manual completion', result, completion);
    await ctx.close();
}

async function studio(browser) {
    const { page, ctx, goal, email } = await athlete(browser, true);
    const peer = await ctx.newPage();
    const path = '/plan-advanced/' + goal;
    const workout = async () => (await rows(`SELECT id, revision, notes, "structuredSteps" FROM "Workout"
        WHERE "goalId"=$1 AND description='Trainer' AND "scheduledDate"<$2::date`, goal,nextMonday))[0];
    const original = await workout();
    const patch = '**/workouts/' + original.id;
    const response = p => p.waitForResponse(r => r.request().method()==='PATCH' && r.url().endsWith(original.id));
    const open = async p => {
        await current(p).getByText('Trainer').first().click();
        await notes(p).waitFor();
    };
    for (const p of [page,peer]) {
        await p.goto(path, {waitUntil:'networkidle'});
        await current(p).getByText('Trainer').first().waitFor();
        if (p === page) await page.screenshot({path:QA_OUT+'/studio.png'});
        await open(p);
        assert((await current(p).boundingBox()).width >= 350, 'Keep the week readable beside the tablet editor');
    }
    await notes(page).fill('First save');
    await button(page,'Add Repeat Group').click();
    await page.locator('select').filter({has:page.locator('option[value=distance]')}).last().selectOption('time');
    const duration = page.getByPlaceholder('mm:ss').last();
    await duration.fill('03:00');
    await duration.blur();
    await page.getByText('Saved', {exact:true}).first().waitFor();
    await idle(page);
    const committed = await workout();
    assert.equal(committed.notes, 'First save');
    assert(committed.structuredSteps);
    const file = page.waitForEvent('download');
    await page.getByText(/Export .ZWO/i).first().click();
    const xml = await fs.readFile(await (await file).path(), 'utf8');
    const parsed = await page.evaluate(xml => {
        const doc = new DOMParser().parseFromString(xml,'application/xml');
        const group = doc.querySelector('IntervalsT');
        const total = [...doc.querySelectorAll('workout > *')].reduce((seconds, node) => {
            const n = name => Number(node.getAttribute(name));
            return seconds + n('Duration') + n('Repeat') * (n('OnDuration')+n('OffDuration'));
        }, 0);
        return [total,...['Repeat','OnDuration','OnPower','OffDuration'].map(k=>Number(group.getAttribute(k)))];
    },xml);
    console.log('ZWO seconds, repeats, effort, FTP fraction, recovery', parsed);
    assert.deepEqual(parsed,[2700,3,180,1,60]);
    const conflict = response(peer);
    await notes(peer).fill('Other draft');
    assert.equal((await conflict).status(),409);
    await peer.getByText(/changed elsewhere/).waitFor();
    assert.equal(await notes(peer).inputValue(),'Other draft');
    assert.deepEqual(await workout(), committed);
    await peer.screenshot({path:QA_OUT+'/conflict.png'});
    if (process.argv.includes('--navigation-probe')) {
        await peer.getByTitle('Back to Dashboard').click();
        await peer.waitForTimeout(1000);
        console.log('After toolbar navigation with unsaved draft',new URL(peer.url()).pathname === '/' ? 'dashboard' : 'editor');
    } else {
        const confirmation = peer.waitForEvent('dialog');
        peer.once('dialog', d=>d.dismiss());
        await peer.getByTitle('Back to Dashboard').click();
        assert.match((await confirmation).message(), /Discard unsaved/);
        assert.equal(await notes(peer).inputValue(),'Other draft');
        peer.once('dialog', d=>d.accept());
        await close(peer);
    }
    await peer.close();
    await page.route(patch, r=>r.fulfill({status:503,json:{}}), {times:1});
    await notes(page).fill('Save after outage');
    await close(page);
    await page.getByText(/Unsaved changes/).waitFor();
    assert.equal(await notes(page).inputValue(),'Save after outage');
    assert.deepEqual(await workout(),committed);
    await button(page,'Retry save').click();
    await page.getByText('Saved',{exact:true}).first().waitFor();
    assert.equal((await workout()).notes,'Save after outage');
    await custom(page).fill('x'.repeat(121));
    await page.getByText(/120 character/).waitFor();
    await custom(page).fill('');
    await page.getByText('Saved',{exact:true}).first().waitFor();
    await close(page);
    const target = page.locator('#week-' + nextMonday);
    await current(page).getByTitle('Copy Week').click();
    await target.getByTitle('Paste Week').click();
    const copied = page.waitForResponse(r=>r.url().endsWith('/copy-week'));
    await button(page, 'Paste Workouts').click();
    assert.equal((await copied).status(),200);
    await target.getByText('Trainer').first().waitFor();
    const copies = await rows(`SELECT notes,"structuredSteps","isCompleted" FROM "Workout"
        WHERE "goalId"=$1 AND "scheduledDate">=$2::date AND "scheduledDate"<$2::date+7`,goal,nextMonday);
    assert.equal(copies.length,5);
    assert(copies.every(w=>!w.isCompleted));
    assert.deepEqual(copies.find(w=>w.structuredSteps)?.structuredSteps, committed.structuredSteps);
    console.log('Copied structured week, four uncompleted workouts');
    await page.goto('/calendar');
    await page.goBack({waitUntil:'networkidle'});
    await open(page);
    assert.equal(await notes(page).inputValue(),'Save after outage');
    await close(page);
    await page.goForward({waitUntil:'networkidle'});
    await page.goto(path, {waitUntil:'networkidle'});
    await open(page);
    const cookie = (await ctx.cookies()).find(c=>c.name.endsWith('session-token'));
    assert(cookie);
    await ctx.addCookies([{...cookie,expires:Math.floor(Date.now()/1000)+2}]);
    await page.waitForTimeout(2300);
    assert(!(await ctx.cookies()).some(c=>c.name.endsWith('session-token')));
    const expired = response(page);
    await notes(page).fill('Draft after expiry');
    assert.equal((await expired).status(),401);
    await page.getByText(/Session expired/).waitFor();
    assert.equal((await workout()).notes, 'Save after outage');
    const auth = await ctx.newPage();
    await login(auth,email);
    await button(page,'Retry save').click();
    await page.getByText('Saved',{exact:true}).first().waitFor();
    assert.equal((await workout()).notes,'Draft after expiry');
    await page.reload({waitUntil:'networkidle'});
    assert.equal(new URL(page.url()).pathname,path);
    await open(page);
    assert.equal(await notes(page).inputValue(),'Draft after expiry');
    const [copy] = await rows(`SELECT notes FROM "Workout" WHERE "goalId"=$1 AND description='Trainer'
        AND "scheduledDate">=$2::date`, goal,nextMonday);
    assert.equal(copy.notes,'Save after outage');
    console.log('Studio conflict, offline retry, validation, navigation and expiry passed');
    await close(page);
    await missed(page,goal);
}

async function missed(page,goal) {
    await page.setViewportSize({width:1366,height:768});
    await page.goto('/calendar', {waitUntil:'networkidle'});
    const planned = page.getByTitle(/Planned workout.*drag to reschedule/);
    await page.getByRole('region',{name:'Calendar summary'}).waitFor();
    await planned.first().click();
    const move = page.getByLabel('Move to date');
    assert.equal(await move.inputValue(), monday);
    await page.getByTestId('workout-compliance-summary').getByText(/Missed/).waitFor();
    const [pool] = await rows(`SELECT id, revision FROM "Workout" WHERE "goalId"=$1
        AND description='Pool' AND "scheduledDate"<$2::date`, goal,nextMonday);
    const sunday = new Date(Date.parse(nextMonday)-86400000).toISOString().slice(0,10);
    await move.fill(sunday);
    const moved = page.waitForResponse(r=>r.request().method()==='PATCH' && r.url().endsWith(pool.id));
    await button(page, 'Move workout').click();
    assert.equal((await moved).status(),200);
    await page.reload({waitUntil:'networkidle'});
    const [updated] = await rows(`SELECT "scheduledDate"::date::text AS day, revision, "isCompleted"
        FROM "Workout" WHERE id=$1`,pool.id);
    assert.deepEqual(updated, {day:sunday, revision:pool.revision+1, isCompleted:false});
    console.log('Missed swim moved without marking complete');
}

(async () => {
    await db.connect();
    const browser = await chromium.launch({executablePath:CHROMIUM_PATH});
    try {
        if (process.argv.includes('--missed-only')) {
            const {page,goal} = await athlete(browser,true);
            return await missed(page,goal);
        }
        if (!process.argv.includes('--studio-only')) await firstWeek(browser);
        await studio(browser);
    } finally { await browser.close(); await db.end(); }
})().catch(err=>{ console.error(err.message.slice(0,600)); process.exitCode = 1; });
