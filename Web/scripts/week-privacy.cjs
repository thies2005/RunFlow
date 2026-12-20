// Disposable loopback QA only. See docs/qa/week-2026-12-19/REPORT.md.
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { Client } = require('pg');
const { chromium } = require('playwright');

const { DATABASE_URL, NEXTAUTH_URL, QA_PASSWORD, QA_CERT_SPKI, CHROMIUM_PATH } = process.env;
const origin = new URL(NEXTAUTH_URL).origin;
const dbUrl = new URL(DATABASE_URL);
assert.equal(origin, 'https://127.0.0.1:3449');
assert.equal(dbUrl.host, '127.0.0.1:56429');
assert.equal(dbUrl.pathname, '/runflow_qa');
assert(!dbUrl.search && QA_PASSWORD && QA_CERT_SPKI);
const db = new Client({ connectionString: DATABASE_URL });
const dir = '/tmp/week';
const prior = dir + '/prior';
const baseline = process.argv.includes('--baseline');
const legacy = ['apis', 'pages', 'next-data', 'start-url'];
const appSettings = '/settings?tab=app-settings';
const failures = [];
function check(ok, label) {
    console.log(ok ? 'PASS' : 'FAIL', label);
    if (!ok) failures.push(label);
}

async function fixture() {
    const id = 'privacy-' + randomUUID();
    const email = id + '@runflow.local';
    const name = 'Private run ' + id;
    const insert = await db.query(`INSERT INTO "User" (id,email,name,"emailVerified","authMethod","passwordHash",
        "updatedAt","healthTrackingEnabled",weight,"trainingTimezone")
        SELECT $1,$2,$1,now(),"authMethod","passwordHash",now(),true,72.5,'Europe/Berlin'
        FROM "User" WHERE email='qa@runflow.local'`, [id, email]);
    assert.equal(insert.rowCount, 1);
    await db.query(`INSERT INTO "UserConsent" (id,"userId","consentType",action,"policyVersion")
        SELECT $1||kind,$1,kind,'GRANTED',version FROM (VALUES
        ('HEALTH_DATA','1.0'),('TERMS','2026-02-25'),('PRIVACY','2026-02-25'),('AGE_REQUIREMENT','1.0')) v(kind,version)`, [id]);
    await db.query(`INSERT INTO "Activity" (id,"userId",name,source,type,"startDate",distance,"movingTime","elapsedTime","updatedAt")
        VALUES ($1,$1,$2,'MANUAL','RUN',now()-interval '1 day',5300,1900,1920,now())`, [id, name]);
    await db.query(`INSERT INTO "Goal" (id,"userId",name,"raceDate","updatedAt") VALUES ($1,$1,$1,now()+interval '30 days',now())`, [id]);
    await db.query(`INSERT INTO "Workout" (id,"goalId","scheduledDate","workoutType",description,notes,"updatedAt")
        VALUES ($1,$1,now(),'EASY','Warmup','Keep it easy',now())`, [id]);
    await db.query(`INSERT INTO "DailyHealthLog" (id,"userId",date,steps,weight,"waterIntake","activeCalories","updatedAt")
        VALUES ($1,$1,current_date,1234,72.5,825,435,now())`, [id]);
    await db.query(`INSERT INTO "ApiKey" (id,"userId","keyHash","keyPrefix",name)
        VALUES ($1,$1,'invalid-fixture-hash','synthetic','Local test')`, [id]);
    return { id, name, email };
}

async function rows(user) {
    const tables = ['User','UserConsent','Activity','DailyHealthLog','Goal','Workout','ApiKey'];
    const result = await db.query('SELECT ' + tables.map(t =>
        `(SELECT count(*)::int FROM "${t}" WHERE "${t === 'User' ? 'id' : t === 'Workout' ? 'goalId' : 'userId'}"=$1) AS "${t}"`).join(','), [user.id]);
    return result.rows[0];
}

