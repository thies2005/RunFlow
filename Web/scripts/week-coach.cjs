// Run with Node 24 after a production build. See docs/qa/week-2026-12-19/REPORT.md.
// This file also runs as a preload in the isolated Next server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const host = '127.0.0.1';
const origin = 'https://127.0.0.1:3478';
const baseline = process.argv.includes('--baseline');

function mockProvider() {
    // No provider DNS or sockets. Only the local Next server gets these mocks.
    const connect = require('node:net').Socket.prototype.connect;
    require('node:net').Socket.prototype.connect = function (...args) {
        const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
        assert([host, 'localhost', '::1'].includes(opts.host ?? args[1]), 'Blocked nonlocal socket');
        return connect.apply(this, args);
    };
    require('node:dns/promises').lookup = async name => {
        assert.equal(name, 'api.openai.com');
        return [{ address: '1.1.1.1', family: 4 }];
    };
    const localFetch = global.fetch;
    global.fetch = async (input, init) => {
        const url = new URL(input.url ?? input);
        if (url.hostname === host) return localFetch(input, init);
        assert.equal(url.href, 'https://api.openai.com/v1/chat/completions');
        const body = await new Request(input, init).json();
        if (body.stream) fs.appendFileSync('provider-count', '1');
        const prompt = body.messages.findLast(m => m.role === 'user').content;
        if (body.stream) {
            const data = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'QA reply' } }] }) + '\n\n';
            return new Response(new ReadableStream({
                async start(controller) {
                    controller.enqueue(Buffer.from(data));
                    if (prompt.includes('cancel')) await delay(2000);
                    controller.enqueue(Buffer.from('data: [DONE]\n\n'));
                    controller.close();
                },
            }), { headers: { 'Content-Type': 'text/event-stream' } });
        }
        const water = prompt.includes('water');
        const tool = {
            name: water ? 'log_water' : 'log_meal',
            arguments: JSON.stringify(water ? { amountMl: 250 } :
                { name: 'QA porridge', calories: 300, protein: 10, carbs: 50, fats: 7 }),
        };
        const message = body.messages.at(-1).role === 'tool' ? { content: 'Ready' } :
            { content: null, tool_calls: [{ type: 'function', id: 'qa-call', function: tool }] };
        return Response.json({ choices: [{ message }] });
    };
}

