// Run through athlete-e2e.cjs --controls, on loopback HTTPS only.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');

module.exports = async function controls({ context, page, user, origin, out }) {
    const sizes = [[360,800], [390,844], [768,1024], [1366,768], [1920,1080]];
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript({path: require.resolve('axe-core/axe.min.js')});
    const axe = async (label, selector) => {
        const violations = await page.evaluate(async selector => {
            const results = await window.axe.run(document.querySelector(selector), {
                runOnly: {type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},
            });
            return results.violations.map(v=>[v.id,[...new Set(v.nodes.map(n=>n.html.split('>')[0].replace(/aria-describedby=.*/,'')))].slice(0,30)]);
        },selector);
        console.log('axe', label, JSON.stringify(violations));
        assert.deepEqual(violations, []);
    };
    const theme = async value => {
        await page.evaluate(value=>{
            localStorage.setItem('theme',value);
            window.dispatchEvent(new StorageEvent('storage',{key:'theme',newValue:value}));
        },value);
        await page.waitForFunction(value=>document.documentElement.classList.contains(value),value);
        await page.waitForTimeout(300);
    };
    const capture = async (name,width,mode) => {
        const overflow = await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth);
        console.log(name,width,mode,'horizontal overflow',overflow);
        assert.equal(overflow,0);
        await page.screenshot({path:out+'/'+name+'-'+width+'-'+mode+'.png'});
    };
    await page.setViewportSize({width:390,height:844});
    await page.goto('/',{waitUntil:'networkidle'});
    const customize = page.getByRole('button',{name:'Customize',exact:true});
    for (const mode of ['light','dark']) {
        await theme(mode);
        await customize.press('Enter');
        const drawer = page.getByRole('dialog',{name:'Customize dashboard'});
        await drawer.waitFor();
        assert(await drawer.evaluate(el=>el.contains(document.activeElement)));
        await page.keyboard.press('Tab');
        await capture('drawer',390,mode);
        await axe('customization '+mode,'dialog[open]');
        await page.keyboard.press('Escape');
        await drawer.waitFor({state:'hidden'});
        assert(await customize.evaluate(el=>el===document.activeElement), 'Return keyboard focus to Customize');
    }
    if (process.argv.includes('--drawer-only')) return;
    for (const [width,height] of (process.argv.includes('--tablet') ? [[768,1024]] : sizes)) {
        await page.setViewportSize({width,height});
        await page.goto('/activities',{waitUntil:'networkidle'});
        for (const mode of ['light','dark']) {
            await theme(mode);
            const add = page.getByRole('button',{name:'Add manual activity entry'});
            await add.focus();
            await page.keyboard.press('Enter');
            const dialog = page.getByRole('dialog',{name:'Manual Entry'});
            await dialog.waitFor();
            assert(await dialog.evaluate(el=>el.contains(document.activeElement)));
            await dialog.getByLabel('Title *').fill('Evening run');
            await dialog.getByLabel('Dist (km) *').fill('-1');
            await dialog.getByRole('button',{name:'Save Activity'}).press('Enter');
            assert(await dialog.getByLabel('Dist (km) *').evaluate(el=>!el.validity.valid));
            await capture('validation',width,mode);
            if (width===360) await axe('manual '+mode,'[role=dialog],dialog[open]');
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'hidden'});
            assert(await add.evaluate(el=>el===document.activeElement));
        }
        await page.goto('/plan-advanced/'+user.goal,{waitUntil:'networkidle'});
        for (const mode of ['light','dark']) {
            await theme(mode);
            // Seeded runs contribute 32 + 94 + 62, and the unlinked strength session contributes 20.
            await page.getByText(/^208 \/ 325 TSS/).first().waitFor();
            assert.equal(await page.getByText(/^208 \/ 325 TSS/).count(),2, 'Timeline and week agree on completed load');
            await capture('week',width,mode);
            if (width===768) await axe('studio '+mode,'body');
        }
        if (process.argv.includes('--tablet')) return;
        await page.goto('/analytics',{waitUntil:'networkidle'});
        for (const mode of ['light','dark']) {
            await theme(mode);
            const group = page.getByRole('group',{name:'Analytics history range'}).first();
            const month = group.getByRole('button',{name:'1M',exact:true});
            if (width === 1366 && mode === 'light') {
                const heading = page.getByRole('heading',{name:'Multi-Sport Performance Management (PMC)'});
                const panel = heading.locator('xpath=ancestor::div[contains(@class,"glass-card")][1]');
                const height = (await panel.boundingBox()).height;
                let resume;
                const hold = new Promise(resolve => { resume = resolve; });
                await page.route('**/api/analytics/history?range=1_MONTH', async route => {
                    await hold;
                    await route.continue();
                }, { times: 1 });
                try {
                    await month.press('Enter');
                    const loading = page.getByRole('status').filter({ hasText: 'Loading fitness chart' });
                    await loading.waitFor();
                    const placeholder = (await loading.boundingBox()).height;
                    console.log('PMC heights, displayed and loading', height, placeholder);
                    assert(Math.abs(height - placeholder) < 8);
                    await page.screenshot({path:out+'/loading.png'});
                } finally { resume(); }
            } else {
                await month.press('Enter');
            }
            await page.waitForLoadState('networkidle');
            await page.getByText('1 ride recorded', {exact:true}).first().waitFor();
            const chart = page.locator('.recharts-wrapper').first();
            await chart.hover();
            await page.locator('.recharts-tooltip-wrapper:visible').first().waitFor();
            console.log('tooltip',await page.locator('.recharts-tooltip-wrapper:visible').count());
            await capture('analytics',width,mode);
        }
    }

    // Chromium's tabs API sets browser zoom. Check the browser setting and CSS viewport.
    const extension = await fs.mkdtemp(require('node:os').tmpdir() + '/week-zoom-');
    await fs.writeFile(extension+'/manifest.json', JSON.stringify({
        manifest_version:3, name:'Local browser zoom',version:'1.0',
        permissions:['tabs'], background:{service_worker:'worker.js'},
    }));
    await fs.writeFile(extension+'/worker.js','chrome.runtime.onInstalled.addListener(()=>{});');
    const zoom = await chromium.launchPersistentContext('', {
        executablePath:process.env.CHROMIUM_PATH,viewport:{width:1366,height:768},ignoreHTTPSErrors:true,
        args:['--disable-extensions-except='+extension,'--load-extension='+extension,
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server'],
    });
    try {
        await zoom.addCookies(await context.cookies());
        const worker = zoom.serviceWorkers()[0] || await zoom.waitForEvent('serviceworker',{timeout:10000});
        const p = zoom.pages()[0];
        await p.goto(origin+'/analytics',{waitUntil:'networkidle'});
        const set = await worker.evaluate(async () => {
            const [tab] = await chrome.tabs.query({active:true});
            await chrome.tabs.setZoom(tab.id,2);
            return chrome.tabs.getZoom(tab.id);
        });
        assert.equal(set,2);
        await p.waitForTimeout(600);
        console.log('browser zoom',set,await p.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]));
        assert.equal(await p.evaluate(()=>innerWidth),683);
        await p.screenshot({path:out+'/zoom.png'});
    } finally {
        await zoom.close();
        await fs.rm(extension,{recursive:true});
    }
};
