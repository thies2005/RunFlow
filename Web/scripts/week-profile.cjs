// Run via athlete-e2e.cjs --profile. Requires pg_stat_statements in a private cluster.
const assert = require('node:assert/strict');

function observe() {
    const metrics = window.lab = { cls: 0, raw: 0, long: 0, commits: 0, shifts: [], lcp: 0 };
    // Count root commits on this production React build without instrumenting application code.
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true, inject: () => 1,
        onCommitFiberRoot: () => metrics.commits++, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    };
    let start = 0, last = 0, score = 0;
    window.resetMetrics = () => {
        start = last = score = metrics.cls = metrics.raw = metrics.long = metrics.commits = 0;
        metrics.shifts = [];
    };
    for (const type of ['layout-shift', 'longtask', 'largest-contentful-paint']) {
        new PerformanceObserver(list => {
            for (const e of list.getEntries()) {
                if (e.entryType === 'longtask') metrics.long += e.duration;
                if (e.entryType === 'largest-contentful-paint') metrics.lcp = Math.round(e.startTime);
                if (e.entryType !== 'layout-shift' || e.hadRecentInput) continue;
                if (!score || e.startTime - last >= 1000 || e.startTime - start >= 5000) {
                    score = 0;
                    start = e.startTime;
                }
                last = e.startTime;
                score += e.value;
                metrics.cls = Math.max(metrics.cls, score);
                metrics.raw += e.value;
                metrics.shifts.push([e.value, ...e.sources.map(s => [
                    s.node?.nodeName, String(s.node?.className).slice(0, 60),
                    s.previousRect.y, s.currentRect.y,
                ])]);
            }
        }).observe({ type, buffered: true });
    }
}
module.exports = async function profile({ context, db, user, origin, out }) {
    const { chromium } = require('playwright');
    const storageState = await context.storageState();
    // Playwright routing disables the browser HTTP cache. Block external DNS instead.
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server'] });
    const sql = async () => Number((await db.query(`SELECT sum(calls) n FROM pg_stat_statements
        WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND query LIKE '%"public"%'`)).rows[0].n);
    const total = Number((await db.query('SELECT count(*) FROM "Activity" WHERE "userId"=$1', [user.id])).rows[0].count);
    assert(total > 0 && total < 500);
    const prefix = 'week-profile-' + crypto.randomUUID() + '-';
    try {
        await db.query(`INSERT INTO "Activity" (id,"userId",name,source,"startDate",type,distance,"movingTime",
            "elapsedTime","averageHr","hasHeartrate",trimp,"runningTss","updatedAt")
            SELECT $1||i,$2,'Endurance '||i,'MANUAL',current_date-interval '30 days'- i*interval '12 hours',
                (array['RUN','RIDE','SWIM','WORKOUT','RUN'])[1+i%5]::"ActivityType",
                (array[6000,22000,1300,0,8000])[1+i%5],2400,2450,135,true,40,
                CASE WHEN i%5 IN (0,4) THEN 45 END,now() FROM generate_series(1,$3::int) i`, [prefix,user.id,10000-total]);
        for (const path of ['/', '/analytics']) {
            for (let run = 1; run <= 5; run++) {
                const c = await browser.newContext({ baseURL: origin, storageState, ignoreHTTPSErrors: true,
                    viewport: { width: 1366, height: 768 }, timezoneId: 'UTC', serviceWorkers: 'block',
                    extraHTTPHeaders: { 'X-Forwarded-For': '127.0.0.' + (100 + run) } });
                const p = await c.newPage();
                await p.addInitScript(observe);
                const requests = [], failed = [];
                p.on('response', r => {
                    if (r.url().includes('/api/')) requests.push(new URL(r.url()).pathname);
                    if (r.status() >= 400) failed.push([new URL(r.url()).pathname, r.status()]);
                });
                for (const phase of ['cold','warm', 'interaction']) {
                    requests.length = failed.length = 0;
                    const count = await sql();
                    const start = Date.now();
                    if (phase === 'interaction') {
                        await p.evaluate(() => window.resetMetrics());
                        if (path === '/analytics') {
                            const group = p.getByRole('group', { name: 'Analytics history range' });
                            for (const name of ['1M','3M','6M']) await group.getByRole('button', { name, exact: true }).click();
                            await p.waitForTimeout(1000);
                            assert.equal(await group.getByRole('button', { name: '6M' }).getAttribute('aria-pressed'), 'true');
                        } else {
                            await p.getByRole('button', { name: 'Customize', exact: true }).focus();
                            await p.evaluate(() => {
                                const now = Date.now;
                                Date.now = () => now() + 120000;
                                window.dispatchEvent(new Event('visibilitychange'));
                            });
                            await p.waitForTimeout(1000);
                        }
                        await p.waitForLoadState('networkidle');
                    } else {
                        await Promise.all([
                            p.waitForResponse(r => new URL(r.url()).pathname === (path === '/' ? '/api/dashboard' : '/api/analytics/history')),
                            p.goto(path, { waitUntil: 'networkidle' }),
                        ]);
                        await p.waitForFunction(() => window.lab.commits > 0);
                        await p.waitForTimeout(300);
                    }
                    const lab = await p.evaluate(() => ({ ...window.lab,
                        focus: document.activeElement?.textContent?.trim().slice(0, 12),
                        js: performance.getEntriesByType('resource').filter(r => r.initiatorType === 'script')
                            .reduce((n,r) => n + r.transferSize, 0) }));
                    console.log(JSON.stringify({ path, run, phase, ...lab, elapsed: Date.now()-start, queries: await sql()-count, requests, failed }));
                    assert.deepEqual(failed, []);
                    if (run === 1 && phase === 'cold') {
                        await p.screenshot({path: out + (path === '/' ? '/home.png' : '/analytics.png')});
                        console.log('Geometry', await p.locator('main > *, .dashboard-widget, main > div > *').evaluateAll(nodes =>
                            nodes.map(n => [n.className.slice(0,36), n.getBoundingClientRect().y, n.offsetHeight])));
                    }
                }
                await c.close();
            }
        }
    } finally {
        await browser.close();
        await db.query('DELETE FROM "Activity" WHERE "userId"=$1 AND id LIKE $2', [user.id, prefix + '%']);
    }
};
