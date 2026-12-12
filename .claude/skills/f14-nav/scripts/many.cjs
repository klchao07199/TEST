const { chromium, devices } = require('playwright');
const Q = require('fs').readFileSync(process.argv[2], 'utf8').trim().split('\n');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: 24.1373, longitude: 120.6853 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
  await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(process.argv[3] || 'https://f14-1vl.pages.dev/'); await p.waitForTimeout(2500);
  for (const q of Q) {
    await p.fill('#dest', ''); await p.evaluate(() => { document.getElementById('results').innerHTML = ''; });
    const t0 = Date.now();
    if (q.startsWith('http')) { await p.focus('#dest'); await p.evaluate((t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); document.getElementById('dest').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, q); }
    else { await p.fill('#dest', q); await p.click('#searchBtn'); }
    let res = [];
    while (Date.now() - t0 < 40000) {
      res = await p.evaluate(() => [...document.querySelectorAll('#results li')].map((l) => l.textContent.trim().replace(/\s+/g, ' ').slice(0, 45)).filter((t) => !t.includes('搜尋中')));
      if (res.length) break; await p.waitForTimeout(300);
    }
    const toast = await p.evaluate(() => (document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent.slice(0, 60)));
    console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s 【${q.slice(0, 40)}】→ ${res.slice(0, 2).join(' | ') || '（無）'} ${toast ? '提示:' + toast : ''}`);
  }
  console.log('錯誤', errs.length ? errs : '無');
  await b.close();
})();
