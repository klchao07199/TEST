const { chromium, devices } = require('playwright');
(async () => {
  const kind = process.argv[2] || 'f14';
  const url = process.argv[3] || 'https://f14-1vl.pages.dev/';
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: 24.1373, longitude: 120.6853 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
  await ctx.addInitScript((k) => { localStorage.setItem('f14-install-tip', '1'); localStorage.setItem('f14-cursor', k); speechSynthesis.speak = () => {}; }, kind);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.route(/open-meteo|overpass|api\/osm|tisvcloud|raw\/fw/, (r) => r.fulfill({ status: 503, body: '' }));
  await p.route(/photon/, (r) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ features: [{ geometry: { coordinates: [120.6467, 24.1789] }, properties: { name: '逢甲', city: '台中市', countrycode: 'TW' } }] }) }));
  await p.goto(url); await p.waitForTimeout(2500);
  await p.fill('#dest', '逢甲'); await p.press('#dest', 'Enter'); await p.waitForSelector('#results li .gname'); await p.click('#results li');
  await p.click('#planBtn'); await p.waitForFunction(() => !document.querySelector('#navBtn').disabled, null, { timeout: 40000 });
  await p.click('#navBtn'); await p.waitForTimeout(2500);
  const coords = await p.evaluate(() => window.__f14.S.active.index.coords);
  for (let i = 1; i <= 8; i++) {
    const c = coords[Math.min(coords.length - 1, i * 6)];
    await ctx.setGeolocation({ latitude: c[1], longitude: c[0], accuracy: 5 });
    await p.waitForTimeout(1500);
    const st = await p.evaluate(() => {
      const { S, map } = window.__f14; const m = [...document.querySelectorAll('.leaflet-marker-icon')].find((e) => e.querySelector('.me-nav'));
      const r = m?.querySelector('.me-nav').getBoundingClientRect();
      const c = map.getCenter();
      return { pos: S.pos.map((v) => v.toFixed(5)).join(','), along: Math.round(S.nav.along), center: c.lat.toFixed(5) + ',' + c.lng.toFixed(5), scr: r ? Math.round(r.x) + ',' + Math.round(r.y) : 'none', follow: S.nav.follow };
    });
    console.log(i, JSON.stringify(st));
  }
  console.log('錯誤', errs.length ? errs : '無');
  await b.close();
})();