// Keep the NextAuth origin unchanged. Only Chromium in this process uses this TLS proxy.
let installingPrior = true;
let failWithdrawal = false;
let interruptWithdrawal = false;
let dropped = false;
const cert = fs.readFileSync(dir + '/cert');
const proxy = https.createServer({ cert, key: fs.readFileSync(dir + '/key') }, (req, res) => {
    const url = new URL(req.url, origin);
    if (url.origin !== origin || req.headers.host !== new URL(origin).host) return res.writeHead(403).end();
    const file = path.resolve(prior, '.' + decodeURIComponent(url.pathname));
    if (installingPrior && file.startsWith(prior + '/') && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        const mime = { '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.woff2':'font/woff2' };
        res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        // Baseline rehearsal uses identical bundles. Force the browser's byte comparison to detect a change.
        if (baseline && url.pathname === '/sw.js') res.write('// baseline rehearsal\n');
        return fs.createReadStream(file).pipe(res);
    }
    if (failWithdrawal && req.method === 'POST' && url.pathname === '/api/user/consent') {
        return res.writeHead(503).end();
    }
    const upstream = https.request(origin + req.url, {
        method: req.method, headers: req.headers, ca: cert,
    }, response => {
        if (interruptWithdrawal && req.method === 'POST' && url.pathname === '/api/user/consent' && response.statusCode === 200) {
            interruptWithdrawal = false;
            dropped = true;
            response.resume();
            res.destroy();
            return;
        }
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
    });
    upstream.on('error', error => { console.error(error.code); res.writeHead(502).end(); });
    req.pipe(upstream);
});

const button = (p, name) => p.getByRole('button', { name, exact: true });
const activity = (p, u) => p.getByText(u.name, { exact: true }).filter({ visible:true }).first();

async function login(page, user) {
    await page.goto('/login');
    if (await page.evaluate(() => !localStorage.getItem('cookie_consent_acknowledged'))) await button(page, 'Got it').click();
    await button(page, 'Email').click();
    await page.locator('#login-email').fill(user.email);
    await page.locator('#login-password').fill(QA_PASSWORD);
    await page.locator('form button[type=submit]').click();
    await page.waitForURL(origin + '/');
    await page.waitForLoadState('networkidle');
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/auth/session')).json()).user?.id), user.id);
}

async function upgrade(tabs) {
    for (const tab of tabs) {
        await tab.waitForFunction(() => !!navigator.serviceWorker.controller, null, {timeout: 60000});
        await tab.evaluate(() => {
            window.previous = navigator.serviceWorker.controller;
            navigator.serviceWorker.addEventListener('controllerchange', () => { window.changed = true; });
        });
    }
    await tabs[0].evaluate(async names => {
        for (const name of names) await (await caches.open(name)).put('/private-test', new Response('synthetic legacy response'));
    }, legacy);
    installingPrior = false;
    await tabs[0].evaluate(async () => (await navigator.serviceWorker.ready).update().then(() => true));
    for (const tab of tabs) {
        await tab.waitForFunction(() => window.changed && navigator.serviceWorker.controller !== window.previous &&
            navigator.serviceWorker.controller.state === 'activated', null, {timeout: 60000});
    }
    const retained = (await tabs[0].evaluate(() => caches.keys())).filter(k => legacy.includes(k));
    check(!retained.length, 'both controllers replaced and legacy buckets removed ' + JSON.stringify(retained));
}

async function persistence(page, user, label) {
    const audit = await page.evaluate(async user => {
        const storage = [localStorage,sessionStorage].flatMap(store => Object.keys(store).map(k => [k,store[k]]));
        const hits = storage.filter(pair => JSON.stringify(pair).includes(user.id));
        const dbs = (await indexedDB.databases()).map(d => d.name);
        const paths = [];
        for (const key of await caches.keys()) {
            for (const req of await (await caches.open(key)).keys()) {
                const url = new URL(req.url);
                if (url.pathname === '/_next/image' && url.searchParams.get('url')?.startsWith('/icons/')) continue;
                if (url.href.includes(user.id) || !/^\/(?:_next\/static\/|icons\/|offline\.html|reset-sw\.html|.*\.js$)/.test(url.pathname))
                    paths.push(url.pathname === '/_next/image' ? url.searchParams.get('url')?.split('?')[0] : url.pathname.replaceAll(user.id,'<id>'));
            }
        }
        return { dbs, paths, hits:hits.map(([k]) => k.replaceAll(user.id,'<id>')),
            content: JSON.stringify(storage).includes(user.name) || JSON.stringify(storage).includes(user.email),
            visible: document.body.innerText.includes(user.id), history: JSON.stringify(history.state).includes(user.id) };
    }, user);
    console.log(label, audit);
    check(!audit.paths.length && !audit.content && !audit.visible && !audit.history, label + ' private content absent');
    check(!audit.hits.length, label + ' previous account identifiers absent');
}

