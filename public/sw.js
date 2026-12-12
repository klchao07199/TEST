// F14 App 外殼快取：程式檔案存在手機上，開啟更快、網路不穩時也能打開。
// 路況、路線、天氣等即時資料一律走網路，不快取。
// 整包更新：新版的所有程式檔（SHELL）一起下載完才切換，App 只用同一版的檔案，
// 不會出現「一部分新、一部分舊」而整個 App 啟動失敗。
const VERSION = 'f14-v70';
// 以 sw.js 所在位置為根（網站放在子目錄也能用，例如 GitHub Pages 的 /TEST/）
const BASE = new URL('./', self.location).pathname;
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './manifest.webmanifest',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet-rotate/leaflet-rotate.js',
  './icons/icon-192.png',
  './icons/apple-touch-icon.png',
  './js/app.js',
  './js/config.js',
  './js/core/alley.js',
  './js/core/camera.js',
  './js/core/geo.js',
  './js/core/instructions.js',
  './js/core/motc-source.js',
  './js/core/normalize.js',
  './js/core/osm.js',
  './js/core/predict.js',
  './js/core/roads.js',
  './js/core/hov.js',
  './js/core/speedcams.js',
  './js/core/address.js',
  './js/core/voice.js',
  './js/core/trace.js',
  './js/core/traffic.js',
  './js/core/tunnel.js',
  './js/core/weather-codes.js',
  './js/core/highway.js',
  './js/core/poi.js',
  './js/core/basemap.js',
  './js/core/gmaps.js',
  './img/f14-jet.svg',
  './js/core/jet.js',
  './data/hw-points.json',
  './js/core/xml.js',
  './js/services/api.js',
  './js/services/demo.js',
  './js/services/edge-worker.js',
  './js/services/planner.js',
];

self.addEventListener('install', (e) => {
  // cache: 'reload'：略過手機的網頁快取，確定拿到這一版的檔案
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && !k.startsWith('f14-data')).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

const SHELL_PATHS = new Set(SHELL.map((u) => new URL(u, self.location).pathname));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith(BASE + 'api/') || url.pathname.startsWith(BASE + 'raw/') || url.pathname === BASE + 'sw.js') return; // 查版本（sw.js）直接走網路，不存快取
  // 程式檔：只用這一版的快取（整包一致）；快取裡沒有才上網拿
  if (SHELL_PATHS.has(url.pathname) && !url.search) {
    e.respondWith(
      caches.open(VERSION).then((c) =>
        c.match(url.pathname === BASE ? './' : e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => (res.ok && c.put(e.request, res.clone()), res))),
      ),
    );
    return;
  }
  // 其他（加油站、停車場資料等）：先用網路，網路失敗才用手機上的快取（存在 f14-data-files，換版本不會被清掉）
  const store = url.pathname.startsWith(BASE + 'data/') ? 'f14-data-files' : VERSION;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(store).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html'))),
  );
});
