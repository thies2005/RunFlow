// Run from Web against a disposable, seeded HTTPS QA instance only. See the training week report.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { Client } = require('pg');
const { DATABASE_URL, QA_PASSWORD, CHROMIUM_PATH, NEXTAUTH_URL, QA_OUT } = process.env;
const origin = new URL(NEXTAUTH_URL).origin;
const dbURL = new URL(DATABASE_URL);
assert.equal(new URL(origin).protocol, 'https:');
for (const url of [new URL(origin), dbURL]) assert.equal(url.hostname, '127.0.0.1');
assert.equal(dbURL.pathname, '/runflow_qa');
assert(!dbURL.search && QA_PASSWORD);
const db = new Client({ connectionString: DATABASE_URL });
const uid = 'history-' + randomUUID();
const email = uid + '@runflow.local';
const baseline = process.argv.includes('--baseline');
const day = 86400000;
const today = Math.floor(Date.now() / day) * day;
const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * day;
const iso = t => new Date(t).toISOString().slice(0, 10);
const rows = [];
const failures = [];
function check(name, actual, expected) {
    try { assert.deepEqual(actual, expected); }
    catch {
        failures.push({ name, actual, expected });
        console.log('DIFF', JSON.stringify(failures.at(-1)));
    }
}

async function setup() {
    await db.connect();
    const isolation = await db.query(`SELECT current_database() = 'runflow_qa' AND inet_server_addr() = '127.0.0.1'
        AND inet_server_port() = $1 AND current_setting('data_directory') = '/tmp/week-pg' AS isolated`, [Number(dbURL.port)]);
    assert(isolation.rows[0].isolated);
    assert.equal((await db.query(`INSERT INTO "User"
        (id,email,name,"passwordHash","emailVerified","authMethod",sex,"hrMax","hrRest",weight,"thresholdPace","healthTrackingEnabled","updatedAt")
        SELECT $1,$2,'History Test',"passwordHash","emailVerified","authMethod",sex,"hrMax","hrRest",weight,"thresholdPace",true,now()
        FROM "User" WHERE email='qa@runflow.local'`, [uid, email])).rowCount, 1);
    await db.query(`INSERT INTO "UserConsent" (id,"userId","consentType",action)
        SELECT $1||id,$1,"consentType",action FROM "UserConsent"
        WHERE "userId"=(SELECT id FROM "User" WHERE email='qa@runflow.local')`, [uid]);
    await db.query(`INSERT INTO "Goal" (id,"userId",name,"updatedAt","raceDate")
        VALUES ($1,$1,'History goal',now(),now()+interval '60 days')`, [uid]);
    await db.query(`INSERT INTO "Workout" (id,"goalId","scheduledDate","workoutType",description,phase,"order",
        "targetDuration","plannedTss","isCompleted","updatedAt")
        VALUES ($1,$1,$2,'EASY','Manual history completion','BUILD',1,1800,25,true,now())`, [uid, new Date(monday + 12 * 3600000)]);
}

// Newest first. Include both occurrences of 01:30 in New York and a UTC year boundary.
function fixture(i) {
    const run = i % 2 === 1;
    const record = i === 501;
    const t = i <= 6 ? monday + 3600000 * i
        : i <= 100 ? today - (10 + i / 4) * day
        : i <= 102 ? Date.parse('2026-11-01T05:30Z') + (i - 101) * 3600000
        : i <= 497 ? today - (49 + (i - 103) * 0.75) * day
        : i === 498 ? Date.parse('2026-01-01T00:15Z')
        : Date.parse('2025-12-31T23:45Z') - (i - 499) * 3600000;
    return { i, t, run, distance: record ? 42195 : run ? 5000 : 12000, seconds: record ? 10800 : run ? 1500 : 1800,
        load: record ? 225 : run ? 30 : 20, watts: run ? null : i === 3000 ? 900 : i === 502 ? 700 : 300 };
}

