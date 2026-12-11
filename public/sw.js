// F14 App 外殼快取：程式檔案存在手機上，開啟更快、網路不穩時也能打開。
// 路況、路線、天氣等即時資料一律走網路，不快取。
const VERSION = 'f14-v45';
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
  './data/hw-points.json',
  './js/core/xml.js',
  './js/services/api.js',
  './js/services/demo.js',
  './js/services/edge-worker.js',
  './js/services/planner.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && !k.startsWith('f14-data')).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith(BASE + 'api/') || url.pathname.startsWith(BASE + 'raw/') || url.pathname === BASE + 'sw.js') return; // 查版本（sw.js）直接走網路，不存快取
  // 先用網路（拿到最新版），網路失敗才用手機上的快取
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html'))),
  );
});
