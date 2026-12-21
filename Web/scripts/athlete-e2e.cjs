// Run against a disposable, seeded local server only. See docs/qa/athlete-2026-12-18.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');
const { Client } = require('pg');

const { DATABASE_URL, QA_PASSWORD, CHROMIUM_PATH, QA_OUT, QA_CERT_SPKI } = process.env;
const origin = new URL(process.env.NEXTAUTH_URL).origin;
const dbUrl = new URL(DATABASE_URL);
for (const url of [new URL(origin), dbUrl]) {
    assert(['localhost', '127.0.0.1'].includes(url.hostname), 'Local QA only');
}
assert.equal(dbUrl.pathname, '/runflow_qa');
assert(QA_PASSWORD && QA_OUT, 'Set QA_PASSWORD and a directory outside the repository in QA_OUT');
const db = new Client({ connectionString: DATABASE_URL });

async function run(browser) {
    await db.connect();
    if (['--proposal', '--profile', '--controls'].some(flag => process.argv.includes(flag))) {
        const { rows: [server] } = await db.query(`SELECT current_database() db, inet_server_addr()::text host,
            inet_server_port() port, current_setting('data_directory') dir`);
        assert.deepEqual(server, {db:'runflow_qa',host:'127.0.0.1/32',port:Number(dbUrl.port),dir:process.env.QA_PGDATA});
    }
    await fs.mkdir(QA_OUT, { recursive: true });
    const { rows: [user] } = await db.query(
        `SELECT u.id, (SELECT id FROM "Goal" WHERE "userId"=u.id LIMIT 1) goal,
         (SELECT id FROM "Activity" WHERE "userId"=u.id ORDER BY "startDate" DESC LIMIT 1) activity
         FROM "User" u WHERE email='qa@runflow.local'`);
    assert(user?.goal && user.activity, 'Run seed-design-qa first');
    // Keep distinct synthetic browser workloads in separate loopback rate-limit buckets.
    const scenarioIndex = ['--proposal','--controls','--axe','--profile','--journey'].findIndex(flag => process.argv.includes(flag));
    const context = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: origin, timezoneId: 'UTC', serviceWorkers: 'block',
        extraHTTPHeaders: { 'X-Forwarded-For': '127.0.0.' + (40 + scenarioIndex) } });
    await context.route('**/*', route =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const button = name => page.getByRole('button', { name, exact: true });
    const grants = async () => (await db.query(
        'SELECT count(*) FROM "UserConsent" WHERE "userId"=$1', [user.id])).rows[0].count;
    const before = await grants();
    await page.goto('/login');
    await button('Got it').click();
    // Simulate an interrupted OAuth flow left behind by a previous version.
    await page.evaluate(() => localStorage.setItem('pendingConsent', JSON.stringify({
        types: ['TERMS', 'PRIVACY', 'HEALTH_DATA', 'AGE_REQUIREMENT'], action: 'GRANTED'
    })));
    await button('Email').click();
    await page.locator('#login-email').fill('qa@runflow.local');
    await page.locator('#login-password').fill(QA_PASSWORD);
    const checked = page.waitForResponse(r => r.url().endsWith('/api/user/consent/check'));
    await page.locator('form button[type=submit]').click();
    const status = await (await checked).json();
    await page.waitForURL(origin + '/');
    await page.waitForLoadState('networkidle');
    assert.equal(await grants(), before, 'Login must never replay another athlete’s consent');
    if (status.needsReconsent) {
        const dialog = page.getByRole('dialog', { name: /Legal Update/ });
        await dialog.waitFor();
        assert(await dialog.evaluate(el => el.contains(document.activeElement)));
        await page.setViewportSize({ width: 683, height: 384 });
        for (const box of await dialog.getByRole('checkbox').all()) {
            await box.focus();
            await page.keyboard.press('Space');
        }
        await button('Accept & Continue').click();
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(Number(await grants()), Number(before) + 4);
    }
    const scenario = ['proposal', 'profile', 'controls'].find(key => process.argv.includes('--' + key));
    if (scenario) {
        assert.equal(new URL(origin).protocol, 'https:');
        return require('./week-' + scenario + '.cjs')({ browser, context, page, db, user, origin, out: QA_OUT });
    }
    if (process.argv.includes('--axe')) {
        await page.setViewportSize({ width: 683, height: 384 });
        await page.evaluate(() => localStorage.removeItem('cookie_consent_acknowledged'));
        await page.reload();
        const notice = button('Got it').locator('../../..');
        await button('Got it').waitFor();
        const nav = page.locator('[data-mobile-nav]');
        await nav.waitFor();
        const bannerBox = await notice.boundingBox();
        assert(bannerBox.y + bannerBox.height <= (await nav.boundingBox()).y, 'Cookie notice covers navigation');
        await page.screenshot({path: QA_OUT + '/reflow.png'});
        await button('Got it').click();
        await page.setViewportSize({ width: 768, height: 1024 });
        await page.goto('/plan-advanced/' + user.goal, { waitUntil: 'networkidle' });
        await page.getByText(/^Current plan week /).first().waitFor();
        await page.screenshot({path: QA_OUT + '/timeline.png'});
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript({path: require.resolve('axe-core/axe.min.js')});
        let failures = 0;
        for (const path of ['/activities','/settings','/health','/chat','/analytics','/calendar','/','/plan-generator','/onboarding']) {
            await page.goto(path, { waitUntil: 'networkidle' });
            for (const theme of ['light', 'dark']) {
                await page.evaluate(value => {
                    localStorage.setItem('theme', value);
                    window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: value }));
                }, theme);
                await page.waitForFunction(value => document.documentElement.classList.contains(value), theme);
                // Let inherited and child color transitions finish before sampling contrast.
                await page.evaluate(async () => {
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    await Promise.allSettled(document.getAnimations()
                        .filter(animation => animation instanceof CSSTransition)
                        .map(animation => animation.finished));
                });
                await page.waitForTimeout(500);
                const violations = await page.evaluate(async () => {
                    const result = await window.axe.run(document, { runOnly: { type: 'tag',
                        values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] } });
                    return result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }));
                });
                console.log(JSON.stringify({path, theme, violations}));
                failures += violations.length;
            }
        }
        assert.equal(failures, 0, 'Review accessibility violations');
        return;
    }
    await page.evaluate(() => sessionStorage.clear());
    await page.route('**/api/user/consent/check', r => r.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.reload();
    const retry = page.getByRole('dialog').getByRole('button', { name: 'Retry' });
    await retry.click();
    await page.getByRole('dialog').waitFor({state: 'hidden'});
    await page.waitForLoadState('networkidle');
    let settingsLoads = 0;
    page.on('request', req => {
        if (new URL(req.url()).pathname === '/api/settings/update-vdot') settingsLoads++;
    });
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('/analytics', {waitUntil:'networkidle'});
    assert.equal(settingsLoads, 1, 'Analytics and unit display should share one settings request');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/chat');
    await button('Prompts').waitFor();
    const hydrationErrors = [];
    page.on('pageerror', error => {
        if (/hydration|React error #418/i.test(error.message)) hydrationErrors.push(error.message);
    });
    await page.goto('/settings?tab=connections', {waitUntil:'networkidle'});
    await page.getByText(origin + '/mcp', {exact:true}).first().waitFor();
    assert.deepEqual(hydrationErrors, []);
    await page.goto('/settings?tab=app-settings');
    await page.getByText('Privacy & Consent', { exact: true }).first().click();
    await button('Withdraw Health Data Consent').click();
    await button('Cancel').click();
    await button('Withdraw Health Data Consent').waitFor();
    const blocked = route => route.fulfill({ status: 503, json: { error: 'Offline' } });
    await page.route('**/api/activities?*', blocked);
    await page.goto('/activities');
    await button('Retry').waitFor({ timeout: 20000 });
    assert.equal(await page.getByText('No activities yet').count(), 0);
    await page.unroute('**/api/activities?*', blocked);
    await button('Retry').click();
    await button('Go back').waitFor();
    await button('Add manual activity entry').click();
    const modal = page.getByRole('dialog', { name: 'Manual Entry' });
    const name = 'Local QA trail ' + Date.now();
    const time = new Date();
    const previous = await db.query('SELECT count(*) FROM "Activity" WHERE "userId"=$1 AND name LIKE $2', [user.id, 'Local QA trail %']);
    time.setUTCDate(time.getUTCDate() - 3 - Number(previous.rows[0].count));
    time.setUTCSeconds(0, 0);
    await modal.getByLabel('Title *').fill(name);
    await modal.getByLabel('Date & Time *').fill(time.toISOString().slice(0, 16));
    await modal.getByLabel('Type').selectOption('TRAIL_RUN');
    await modal.getByLabel('Dist (km) *').fill('5.25');
    await modal.getByLabel('Dur (min) *').fill('31');
    await modal.getByLabel('HR (avg)').fill('145');
    const saved = page.waitForResponse(r => r.url().endsWith('/api/activities') && r.request().method() === 'POST');
    await button('Save Activity').dblclick();
    assert.equal((await saved).status(), 200);
    await page.getByText(name, { exact: true }).filter({ visible: true }).first().waitFor();
    const { rows } = await db.query(
        `SELECT type, "sportType", distance, "startDate", "movingTime", "averageHr" FROM "Activity"
         WHERE "userId"=$1 AND name=$2`, [user.id, name]);
    assert.deepEqual(rows, [{ type: 'RUN', sportType: 'TRAIL_RUN', distance: 5250,
        startDate: time, movingTime: 1860, averageHr: 145 }]);
    await page.reload();
    await page.getByText(name, { exact: true }).filter({ visible: true }).first().waitFor();
    await page.screenshot({path: QA_OUT + '/manual-saved.png'});
    console.log('Consent, retries and manual entry passed');

    // Test the production worker in a fresh context. Trust only the local test certificate.
    if (QA_CERT_SPKI) {
        const pwa = await browser.newContext({ baseURL: origin, storageState: await context.storageState() });
        await pwa.route('**/*', route =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const tab = await pwa.newPage();
        await tab.goto('/settings');
        await tab.waitForFunction(() => !!navigator.serviceWorker.controller, null, {timeout: 60000});
        await tab.goto('/');
        await tab.waitForLoadState('networkidle');
        for (const path of ['/', '/~offline']) {
            assert.equal(await tab.evaluate(async url => !!await caches.match(url, { ignoreSearch: true }), path), false);
        }
        await pwa.setOffline(true);
        assert.equal(await tab.evaluate(async () => (await fetch('/api/user/consent')).status), 503);
        await tab.goto('/calendar');
        await tab.getByRole('heading', { name: 'You are offline' }).waitFor();
        await tab.screenshot({path: QA_OUT + '/offline.png'});
        await pwa.setOffline(false);
        await tab.waitForFunction(() => navigator.onLine);
        // Chromium can signal online before the worker's network stack reconnects.
        await tab.waitForFunction(async () => {
            try { return (await fetch('/api/user/consent', {cache: 'no-store'})).ok; }
            catch { return false; }
        }, null, { polling: 500 });
        await tab.getByText('Try again').click();
        await tab.getByText('Status & Rebalance', {exact: true}).filter({visible:true}).first().waitFor();
        assert.equal(new URL(tab.url()).pathname, '/calendar');
        console.log('Private cache exclusion, offline fallback and recovery passed');
        await pwa.close();
    }
    if (process.argv.includes('--journey')) {
        // Only the entry this run created can be deleted. Cancel and check it first.
        await page.evaluate(() => {
            window.interactions = {};
            new PerformanceObserver(list => {
                for (const entry of list.getEntries()) {
                    if (entry.interactionId) window.interactions[entry.interactionId] =
                        Math.max(window.interactions[entry.interactionId] || 0, entry.duration);
                }
            }).observe({type:'event', durationThreshold:16});
        });
        const filter = async (label, query) => {
            const response = page.waitForResponse(r => r.url().includes('/api/activities?') && r.url().includes(query));
            await button(label).click();
            assert.equal((await response).status(), 200);
            await button('Go back').waitFor();
        };
        await filter('Rides', 'type=RIDE');
        assert.equal(await page.getByText(name, {exact:true}).count(), 0);
        await filter('All', 'source=all');
        await page.locator('select').filter({ has: page.locator('option[value=manual]') }).selectOption('manual');
        const selected = page.getByRole('checkbox', {name:'Select ' + name, exact:true});
        await selected.waitFor();
        await selected.check();
        await button('Delete selected (1)').click();
        await button('Cancel').click();
        const savedIds = async () => (await db.query('SELECT id FROM "Activity" WHERE "userId"=$1 AND name=$2',
            [user.id, name])).rows.map(row => row.id);
        const ids = await savedIds();
        assert.equal(ids.length, 1);
        await page.getByRole('button').filter({hasText:name}).first().click();
        const analyse = page.getByRole('link',{name:'Analyse',exact:true});
        await analyse.waitFor();
        console.log('Event Timing durations by interaction (ms)', await page.evaluate(() => Object.values(window.interactions)));
        await analyse.click();
        await page.waitForURL(origin + '/activity/' + ids[0] + '/analysis');
        await page.getByRole('heading', { name, exact: true }).waitFor();
        await page.screenshot({path: QA_OUT + '/analysis.png'});
        await page.goBack();
        await selected.check();
        await button('Delete selected (1)').click();
        await page.route('**/api/activities', route => {
            const request = route.request();
            if (request.method() === 'DELETE' && JSON.stringify(request.postDataJSON().ids) !== JSON.stringify(ids)) {
                return route.abort();
            }
            return route.continue();
        });
        const deleted = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().endsWith('/api/activities'));
        await button('Delete').click();
        assert((await deleted).ok());
        assert.deepEqual(await savedIds(), []);
        await selected.waitFor({state:'hidden'});
        await button('Add manual activity entry').click();
        await modal.getByLabel('Title *').fill('Unsaved draft');
        const warning = page.waitForEvent('dialog');
        await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
        const prompt = await warning;
        assert.equal(prompt.type(), 'beforeunload');
        await prompt.dismiss();
        assert.equal(await modal.getByLabel('Title *').inputValue(), 'Unsaved draft');
        await button('Discard draft').click();
        await modal.waitFor({ state: 'hidden' });
        await context.clearCookies();
        await page.reload();
        await page.waitForURL(url => url.pathname === '/login');
        console.log('Activity filters, detail, analysis, cancel, delete and session loss passed');
        return;
    }
    if (!process.argv.includes('--matrix')) return;
    const routes = ['/', '/activities', '/activity/' + user.activity + '/analysis', '/analytics',
        '/calendar', '/calendar-preview', '/plan', '/plan-advanced', '/plan-advanced/' + user.goal,
        '/plan-generator', '/onboarding', '/chat', '/health', '/settings',
        ...['hr-zones','gear','connections','app-settings'].map(t => '/settings?tab=' + t),
        '/support','/api-docs','/terms','/privacy','/impressum','/mcp/authorize','/~offline'];
    const errors = [];
    let requests = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
        if (r.url().includes('/api/')) requests.push([new URL(r.url()).pathname, r.status()]);
    });
    const sizes = [[1366,768],[390,844],[768,1024],[360,800],[1920,1080],[683,384]];
    console.log(browser.version());
    for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        for (const [i, path] of routes.entries()) {
            for (const theme of ['light', 'dark']) {
                // Capture both themes in the same loaded document.
                if (theme === 'light') {
                    requests = [];
                    await page.evaluate(() => localStorage.setItem('theme', 'light'));
                    await page.goto(path, { waitUntil: 'domcontentloaded' });
                    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
                } else {
                    await page.evaluate(() => {
                        localStorage.setItem('theme', 'dark');
                        window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: 'dark' }));
                    });
                }
                await page.waitForFunction(t => document.documentElement.classList.contains(t), theme);
                await page.waitForTimeout(250);
                const id = [width, i, theme].join('-');
                await page.screenshot({path: QA_OUT + '/' + id + '.png', animations: 'disabled'});
                const result = await page.evaluate(() => ({
                    overflow: document.documentElement.scrollWidth - innerWidth,
                    heading: document.querySelector('h1,h2')?.textContent?.slice(0,80),
                    buttons: document.querySelectorAll('button').length,
                    unnamed: [...document.querySelectorAll('button')].filter(el =>
                        el.offsetWidth && !el.innerText.trim() && !el.ariaLabel && !el.title &&
                        !el.querySelector('img[alt],[aria-label]') && !el.hasAttribute('aria-labelledby')).length
                }));
                console.log(JSON.stringify({id, path, final: new URL(page.url()).pathname, ...result,
                    requests, errors: errors.splice(0)}));
            }
        }
    }
}

(async () => {
    const browser = await chromium.launch({
        executablePath: CHROMIUM_PATH,
        args: QA_CERT_SPKI ? ['--ignore-certificate-errors-spki-list=' + QA_CERT_SPKI] : [],
    });
    try { await run(browser); }
    finally { await browser.close(); await db.end(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
