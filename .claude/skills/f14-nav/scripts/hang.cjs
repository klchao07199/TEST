// mode: open（正常）/ block（直連立刻失敗）/ hang（直連卡住不回應，像手機網路很慢）
const { chromium, devices } = require('playwright');
(async () => {
  const [mode, url] = process.argv.slice(2);
  const Q = ['https://maps.app.goo.gl/vYmu2Dej7Myfk5RPA?g_st=ic', '高雄市前金區中正四路211號', '台北車站', '台中市西屯區台灣大道三段99號'];
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: 24.1373, longitude: 120.6853 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
  await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  if (mode === 'block') await p.route(/nominatim\.openstreetmap|photon\.komoot/, (r) => r.abort());
  if (mode === 'hang') await p.route(/nominatim\.openstreetmap|photon\.komoot/, () => {});
  await p.goto(url); await p.waitForTimeout(2500);
  for (const q of Q) {
    await p.fill('#dest', ''); await p.evaluate(() => { document.getElementById('results').innerHTML = ''; });
    const t0 = Date.now();
    if (q.startsWith('http')) {
      await p.focus('#dest');
      await p.evaluate((t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); document.getElementById('dest').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, q);
    } else { await p.fill('#dest', q); await p.click('#searchBtn'); }
    let res = [];
    while (Date.now() - t0 < 60000) {
      res = await p.evaluate(() => [...document.querySelectorAll('#results li')].map((l) => l.textContent.trim().slice(0, 40)).filter((t) => !t.includes('改用地圖選點') && !t.includes('搜尋中')));
      if (res.length) break;
      await p.waitForTimeout(300);
    }
    console.log(`${mode} ${((Date.now() - t0) / 1000).toFixed(1)}秒 【${q.slice(0, 30)}】→`, res[0] || '找不到');
  }
  console.log('錯誤', errs.length ? errs : '無');
  await b.close();
})();
