const { chromium, devices } = require('playwright');
(async () => {
  const url = process.argv[2] || 'https://f14-1vl.pages.dev/';
  const b = await chromium.launch();
  for (const q of process.argv.slice(3)) {
    const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: +(process.env.LAT||23.9930), longitude: +(process.env.LON||121.6011) }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
    await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    const used = []; p.on('requestfinished', async (r) => { const u = r.url(); if (/route\/v1|api\/route/.test(u)) used.push(`${new URL(u).host.slice(0, 10)} ${(await r.response())?.status()}`); });
    await p.goto(url); await p.waitForTimeout(3000);
    await p.fill('#dest', q); await p.click('#searchBtn');
    await p.waitForFunction(() => [...document.querySelectorAll('#results li')].some((l) => !l.textContent.includes('搜尋中')) || /找不到|連不上/.test(document.body.innerText), null, { timeout: 40000 }).catch(() => {});
    const res = await p.evaluate(() => [...document.querySelectorAll('#results li')].map((l) => l.textContent.trim().slice(0, 50)));
    console.log(`【${q}】搜尋:`, res.slice(0, 3));
    if (!res.length) { console.log(await p.evaluate(() => document.body.innerText.slice(0, 300))); await ctx.close(); continue; }
    await p.click('#results li'); await p.waitForTimeout(800);
    console.log('  目的地座標:', await p.evaluate(() => JSON.stringify(window.__f14.S.dest)));
    const t1 = Date.now(); await p.click('#planBtn');
    await p.waitForFunction(() => document.querySelector('#routeList .route') || /失敗/.test(document.getElementById('routeList').textContent), null, { timeout: 90000 }).catch(() => {});
    await p.waitForTimeout(1500);
    console.log(`  規劃 ${((Date.now() - t1) / 1000).toFixed(1)}s:`, await p.evaluate(() => document.getElementById('routeList').textContent.slice(0, 80)));
    console.log('  toast:', await p.evaluate(() => [...document.querySelectorAll('.toast,#toast')].map((t) => t.textContent).join(' / ')), '| 路線請求:', used.join(', '), errs);
    await p.screenshot({ path: `h110-${q.length}.png` });
    await ctx.close();
  }
  await b.close();
})();
