const { chromium, devices } = require('playwright');
(async () => {
  const mode = process.argv[2];
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: 24.1373, longitude: 120.6853 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
  await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  let ovBody = '';
  await p.route(/overpass-api\.de|api\/addr/, async (r) => {
    if (r.request().url().includes('overpass')) ovBody = decodeURIComponent((r.request().postData() || '').replace(/^data=/, ''));
    if (mode === 'hang') return; // 永遠不回應
    if (r.request().url().includes('api/addr')) return r.fulfill({ status: 502, body: '{}' });
    r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ elements: [
      { type: 'node', lat: 24.1800, lon: 120.6900, tags: { 'addr:housenumber': '290' } },
      { type: 'way', center: { lat: 24.1820, lon: 120.6920 }, tags: { 'addr:housenumber': '310' } },
      { type: 'node', lat: 24.1801, lon: 120.6905, tags: { 'addr:housenumber': '291' } },
    ] }) });
  });
  await p.goto('http://localhost:8787/'); await p.waitForTimeout(2500);
  const t0 = Date.now();
  await p.fill('#dest', '台中市北屯區崇德路三段300號'); await p.click('#searchBtn');
  let res = [];
  while (Date.now() - t0 < 40000) { res = await p.evaluate(() => [...document.querySelectorAll('#results li')].map((l) => l.textContent.trim().replace(/\s+/g, ' ')).filter((t) => !t.includes('搜尋中'))); if (res.length) break; await p.waitForTimeout(200); }
  console.log(mode, ((Date.now() - t0) / 1000).toFixed(1) + '秒', res.slice(0, 2));
  if (mode !== 'hang') { await p.click('#results li'); await p.waitForTimeout(500); console.log('  設定的目的地座標', await p.evaluate(() => window.__f14.S.dest), '（290 與 310 號中間應為 120.6910, 24.1810）'); console.log('  Overpass 查詢', ovBody.slice(0, 160)); }
  console.log('  錯誤', errs.length ? errs : '無');
  await b.close();
})();
