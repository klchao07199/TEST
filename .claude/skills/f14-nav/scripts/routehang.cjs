const { chromium, devices } = require('playwright');
(async () => {
  const url = process.argv[2]; const modes = process.argv.slice(3);
  const b = await chromium.launch();
  for (const mode of modes) {
    const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: 23.9930, longitude: 121.6011 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
    await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
    const p = await ctx.newPage(); const used = [];
    p.on('requestfinished', async (r) => { const u = r.url(); if (/route\/v1|api\/route/.test(u)) used.push(`${new URL(u).host.slice(0, 12)}${u.includes('api/route') ? '/api/route' : ''} ${(await r.response())?.status()}`); });
    if (mode !== 'normal') { await p.route(/router\.project-osrm\.org|routing\.openstreetmap\.de/, () => {}); }
    if (mode === 'allhang') await p.route(/api\/route/, () => {});
    await p.goto(url); await p.waitForTimeout(3000);
    await p.fill('#dest', '花蓮縣花蓮市中正路'); await p.click('#searchBtn');
    await p.waitForFunction(() => [...document.querySelectorAll('#results li')].some((l) => !l.textContent.includes('搜尋中')), null, { timeout: 40000 });
    await p.click('#results li'); await p.waitForTimeout(500);
    const t1 = Date.now(); await p.click('#planBtn');
    await p.waitForFunction(() => document.querySelector('#routeList .route') || /失敗/.test(document.getElementById('routeList').textContent), null, { timeout: 90000 }).catch(() => {});
    console.log(`[${mode}] ${((Date.now() - t1) / 1000).toFixed(1)}s →`, await p.evaluate(() => document.getElementById('routeList').textContent.slice(0, 50)), '| 用到:', used.join(', ') || '無');
    if (mode === 'allhang') await p.screenshot({ path: 'allhang.png' });
    await ctx.close();
  }
  await b.close();
})();
