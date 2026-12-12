const { chromium, devices } = require('playwright');
(async () => {
  const url = process.argv[2];
  const b = await chromium.launch();
  for (const [w, h] of [[414, 896], [320, 568], [896, 414]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: devices['iPhone 13'].userAgent, geolocation: { latitude: 24.0757, longitude: 120.5617 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
    await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.route(/open-meteo|overpass|api\/osm|tisvcloud|raw\/fw|nominatim|api\/geo/, (r) => r.fulfill({ status: 503, body: '' }));
    await p.goto(url); await p.waitForTimeout(2500);
    await p.evaluate(() => window.__f14.S.dest = null);
    // 設目的地，再在上方欄位正下方點地圖（最容易被蓋住的位置）
    const topB = await p.evaluate(() => document.getElementById('top').getBoundingClientRect());
    const land = w > h;
    const x0 = land ? topB.right + 120 : w / 2, y0 = land ? 30 : topB.bottom + 12;
    await p.evaluate(([x, y]) => { const { S, map } = window.__f14; S.dest = [120.56, 24.07]; map.fire('click', { latlng: map.containerPointToLatLng([x, y]) }); }, [x0, y0]); await p.waitForTimeout(1500);
    const r = await p.evaluate(() => {
      const out = {};
      const pop = document.querySelector('.leaflet-popup'); if (!pop) return { 沒有小視窗: true };
      for (const t of ['經過這裡', '設為目的地']) {
        const btn = [...pop.querySelectorAll('button')].find((x) => x.textContent === t);
        const q = btn.getBoundingClientRect(); const el = document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2);
        out[t] = el === btn ? '點得到' : '被擋住:' + (el?.closest('[id]')?.id || el?.tagName);
      }
      const c = pop.querySelector('.leaflet-popup-close-button'); if (c) { const q = c.getBoundingClientRect(); const el = document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2); out['關閉'] = el && c.contains(el) ? '點得到' : '被擋住:' + (el?.id || el?.className || el?.tagName) + '@' + Math.round(q.y); }
      return out;
    });
    console.log(`${w}x${h}`, JSON.stringify(r), errs.length ? errs : '');
    await p.screenshot({ path: `pop-${w}.png` });
    await ctx.close();
  }
  await b.close();
})();