async function download(page, user, peer) {
    await page.goto(appSettings);
    const started = page.waitForEvent('download');
    await page.getByText('Export Data', {exact:true}).click();
    const file = await started;
    const raw = fs.readFileSync(await file.path(), 'utf8');
    await file.delete();
    const {manifest, ...data} = JSON.parse(raw);
    assert.equal(data.id, user.id);
    assert(!raw.includes(peer.id) && !raw.includes('invalid-fixture-hash') && !/"(passwordHash|keyHash|token|accessToken)"/i.test(raw));
    assert.equal(data.activities[0].name, user.name);
    assert.equal(data.goals[0].workouts[0].description, 'Warmup');
    assert.equal(data.dailyHealthLogs[0].steps, 1234);
    console.log('manifest counts', manifest.recordCounts);
    check(manifest.recordCounts.apiKeyMetadata === 1 && data.apiKey?.[0]?.name === 'Local test', 'allowlisted API key metadata');
    check(data.dailyHealthLogs[0].waterIntake === 825 && data.dailyHealthLogs[0].activeCalories === 435, 'daily log hydration and calories');
    check(data.trainingTimezone === 'Europe/Berlin' && data.goals[0].workouts[0].notes === 'Keep it easy', 'training timezone and athlete workout notes');
    assert.equal(manifest.schemaVersion, 2);
    const sections = { profile:{}, workouts:data.goals.flatMap(g => g.workouts), supplementLogs:[], chatMessages:[], savedMealItems:[] };
    for (const [k,v] of Object.entries(data)) {
        const section = ({apiKey:'apiKeyMetadata',dailyReadinessRecords:'readinessRecords'})[k] || k;
        if (Array.isArray(v) || ['uiPreferences','readinessBaselines','reminderSettings','nutritionTarget','aiSettings'].includes(k))
            sections[section] = v;
        else sections.profile[k] = v;
    }
    const canonical = value => Array.isArray(value) ? value.map(canonical) :
        value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k,canonical(value[k])])) : value;
    assert.equal(manifest.checksumSha256, createHash('sha256').update(JSON.stringify(canonical(sections))).digest('hex'));
    assert.deepEqual(manifest.includedSections, Object.keys(sections).sort());
    assert.deepEqual(manifest.recordCounts, Object.fromEntries(Object.entries(sections).map(([k,v]) => [k,Array.isArray(v) ? v.length : Number(v != null)])));
}

