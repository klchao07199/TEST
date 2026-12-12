const { chromium, devices } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 11 Pro Max'], viewport: { width: 414, height: 896 }, geolocation: { latitude: 23.993, longitude: 121.6011 }, permissions: ['geolocation'], proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
  await ctx.addInitScript(() => { localStorage.setItem('f14-install-tip', '1'); speechSynthesis.speak = () => {}; });
  const p = await ctx.newPage();
  // 只要終點是原本那個座標，就回「找不到路」（模擬終點被對到不相連的小路）
  await p.route(/route\/v1|api\/route/, (r) => decodeURIComponent(r.request().url()).includes('121.597346,23.969644') ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"code":"NoRoute","message":"Impossible route between points"}' }) : r.continue());
  await p.goto(process.argv[2]); await p.waitForTimeout(3000);
  await p.fill('#dest', '花蓮市中正路110巷二八號'); await p.click('#searchBtn');
  await p.waitForSelector('#results li'); await p.waitForTimeout(3000); await p.click('#results li'); await p.waitForTimeout(500);
  const t = Date.now(); await p.click('#planBtn');
  await p.waitForFunction(() => document.querySelector('#routeList .route') || /失敗/.test(document.getElementById('routeList').textContent), null, { timeout: 90000 });
  await p.waitForTimeout(800);
  console.log(`${((Date.now() - t) / 1000).toFixed(1)}s`, await p.evaluate(() => document.getElementById('routeList').textContent.slice(0, 40)), '| 提示:', await p.evaluate(() => document.body.innerText.match(/目的地（或你的位置）[^\n]*/)?.[0] || '無'));
  await p.screenshot({ path: 'noroute.png' });
  await b.close();
})();