async function seed(n) {
    const next = Array.from({ length: n - rows.length }, (_, k) => fixture(rows.length + k + 1));
    await db.query(`INSERT INTO "Activity" (id,"userId",source,type,name,"startDate",distance,"movingTime","elapsedTime",
        "hasHeartrate","averageHr","hrZone2Time","hrZone5Time","runningTss","bikeTss",trimp,"averageWatts","maxWatts","powerZone1Time","powerZone2Time","updatedAt")
        SELECT $1||'-'||i,$1,'MANUAL',(CASE WHEN run THEN 'RUN' ELSE 'RIDE' END)::"ActivityType",
        'History '||i,to_timestamp(t/1000.0) AT TIME ZONE 'UTC',distance,seconds,seconds,true,145,
        CASE WHEN i=501 THEN 0 ELSE seconds END,CASE WHEN i=501 THEN seconds ELSE 0 END,
        CASE WHEN run THEN load END,CASE WHEN NOT run THEN load END,load,
        CASE WHEN NOT run THEN 140 END,watts,0,CASE WHEN NOT run THEN seconds END,now()
        FROM jsonb_to_recordset($2::jsonb) AS a(i int,t bigint,run boolean,distance int,seconds int,load int,watts int)`,
    [uid, JSON.stringify(next)]);
    rows.push(...next);
    // SQL fixtures bypass the production import hook. Invalidate only this synthetic athlete's cache.
    await db.query('DELETE FROM "DailyFitness" WHERE "userId"=$1', [uid]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM "Activity" WHERE "userId"=$1', [uid])).rows[0].n, n);
}

const sum = (rs, key) => rs.reduce((s, r) => s + r[key], 0);
function totals(rs) {
    const runs = rs.filter(r => r.run);
    const rides = rs.filter(r => !r.run);
    return { runCount: runs.length, bikeCount: rides.length, totalActivities: rs.length, runDistanceM: sum(runs, 'distance'),
        bikeDistanceM: sum(rides, 'distance'), movingTimeSec: sum(rs, 'seconds') };
}

// Direct exponential convolution over individual sessions, independent of the cache recurrence.
function close(date, tau) {
    const end = Date.parse(date);
    return rows.reduce((v, r) => {
        const age = Math.floor((end + day - 1 - r.t) / day);
        return age < 0 ? v : v + r.load * (Math.exp(-age / tau) - Math.exp(-(age + 1) / tau));
    }, 0);
}

async function run(browser) {
    await setup();
    await seed(499);
    const context = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, serviceWorkers: 'block',
        extraHTTPHeaders: { 'X-Forwarded-For': '127.0.0.24' }, viewport: { width: 1366, height: 900 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const button = name => page.getByRole('button', { name, exact: true });
    const body = () => page.locator('body').innerText();
    const api = async (path, method = 'GET', data) => {
        const res = await context.request.fetch('/api/' + path, { method, data, maxRedirects: 0 });
        assert(res.ok(), path + ' ' + res.status());
        return res.json();
    };
    await page.goto('/login');
    await button('Got it').click();
    await button('Email').click();
    await page.locator('#login-email').fill(email);
    await page.locator('#login-password').fill(QA_PASSWORD);
    const checked = page.waitForResponse(r => r.url().endsWith('/api/user/consent/check'));
    await page.locator('form button[type=submit]').click();
    const consent = await (await checked).json();
    await page.waitForURL(origin + '/');
    if (consent.needsReconsent) {
        const dialog = page.getByRole('dialog', { name: /Legal Update/ });
        await dialog.waitFor();
        for (const box of await dialog.getByRole('checkbox').all()) { await box.focus(); await page.keyboard.press('Space'); }
        await button('Accept & Continue').click();
        await dialog.waitFor({ state: 'hidden' });
    }
    await page.waitForLoadState('networkidle');
    assert.equal((await api('auth/session')).user.email, email);
    const dashboard = (await body()).replace(/\s+/g,' ');
    for (const value of ['Weekly run 15.0km', '1/1 workouts completed', 'Completed · manual', 'Weekly Bike TSS 60']) {
        check('Dashboard displays ' + value, dashboard.includes(value), true);
    }
    const dash = (await api('dashboard')).stats;
    console.log('Week', dash.currentWeekMileage, dash.weeklyActualDurationSec, dash.weeklyActualTss);
    check('Dashboard km, seconds, TSS', [dash.currentWeekMileage,dash.weeklyActualDurationSec,dash.weeklyActualTss], [15,11700,175]);
    await page.goto('/calendar', { waitUntil: 'networkidle' });
    const calendar = (await page.getByRole('region', {name:'Calendar summary'}).innerText()).replace(/\s+/g,' ');
    console.log('Calendar', calendar);
    for (const value of ['Recorded / planned TSS 150 / 25', 'Run 15.0 km', 'Bike 1.5h']) {
        check('Calendar displays ' + value, calendar.includes(value), true);
    }
    const range = r => page.getByRole('group', { name: 'Analytics history range' }).first().getByRole('button', { name: r, exact: true });
    const select = async r => {
        await range(r).click();
        await page.getByText('Combined Fitness', { exact: true }).waitFor();
        await page.getByText('Combined Fitness', {exact:true}).locator('..').filter({hasText:/[1-9]\d*\s*CTL/}).waitFor();
    };
    const sport = name => page.getByRole('group', {name:'Analytics sport'}).getByRole('button', {name,exact:true});
    const cards = async (rs, label, imperial = false) => {
        const summary = totals(rs);
        const unit = imperial ? 'mi' : 'km';
        const scale = imperial ? 1609.344 : 1000;
        const text = (await body()).replace(/\s+/g,' ');
        const expected = [summary.totalActivities+' total activities',summary.runCount+' runs recorded',summary.bikeCount+' rides recorded',
            (summary.runDistanceM / scale).toFixed(1)+' '+unit,(summary.bikeDistanceM / scale).toFixed(1)+' '+unit,(summary.movingTimeSec/3600).toFixed(1)+' hrs'];
        check(label+' cards', expected.filter(v => !text.includes(v)), []);
        console.log(label, text.match(/Combined Fitness.*?total activities/)?.[0]);
    };
    async function verify(n) {
        const h = await api('analytics/history?range=ALL');
        const expected = totals(rows);
        check(n+' totals', h.totals, { activities: expected.runCount, distance: Math.round(expected.runDistanceM/1000),
            averagePace: (sum(rows.filter(r=>r.run),'seconds')/expected.runDistanceM)*1000 });
        if (!baseline || h.summary) check(n+' summary', h.summary, expected);
        for (const z of [2,5]) check(n+' Z'+z, sum(h.zoneTrend, 'Z'+z), sum(rows.filter(r => (r.i===501)===(z===5)), 'seconds') / 60);
        let mismatches = 0;
        for (const p of h.fitnessTrend) {
            const ctl = close(p.date,42), atl = close(p.date,7);
            if (Math.max(Math.abs(p.ctl-ctl),Math.abs(p.atl-atl),Math.abs(p.tsb-ctl+atl)) > 0.00501) mismatches++;
        }
        check(n+' bad daily closes', mismatches, 0);
        const old = h.fitnessTrend.find(p => p.date === '2025-12-31');
        console.log('History', n, h.totals, h.fitnessTrend.length, old?.ctl, h.fitnessTrend.at(-1)?.ctl);
        const cycling = await api('analytics/cycling?range=all');
        const rides = rows.filter(r=>!r.run);
        const sample = rides.slice(0,1000);
        const peak = rs => Math.max(...rs.map(r=>r.watts));
        if (rides.length > 1000) console.log('Power coverage', rides.length, peak(rides), cycling.summary.totalRides, cycling.summary.maxWatts);
        check(n+' cycling sample', [cycling.summary.totalRides,cycling.powerCurve.allTimePeakWatts[0],cycling.zoneDistributionSec[1]],
            [sample.length,peak(sample),sum(sample,'seconds')]);
        await page.goto('/analytics', { waitUntil:'networkidle' });
        await select('ALL');
        await cards(rows,n);
    }
    for (const n of [499,500,501,1000,5000,10000]) {
        if (n>499) await seed(n);
        await verify(n);
    }
    const allDays = (await api('analytics/history?range=ALL')).fitnessTrend;
    const week = (await api('analytics/history?range=1_WEEK')).fitnessTrend;
    console.log('Running ATL first day in ALL and 1W', allDays.at(-7).atlRunning,week[0].atlRunning);
    if (!baseline) check('Running fitness series',week,allDays.slice(-7));
    if (QA_OUT) await page.screenshot({path: QA_OUT+'/history.png'});
    if (!baseline) {
        await select('1W');
        await cards(rows.filter(r => r.t >= today-6*day),'1W');
    }
    await select('1M');
    const priorMonth = new Date(today);
    priorMonth.setUTCDate(1);
    priorMonth.setUTCMonth(priorMonth.getUTCMonth()-1);
    const limit = new Date(today);
    limit.setUTCDate(0);
    priorMonth.setUTCDate(Math.min(new Date(today).getUTCDate(), limit.getUTCDate()) + 1);
    await cards(rows.filter(r => r.t >= +priorMonth),'1M');
    await select('ALL');
    await sport('Running').click();
    await page.waitForLoadState('networkidle');
    const zones = page.getByText('Time in Zones Distribution').locator('xpath=ancestor::div[contains(@class,"glass-card")][1]');
    if (!baseline) assert((await zones.innerText()).includes('3h'));
    console.log('Running', (await zones.innerText()).slice(0,400));
    await sport('Cycling').click();
    await page.getByText('Active FTP',{exact:true}).first().waitFor();
    if (!baseline) assert((await body()).includes('latest 1,000 rides'));
    console.log('Cycling', (await body()).slice(0,900));
    const id = uid+'-501';
    await page.goto('/activity/'+id+'/analysis', {waitUntil:'networkidle'});
    assert((await body()).includes('3h 0m'));
    assert((await body()).includes('42.20 km'));
    console.log('Detail', (await body()).slice(0,700));
    await api('activities/'+id,'PATCH',{name:'History record renamed'});
    await page.reload({waitUntil:'networkidle'});
    assert((await body()).includes('History record renamed'));
    assert.equal((await db.query('SELECT name FROM "Activity" WHERE id=$1 AND "userId"=$2',[id,uid])).rows[0].name,'History record renamed');
    await api('activities','DELETE',{ids:[id]});
    assert.equal((await db.query('SELECT id FROM "Activity" WHERE id=$1',[id])).rowCount,0);
    rows.splice(500,1);
    await verify('after delete');
    await api('settings/profile','POST',{useImperial:true});
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/New_York'});
    await page.reload({waitUntil:'networkidle'});
    await select('ALL');
    await cards(rows,'New York',true);
    console.log('Differences',failures.length);
    if (!baseline) assert.equal(failures.length,0);
}

(async () => {
    const browser = await chromium.launch({executablePath:CHROMIUM_PATH});
    try { await run(browser); }
    finally { await browser.close(); await db.end(); }
})().catch(err => { console.error(err.message); process.exitCode = 1; });