async function run(browser, first, second) {
    const context = await browser.newContext({ baseURL:origin, timezoneId:'UTC' });
    context.setDefaultTimeout(15000);
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    const tab = await context.newPage();
    await login(page, first);
    await db.query(`INSERT INTO "UserAiSettings" (id,"userId","aiEnabled","adminAllowed") VALUES ($1,$1,true,true)`,[first.id]);
    await db.query(`INSERT INTO "ChatSession" (id,"userId",title,"updatedAt") VALUES ($1,$1,'Private coach thread',now())`,[first.id]);
    await db.query(`INSERT INTO "ChatMessage" (id,"sessionId","userId",role,content)
        VALUES ($1,$1,$1,'assistant','Private coach answer')`,[first.id]);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {timeout:60000});
    await tab.goto('/activities');
    await activity(tab,first).waitFor();
    await button(tab, 'Add manual activity entry').click();
    const title = tab.getByLabel('Title *');
    await title.fill('Unsaved private draft');
    await upgrade([page,tab]);
    await context.setOffline(true);
    assert.equal(await page.evaluate(async () => (await fetch('/api/user/consent')).status),503);
    await page.goto('/calendar');
    await page.getByRole('heading', { name:'You are offline' }).waitFor();
    assert(!(await page.locator('body').innerText()).includes(first.id));
    await context.setOffline(false);
    await page.waitForFunction(async () => (await fetch('/api/user/consent')).ok, null, {polling:500});
    await page.getByText('Try again').click();
    await page.getByText('Status & Rebalance', {exact:true}).filter({visible:true}).first().waitFor();
    assert.equal(await title.inputValue(), 'Unsaved private draft');
    console.log('PASS offline recovery with unsaved peer draft');
    await page.goto('/activities');
    await activity(page,first).waitFor();
    const coach = await context.newPage();
    await coach.goto('/chat?sessionId=' + first.id);
    await coach.getByText('Private coach answer',{exact:true}).first().waitFor();
    await button(page,'Open profile settings').click();
    await button(page,'Log Out').click();
    await page.waitForFunction(() => location.pathname === '/login',null,{timeout:4000}).catch(async () => { assert.equal((await (await context.request.get('/api/auth/session',{ignoreHTTPSErrors:true})).json())?.user?.id ?? null,null); await page.goto('/login'); });
    await tab.waitForLoadState('networkidle');
    await login(page, second);
    await persistence(tab,first,'peer after switch');
    await coach.waitForLoadState('networkidle');
    check(!/Private coach (answer|thread)/.test(await coach.locator('body').innerText()), 'previous chat and title absent after switch');
    await coach.close();
    await page.goto('/activities');
    await activity(page,second).waitFor();
    await page.goBack({waitUntil:'networkidle'});
    await persistence(page,first,'Back after switch');
    await page.goForward({waitUntil:'networkidle'});
    await activity(page,second).waitFor();
    await download(page,second,first);
    await tab.goto('/activities');
    await activity(tab,second).waitFor();
    await page.getByText('Privacy & Consent',{exact:true}).first().click();
    await button(page,'Withdraw Health Data Consent').click();
    if (!baseline) {
        console.log('Checking failed withdrawal with an unsaved entry');
        await button(tab, 'Add manual activity entry').click();
        await title.fill('Retain draft on failed withdrawal');
        console.log('Draft open');
        failWithdrawal = true;
        await button(page, 'Confirm').click();
        await page.getByText(/Unable to confirm/).waitFor();
        assert.equal((await rows(second)).UserConsent, 4);
        assert.equal(await title.inputValue(), 'Retain draft on failed withdrawal');
        await tab.keyboard.press('Escape');
        failWithdrawal = false;
    }
    console.log('Checking interrupted successful withdrawal');
    interruptWithdrawal = true;
    await button(page,'Confirm').click();
    await page.getByText(baseline ? /Failed to withdraw|Consent withdrawn|Unable to confirm/ : /Consent withdrawn/).waitFor();
    assert(dropped);
    console.log('withdraw response lost', (await page.getByText(/Failed to withdraw|Consent withdrawn|Unable to confirm/).innerText()).slice(0,120));
    const after = await rows(second);
    check(after.UserConsent===5,'one withdrawal'); assert.deepEqual(after, {User:1,UserConsent:after.UserConsent,Activity:0,DailyHealthLog:0,Goal:1,Workout:1,ApiKey:1});
    await page.reload({waitUntil:'networkidle'});
    await page.getByText('Privacy & Consent',{exact:true}).first().click();
    await page.getByText('Not granted',{exact:true}).waitFor();
    check(!await activity(tab,second).isVisible(), 'withdrawn activity absent from peer');
    await tab.reload({waitUntil:'networkidle'});
    check(await tab.getByRole('dialog',{name:/Legal Update/}).isVisible(), 'peer rechecks consent after reload');
    await button(page,'Back to settings').click();
    await button(page,'Delete Account').click();
    const deleted = page.waitForResponse(r => r.url().endsWith('/api/user/delete'));
    await button(page,'Confirm').click();
    assert.equal((await deleted).status(),200);
    await page.waitForURL(url => url.pathname === '/login' || url.pathname === '/').catch(async () => {
        assert.equal((await (await context.request.get('/api/auth/session',{ignoreHTTPSErrors:true})).json())?.user?.id ?? null,null);
        // The standalone server can redirect to localhost, blocked by the
        // loopback allowlist. Wait for the failed navigation to settle first.
        await page.waitForLoadState('load').catch(()=>{});
        await page.waitForTimeout(500);
        await page.goto('/login');
    });
    await page.waitForLoadState('networkidle');
    assert(Object.values(await rows(second)).every(n => n === 0));
    assert.deepEqual(await rows(first), {User:1,UserConsent:4,Activity:1,DailyHealthLog:1,Goal:1,Workout:1,ApiKey:1});
    await persistence(page,second,'after deletion');
    await persistence(tab,second,'peer after deletion');
    assert.equal(await page.evaluate(async () => (await fetch('/api/user/export')).status),401);
    if (failures.length) throw Error(failures.join(', '));
}

(async () => {
    await db.connect();
    const isolation = await db.query("SELECT current_database() db,inet_server_addr()::text host,inet_server_port() port,current_setting('data_directory') dir");
    assert.deepEqual(isolation.rows[0], {db:'runflow_qa',host:'127.0.0.1/32',port:56429,dir:'/tmp/week-pg'});
    await db.query('BEGIN');
    const first = await fixture(), second = await fixture();
    await db.query('COMMIT');
    await new Promise(resolve => proxy.listen(0,'127.0.0.1',resolve));
    const browser = await chromium.launch({ executablePath:CHROMIUM_PATH, args:[
        '--ignore-certificate-errors-spki-list=' + QA_CERT_SPKI,
        '--host-resolver-rules=MAP 127.0.0.1:3449 127.0.0.1:' + proxy.address().port + ', MAP * ~NOTFOUND',
    ]});
    try { await run(browser,first,second); }
    finally { await browser.close(); }
})().catch(error => { console.error(error.message.split('Call log:')[0],error.stack.split('\n').filter(l=>l.includes('week-privacy.cjs')).slice(-3)); process.exitCode = 1; })
    .finally(async () => { proxy.close(); await db.end(); });
