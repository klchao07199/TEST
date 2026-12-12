// 各種手機尺寸（主畫面 App 全螢幕尺寸）× 直立／橫放：規劃畫面、導航畫面的版面檢查
const { chromium, devices } = require('playwright');
const IOS = devices['iPhone 13'].userAgent, AND = devices['Pixel 7'].userAgent;
const DEV = [
  ['iPhone SE 1代', 320, 568, 2, IOS], ['iPhone SE 2/3代', 375, 667, 2, IOS], ['iPhone 12 mini', 375, 812, 3, IOS], ['iPhone 13/14', 390, 844, 3, IOS],
  ['iPhone 11 Pro Max', 414, 896, 3, IOS], ['iPhone 15 Pro Max', 430, 932, 3, IOS],
  ['Android 小螢幕', 360, 640, 3, AND], ['Galaxy S24', 360, 780, 3, AND], ['Galaxy Z Fold 外螢幕', 344, 882, 3, AND], ['Pixel 7', 412, 915, 2.625, AND], ['Galaxy A55', 384, 832, 2.8, AND],
  ['iPad mini', 768, 1024, 2, IOS], ['Galaxy Tab', 800, 1280, 2, AND],
];
const only = process.argv[3];
(async () => {
  const url = process.argv[2] || 'http://localhost:8787/';
  const b = await chromium.launch();
  for (const [name, w, h, dpr, ua] of DEV) {
    if (only && !name.includes(only)) continue;
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, userAgent: ua, geolocation: { latitude: 24.1373, longitude: 120.6853 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
    await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.route(/overpass|api\/osm|tisvcloud|raw\/fw/, (r) => r.fulfill({ status: 503, body: '' }));
    await p.route(/open-meteo/, (r) => r.fulfill({ status: 503, body: '' }));
    await p.route(/photon/, (r) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ features: [{ geometry: { coordinates: [120.6467, 24.1789] }, properties: { name: '逢甲', city: '台中市', countrycode: 'TW' } }] }) }));
    await p.goto(url); await p.waitForTimeout(2000);
    const probs = [];
    // 檢查：超出螢幕、互相重疊
    const check = (tag) => p.evaluate((tag) => {
      const out = [];
      const W = innerWidth, H = innerHeight;
      if (document.documentElement.scrollWidth > W + 1) out.push(`${tag} 網頁比螢幕寬 ${document.documentElement.scrollWidth}>${W}`);
      const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
      const sel = '#top button, #top input, #top .mi, #navWx, #sheet button, #sheet select, #sheet label, #compass, #poiBtns .btn, .route, #navMini .btn, #wxHere, #wxDest';
      for (const e of document.querySelectorAll(sel)) {
        if (!vis(e)) continue;
        const r = e.getBoundingClientRect();
        const id = e.id ? '#' + e.id : e.className ? '.' + String(e.className).split(' ')[0] : e.tagName;
        if (r.right > W + 1 || r.left < -1) out.push(`${tag} ${id} 超出左右 (${Math.round(r.left)}~${Math.round(r.right)}/${W})`);
        if (r.bottom > H + 1 && !e.closest('#routeList') && !e.closest('#sheet') && !e.closest('#top') && !e.matches('#compass,#poiBtns .btn')) out.push(`${tag} ${id} 超出下緣 (${Math.round(r.bottom)}/${H})`);
        if (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflow !== 'visible' && e.matches('.mi,#navWx,button')) out.push(`${tag} ${id} 文字被切 (${e.scrollWidth}>${e.clientWidth})`);
      }
      for (const e of document.querySelectorAll('#navMini .mi b')) if (vis(e)) { const r = e.getBoundingClientRect(), q = e.parentElement.getBoundingClientRect(); if (r.right > q.right + 1 || r.left < q.left - 1) out.push(`${tag} 導航大字超出框 ${e.id} (${Math.round(r.width)}/${Math.round(q.width)})`); }
      // 左側按鈕和下方面板、上方列不能重疊
      const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
      const topR = document.getElementById('top').getBoundingClientRect();
      const sheet = document.getElementById('sheet'); const sr = sheet && vis(sheet) ? sheet.getBoundingClientRect() : null;
      for (const e of document.querySelectorAll('#compass, #poiBtns .btn')) {
        if (!vis(e)) continue; const r = e.getBoundingClientRect();
        if (hit(r, topR)) out.push(`${tag} 左側按鈕 ${e.id} 和上方資訊重疊`);
        if (sr && hit(r, sr)) out.push(`${tag} 左側按鈕 ${e.id} 和下方面板重疊`);
        if (r.bottom > H + 1) out.push(`${tag} 左側按鈕 ${e.id} 超出下緣`);
      }
      const cp = document.getElementById('compass'); if (vis(cp)) for (const e of document.querySelectorAll('#poiBtns .btn')) if (vis(e) && hit(cp.getBoundingClientRect(), e.getBoundingClientRect())) out.push(`${tag} 指北針和 ${e.id} 重疊`);
      if (document.body.classList.contains('land') && sr && sr.bottom - Math.max(sr.top, 0) < 90) out.push(`${tag} 橫放時路線面板太矮 (${Math.round(sr.height)})`);
      const din = document.getElementById('dest'); if (vis(din) && din.getBoundingClientRect().width < 110) out.push(`${tag} 目的地輸入框太窄 (${Math.round(din.getBoundingClientRect().width)})`);
      const eb = document.getElementById('errBar'); if (eb && !eb.hidden) out.push(`${tag} 出現錯誤條：${eb.textContent.slice(0, 60)}`);
      return out;
    }, tag);
    const plane = (tag) => p.evaluate((tag) => {
      const e = document.querySelector('.me-nav'); if (!e) return `${tag} 找不到飛機`;
      const r = e.getBoundingClientRect(); const land = document.body.classList.contains('land'); const tr = document.getElementById('top').getBoundingClientRect();
      const top = land ? 0 : tr.bottom, left = land ? tr.right : 0;
      const cx = r.x + r.width / 2, cy = r.y + r.height / 2, ex = (left + innerWidth) / 2, ey = (top + innerHeight) / 2;
      const off = Math.hypot(cx - ex, cy - ey);
      return off > 6 || cy < top || cy > innerHeight ? `${tag} 飛機不在可視中央 (${Math.round(cx)},${Math.round(cy)} 應 ${Math.round(ex)},${Math.round(ey)})` : null;
    }, tag);
    const shot = (n) => p.screenshot({ path: `mx/${name.replace(/[ /]/g, '_')}-${n}.png` });
    probs.push(...(await check('規劃直')));
    await shot('plan');
    await p.fill('#dest', '逢甲'); await p.press('#dest', 'Enter'); await p.waitForSelector('#results li .gname'); await p.click('#results li');
    for (let k = 0; k < 3; k++) { await p.click('#planBtn').catch(() => {}); try { await p.waitForFunction(() => !document.querySelector('#navBtn').disabled, null, { timeout: 30000 }); break; } catch (e) { if (k === 2) throw e; } }
    await p.waitForTimeout(800);
    probs.push(...(await check('路線直')));
    // 路線卡片要點得到（不能被擋住）
    const rc = await p.evaluate(() => { const r = document.querySelector('#routeList .route').getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, Math.min(r.y + 20, innerHeight - 2)); return !!e?.closest('.route'); });
    if (!rc) probs.push('路線直 第一條路線卡片點不到');
    await shot('routes');
    await p.setViewportSize({ width: h, height: w }); await p.waitForTimeout(1200);
    probs.push(...(await check('路線橫')));
    await shot('routes-land');
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(1200);
    await p.evaluate(() => document.querySelector('#routeList .route').click()); await p.waitForTimeout(2500);
    await p.evaluate(() => { document.getElementById('miniEta').textContent = '23:59'; document.getElementById('miniDist').innerHTML = '328<span class="unit">公里</span>'; const f = window.__f14; f.S.wxDest = { temp: -12, rain: 12.5, precipProb: 100, wind: 45 }; f.drawNavWx(); });
    const coords = await p.evaluate(() => window.__f14.S.active.index.coords);
    let i = 1; const move = async () => { const c = coords[Math.min(coords.length - 1, (i++) * 6)]; await ctx.setGeolocation({ latitude: c[1], longitude: c[0], accuracy: 5 }); await p.waitForTimeout(1500); };
    await move();
    probs.push(...(await check('導航直')), await plane('導航直'));
    await shot('nav');
    await p.setViewportSize({ width: h, height: w }); await p.waitForTimeout(2200); await move();
    probs.push(...(await check('導航橫')), await plane('導航橫'));
    await shot('nav-land');
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(2200); await move();
    probs.push(...(await check('轉回直')), await plane('轉回直'));
    const list = probs.filter(Boolean);
    console.log(`${list.length ? '✗' : '✓'} ${name} ${w}x${h}${list.length ? '\n   - ' + [...new Set(list)].join('\n   - ') : ''}${errs.length ? '\n   錯誤 ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }
  await b.close();
})();
