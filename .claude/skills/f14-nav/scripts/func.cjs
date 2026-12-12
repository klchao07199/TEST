const { chromium, devices } = require('playwright');
(async () => {
  const url = process.argv[2] || 'http://localhost:8787/';
  const b = await chromium.launch();
  const mk = async (opt = {}) => {
    const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: 24.0757, longitude: 120.5617 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
    await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
    p.osrm = []; p.on('request', (r) => { const u = r.url(); if (/route\/v1/.test(u)) p.osrm.push(new URL(u).host); });
    if (opt.blockOsrm) await p.route(/router\.project-osrm\.org/, (r) => r.abort());
    if (opt.hangOsrm) await p.route(/router\.project-osrm\.org/, () => {});
    await p.goto(url); await p.waitForTimeout(3000);
    return { ctx, p };
  };
  const search = async (p, q) => {
    await p.fill('#dest', q); await p.click('#searchBtn');
    await p.waitForFunction(() => [...document.querySelectorAll('#results li')].some((l) => !l.textContent.includes('搜尋中')), null, { timeout: 40000 });
    return p.evaluate(() => [...document.querySelectorAll('#results li')].map((l) => l.textContent.trim().slice(0, 30)));
  };
  const plan = async (p) => {
    const t0 = Date.now(); await p.click('#planBtn');
    await p.waitForFunction(() => document.querySelector('#routeList .route') || /失敗/.test(document.getElementById('routeList').textContent), null, { timeout: 60000 });
    return { s: ((Date.now() - t0) / 1000).toFixed(1), txt: await p.evaluate(() => document.getElementById('routeList').textContent.slice(0, 50)) };
  };
  // 1. 面板只剩規劃、模擬；設定在 ⚙️
  let { ctx, p } = await mk();
  const vis = await p.evaluate(() => [...document.querySelectorAll('#planView button, #planView select, #planView label, #planView details')].filter((e) => e.offsetParent).map((e) => e.id || e.textContent.trim().slice(0, 6)));
  console.log('1. 下方面板看得到:', vis.join(', '));
  await p.click('#setBtn'); console.log('   ⚙️ 設定打開，巷弄選項看得到:', await p.isVisible('#alleyOk'), ' 版本:', await p.textContent('#appVer'));
  await p.click('#setClose'); console.log('   關閉後:', await p.isVisible('#setPanel'));
  // 2. 彰化地址各寫法 + 規劃 + 點路線導航
  for (const q of ['彰化市旭光路190號', '彰化旭光路190號', '旭光路190號', '彰化縣彰化市旭光路190號']) {
    const r = await search(p, q);
    console.log(`2. 【${q}】→ ${r[0]}`);
  }
  await p.click('#results li'); const pl = await plan(p); console.log('   規劃', pl.s + 's', pl.txt);
  await p.evaluate(() => document.querySelector('#routeList .route').click()); await p.waitForTimeout(1500);
  console.log('   點路線後導航中:', await p.evaluate(() => !!window.__f14.S.nav));
  await p.click('#miniStop'); await p.waitForTimeout(800);
  // 3. 模擬
  await p.click('#simBtn'); await p.waitForTimeout(2500);
  console.log('3. 模擬行駛中:', await p.evaluate(() => !!window.__f14.S.nav?.sim), '錯誤', p.errs.length ? p.errs : '無');
  await ctx.close();
  // 4. OSRM 主伺服器壞掉 / 卡住
  for (const mode of ['blockOsrm', 'hangOsrm']) {
    ({ ctx, p } = await mk({ [mode]: true }));
    await search(p, '彰化市旭光路190號'); await p.click('#results li');
    const r = await plan(p);
    console.log(`4. ${mode === 'blockOsrm' ? 'OSRM 壞掉' : 'OSRM 卡住'}：${r.s}s ${r.txt}  用到 ${[...new Set(p.osrm)].join(', ')}`, p.errs.length ? p.errs : '');
    await ctx.close();
  }
  await b.close();
})();