async function run() {
    const { chromium } = require('playwright');
    const { Client } = require('pg');
    const { DATABASE_URL, QA_PASSWORD, QA_OUT, CHROMIUM_PATH, QA_TLS = '/tmp/week' } = process.env;
    const url = new URL(DATABASE_URL);
    assert.equal(url.hostname, host);
    assert.equal(url.pathname, '/runflow_qa');
    assert(QA_PASSWORD && QA_OUT);
    const db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    const row = async (sql, args) => (await db.query(sql, args)).rows[0];
    assert.deepEqual(await row("SELECT current_database() db, inet_server_addr()::text addr, current_setting('data_directory') dir"),
        { db: 'runflow_qa', addr: host + '/32', dir: process.env.QA_PGDATA });
    fs.mkdirSync(QA_OUT, { recursive: true });
    const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'coach-'));
    for (const name of ['.next', 'public', 'next.config.mjs', 'package.json']) {
        fs.cpSync(name, path.join(cwd, name), { recursive: true, filter: src => src !== '.next/cache' });
    }
    fs.symlinkSync(path.resolve('node_modules'), path.join(cwd, 'node_modules'));
    let server, browser, constraint, drop = false;
    const proxy = https.createServer({ cert: fs.readFileSync(path.join(QA_TLS, 'cert')),
        key: fs.readFileSync(path.join(QA_TLS, 'key')) }, (req, res) => {
        const loseReply = drop && req.url === '/api/ai/chat';
        if (loseReply) drop = false;
        const upstream = http.request({ host, port: 3479, path: req.url, method: req.method,
            headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host,
                'accept-encoding': 'identity' } }, s => {
            res.writeHead(s.statusCode, s.headers);
            if (!loseReply) return s.pipe(res);
            let body = '';
            s.on('data', chunk => { body += chunk; });
            s.on('end', () => {
                // Commit has completed. Deliver only the session event and drop the rest.
                assert(body.includes('[DONE]'));
                res.end(body.split('\n\n')[0] + '\n\n');
            });
        });
        res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
        upstream.on('error', () => res.destroy());
        req.pipe(upstream);
    });
    const stop = async () => {
        if (server && server.exitCode === null && server.signalCode === null) {
            server.kill('SIGKILL');
            await once(server, 'exit');
        }
    };
    const start = async () => {
        await stop();
        server = spawn(process.execPath, ['-r', __filename, require.resolve('next/dist/bin/next'),
            'start', '-H', host, '-p', '3479'], { cwd, env: { ...process.env, NEXTAUTH_URL: origin,
                AUTH_URL: origin, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
        server.stderr.resume();
        await new Promise(resolve => server.stdout.on('data', chunk => {
            if (chunk.toString().includes('Ready in')) resolve();
        }));
        assert.equal(server.exitCode, null);
    };
    async function athlete() {
        const id = crypto.randomUUID();
        const email = 'coach-' + id + '@runflow.local';
        assert((await db.query(`INSERT INTO "User" SELECT (jsonb_populate_record(NULL::"User",
          to_jsonb(u) || jsonb_build_object('id',$1::text,'email',$2::text,'stravaId',NULL))).*
          FROM "User" u WHERE email='qa@runflow.local'`, [id, email])).rowCount);
        await db.query(`INSERT INTO "UserAiSettings" (id,"userId","aiEnabled","adminAllowed","accessNutritionLogs","customApiKey","customModel")
          VALUES ($1,$1,true,true,true,'synthetic-only','gpt-4o-mini')`, [id]);
        return { id, email };
    }
    async function login(user) {
        const context = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true,
            timezoneId: 'UTC', serviceWorkers: 'block' });
        context.setDefaultTimeout(12000);
        await context.route('**/*', route => new URL(route.request().url()).origin === origin
            ? route.continue() : route.abort());
        const page = await context.newPage();
        page.on('response', r=>{if(r.status()>=400)console.log(new URL(r.url()).pathname,r.status())});
        await page.goto('/login');
        await page.getByText('Got it', { exact: true }).click();
        await page.getByRole('button', { name: 'Email', exact: true }).click();
        await page.locator('#login-email').fill(user.email);
        await page.locator('#login-password').fill(QA_PASSWORD);
        await page.locator('form button[type=submit]').click();
        await page.waitForURL(origin + '/').catch(async e=>{console.log((await page.locator('body').innerText()).slice(-400));throw e;});
        await page.waitForLoadState('networkidle');
        const dialog = page.getByRole('dialog', { name: /Legal Update/ });
        if (await dialog.isVisible()) {
            for (const box of await dialog.getByRole('checkbox').all()) await box.press('Space');
            await dialog.getByText('Accept & Continue').click();
            await dialog.waitFor({ state: 'hidden' });
        }
        await page.goto('/chat');
        await page.getByLabel('Message Coach').waitFor();
        return page;
    }
    const send = async (page, message) => {
        const request = page.waitForRequest(r => r.url().endsWith('/api/ai/chat'));
        await page.getByLabel('Message Coach').fill(message);
        await page.getByLabel('Send message').click();
        return (await request).postDataJSON();
    };
    const state = id => row(`SELECT
        (SELECT count(*)::int FROM "NutritionLog" WHERE "userId"=$1) meals,
        (SELECT count(*)::int FROM "FoodItem" WHERE "userId"=$1) foods,
        (SELECT coalesce(sum("waterIntake"),0)::int FROM "DailyHealthLog" WHERE "userId"=$1) water,
        (SELECT count(*)::int FROM "ChatMessage" WHERE "userId"=$1 AND role='user') prompts,
        (SELECT count(*)::int FROM "ChatMessage" WHERE "userId"=$1 AND role='assistant') replies,
        (SELECT count(*)::int FROM "ChatMessage" WHERE "userId"=$1 AND metadata ? 'confirmedWidgets') receipts`, [id]);
    const post = (page, payload, endpoint = '/api/ai/chat') => page.evaluate(async ({ payload, endpoint }) => {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload) });
        return { status: response.status, text: await response.text() };
    }, { payload, endpoint });
    try {
        proxy.listen(3478, host);
        await start();
        const a = await athlete();
        browser = await chromium.launch({ executablePath: CHROMIUM_PATH || '/usr/bin/chromium',
            args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
        const page = await login(a);
        async function expectDiary(label, meals, water, replies) {
            const actual = await state(a.id);
            console.log(label, actual);
            if (baseline) return;
            assert.deepEqual(actual, { meals, foods: meals, water, prompts: replies, replies, receipts: replies });
            const counts = await row(`SELECT count(*)::int AS all, count("replyId")::int AS committed
                FROM "CoachReceipt" WHERE "userId"=$1`, [a.id]);
            assert.deepEqual(counts, { all: replies, committed: replies });
        }
        const meal = 'Log my breakfast porridge';
        drop = true;
        const first = await send(page, meal);
        await page.getByText(/response was interrupted/).waitFor();
        await expectDiary('Response lost', 1, 0, 1);
        await page.waitForURL(/sessionId=/);
        await start();
        const second = await page.context().newPage();
        await second.goto(page.url());
        await second.getByText('Added to Log').waitFor();
        const replay = await post(second, first);
        assert(replay.text.includes('[DONE]'));
        await expectDiary('Restart and tab replay', 1, 0, 1);
        if (!baseline) {
            await page.getByRole('button', { name: 'Retry', exact: true }).click();
            await page.getByText('Added to Log').first().waitFor();
            await expectDiary('UI retry', 1, 0, 1);
        }
        await send(second, meal);
        await second.getByText('Added to Log').nth(1).waitFor();
        await expectDiary('Deliberate repeat', 2, 0, 2);
        constraint = 'coach_' + a.id.replaceAll('-', '');
        await db.query(`ALTER TABLE "ChatMessage" ADD CONSTRAINT ${constraint}
            CHECK ("userId" <> '${a.id}' OR role <> 'assistant') NOT VALID`);
        const water = await send(second, 'Log 250 ml water');
        await second.getByText(/Could not save this response/).waitFor();
        await expectDiary('Failed assistant insert', 2, 0, 2);
        await second.screenshot({path: path.join(QA_OUT, baseline ? 'coach-before.png' : 'coach-after.png')});
        await db.query('ALTER TABLE "ChatMessage" DROP CONSTRAINT ' + constraint);
        constraint = undefined;
        assert((await post(page, water)).text.includes('[DONE]'));
        await expectDiary('Water replay', 2, 250, 3);
        await second.reload();
        await second.getByText('Water Intake Logged').first().waitFor();
        await send(second, 'Log 250 ml water, cancel test');
        await second.getByLabel('Stop response').waitFor(); await delay(500);
        await second.getByLabel('Stop response').click();
        await delay(2400);
        await expectDiary('Stop', 2, 250, 3);
        const b = await athlete();
        const other = await login(b);
        const stale = await post(other, first);
        console.log('Replay with switched account', stale.status, await state(b.id));
        if (!baseline) {
            assert.equal(stale.status, 409);
            assert.equal((await state(b.id)).prompts, 0);
            const count = () => fs.readFileSync(path.join(cwd, 'provider-count')).length;
            const before = count();
            const one = { ...first, requestId: crypto.randomUUID() };
            const race = await Promise.all([post(page, one), post(second, one)]);
            assert.equal(count(), before + 1);
            assert(race.some(r => r.text.includes('[DONE]')));
            assert(race.every(r => r.status === 409 || r.text.includes('[DONE]')));
            await expectDiary('Concurrent intent', 3, 250, 4);
        }
    } finally {
        if (constraint) await db.query('ALTER TABLE "ChatMessage" DROP CONSTRAINT IF EXISTS ' + constraint);
        await browser?.close();
        proxy.close();
        await stop();
        await db.end();
        fs.rmSync(cwd, { force: true, recursive: true });
    }
}

if (require.main !== module) mockProvider();
else run().catch(error => { console.error(error.message); process.exitCode = 1; });
