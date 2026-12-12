// F14 導航後端（Node 18+，不需安裝套件）
//   - 提供手機網頁
//   - 代理國道即時資料：VD 各車道車速、ETC 門架旅行時間、CCTV、事件
//     預設來源：高速公路局交通資料庫（免金鑰）；設定 TDX 金鑰則改用 TDX
//   - 每分鐘記錄歷史路況（同星期、同時段平均車速）
//   - 讀取 data/ 內的測速照相開放資料
import http from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inBBox } from './public/js/core/normalize.js';
import { loadCameraFiles, parseCSV, normalizeCameraRecords } from './lib/cameras.js';
import { MOI_CAMERA_CSV } from './public/js/core/speedcams.js';
import { createSource } from './lib/sources.js';
import { HistoryStore, linkAvg } from './lib/history.js';
import { overpassQuery, parseOverpass } from './public/js/core/osm.js';

const OVERPASS = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
// 隧道與測速位置很少變動：查到就存檔（data/osm-cache.json），7 天內不重查；
// 查詢服務暫時連不上時，沿用舊資料。
const OSM_FILE = join(fileURLToPath(new URL('.', import.meta.url)), 'data', 'osm-cache.json');
const osmCache = new Map(Object.entries(JSON.parse(await readFile(OSM_FILE, 'utf8').catch(() => '{}'))));
async function osmFeatures(bbox) {
  const key = bbox.map((v) => v.toFixed(2)).join(',');
  const c = osmCache.get(key);
  if (c && Date.now() - c.t < 7 * 86400_000) return c.data;
  try {
    const r = await fetch(OVERPASS, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(overpassQuery(bbox)),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'f14-navigation' },
      signal: AbortSignal.timeout(70_000),
    });
    if (!r.ok) throw new Error(`Overpass ${r.status}`);
    const data = parseOverpass(await r.json());
    if (osmCache.size > 500) osmCache.delete(osmCache.keys().next().value);
    osmCache.set(key, { t: Date.now(), data });
    await writeFile(OSM_FILE, JSON.stringify(Object.fromEntries(osmCache))).catch(() => {});
    return data;
  } catch (e) {
    if (c) return c.data;
    throw e;
  }
}

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, 'public');
const DATA_DIR = join(HERE, 'data');
const PORT = Number(process.env.PORT) || 8080;
const RECORD = process.env.RECORD_HISTORY !== '0';

const source = createSource();
const history = await new HistoryStore(join(DATA_DIR, 'history.json')).load();
const health = { vd: null, etag: null, cctv: null, lastError: '' };

// ---------------------------------------------------------------- 測速照相
let cameras = [];
async function reloadCameras() {
  try {
    cameras = await loadCameraFiles(DATA_DIR);
    // 沒有放本機檔案 → 直接下載警政署開放資料
    if (!cameras.length) {
      const r = await fetch(MOI_CAMERA_CSV, { signal: AbortSignal.timeout(60_000) });
      if (r.ok) cameras = normalizeCameraRecords(parseCSV(await r.text()));
    }
  } catch (e) {
    console.warn('測速資料讀取失敗：', e.message);
  }
}
await reloadCameras();
setInterval(reloadCameras, 6 * 3600_000).unref();

// ---------------------------------------------------------------- 資料存取（記錄健康狀態）
async function track(name, fn) {
  try {
    const v = await fn();
    health[name] = { ok: true, count: v.length, at: new Date().toISOString() };
    return v;
  } catch (e) {
    health[name] = { ok: false, error: String(e.message || e), at: new Date().toISOString() };
    health.lastError = health[name].error;
    throw e;
  }
}
const getVDs = () => track('vd', () => source.vds());
const getETag = () => track('etag', () => source.etag());
const getCCTV = () => track('cctv', () => source.cctv());

// ---------------------------------------------------------------- 歷史路況記錄
async function recordTick() {
  try {
    const vds = await getVDs();
    const now = Date.now();
    for (const vd of vds) vd.links.forEach((l, i) => history.record(HistoryStore.key(vd.id, i), linkAvg(l.lanes), now));
  } catch (e) {
    console.warn(`[${new Date().toLocaleTimeString('zh-TW')}] 路況更新失敗：${e.message}`);
  }
}
if (RECORD) {
  recordTick();
  setInterval(recordTick, 60_000).unref();
  setInterval(() => history.save().catch((e) => console.warn('歷史資料存檔失敗', e.message)), 600_000).unref();
}
for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, async () => {
    await history.save().catch(() => {});
    process.exit(0);
  });

// ---------------------------------------------------------------- HTTP
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};
const sendJSON = (res, code, obj) => {
  res.writeHead(code, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const parseBBox = (q) => {
  const b = (q || '').split(',').map(Number);
  return b.length === 4 && b.every(Number.isFinite) ? b : null;
};

// Google 地圖分享短網址 → 跳轉後的完整網址（只讀跳轉位置，不讀 Google 頁面、不儲存）
const GMAPS_SHORT = /^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i;
async function resolveGmaps(u) {
  if (!GMAPS_SHORT.test(u)) return [400, { error: '只接受 Google 地圖分享連結' }];
  try {
    for (let i = 0; i < 3; i++) {
      const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      const loc = r.headers.get('location');
      if (!loc) return [502, { error: `短網址沒有跳轉（${r.status}）` }];
      u = new URL(loc, u).href;
      if (!GMAPS_SHORT.test(u)) return [200, { url: u }];
    }
    return [502, { error: '跳轉太多次' }];
  } catch (e) {
    return [502, { error: String(e.message || e) }];
  }
}

// 地址搜尋備援（與 _worker.js 的 geo 相同）：只轉送固定三個免費服務，不儲存
const GEO = { nominatim: 'https://nominatim.openstreetmap.org/search', reverse: 'https://nominatim.openstreetmap.org/reverse', photon: 'https://photon.komoot.io/api/' };
async function geoProxy(sp) {
  const base = GEO[sp.get('src')];
  if (!base) return [400, { error: 'src=nominatim|reverse|photon' }];
  const q = new URLSearchParams(sp);
  q.delete('src');
  try {
    const r = await fetch(`${base}?${q}`, { headers: { 'user-agent': 'F14-navigation/1.0 (+https://f14-1vl.pages.dev)', 'accept-language': 'zh-TW' }, signal: AbortSignal.timeout(10000) });
    const text = await r.text();
    try {
      return [r.status, JSON.parse(text)];
    } catch {
      return [502, { error: `上游回應 ${r.status}` }];
    }
  } catch (e) {
    return [502, { error: String(e.message || e) }];
  }
}

// 路線規劃備援（與 _worker.js 的 route 相同）：只轉送固定格式到兩台免費路線伺服器，不儲存
const ROUTE_PATH = /^\/route\/v1\/driving\/[0-9.,;-]{7,3000}\?[A-Za-z0-9_=&.,;-]{0,3000}$/;
const ROUTERS = ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car'];
async function routeProxy(sp) {
  const path = sp.get('p') || '';
  if (!ROUTE_PATH.test(path)) return [400, { error: '路線查詢格式不對' }];
  let last = '';
  for (const [i, base] of ROUTERS.entries()) {
    try {
      const r = await fetch(base + path, { headers: { 'user-agent': 'F14-navigation/1.0 (+https://f14-1vl.pages.dev)' }, signal: AbortSignal.timeout(i ? 8000 : 5000) });
      const j = JSON.parse(await r.text());
      if (j.code === 'Ok' || j.code === 'NoRoute' || i === ROUTERS.length - 1) return [r.status, j];
      last = j.code;
    } catch (e) {
      last = String(e.message || e);
    }
  }
  return [502, { error: last }];
}

// 與 public/js/core/address.js 的 addrQuery 相同（測試會比對）
function addrQuery(county, dist, street) {
  const area = dist
    ? `area["name"="${county}"]["admin_level"="4"]->.c;area["name"="${dist}"]["admin_level"="7"](area.c)->.a;`
    : `area["name"="${county}"]["admin_level"="4"]->.a;`;
  return `[out:json][timeout:20];${area}nwr(area.a)["addr:street"="${street}"]["addr:housenumber"];out center tags 400;`;
}
const ADDR_PART = /^[\u4e00-\u9fff0-9]{1,24}$/;
/** 某鄉鎮區某條路已登錄的門牌（與 _worker.js 的 /api/addr 相同；不儲存） */
async function addrProxy(sp) {
  const county = sp.get('county') || '';
  const dist = sp.get('dist') || '';
  const street = sp.get('street') || '';
  if (!ADDR_PART.test(county) || !ADDR_PART.test(street) || (dist && !ADDR_PART.test(dist))) return [400, { error: 'county、street（中文、數字）' }];
  try {
    const r = await fetch(OVERPASS, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(addrQuery(county, dist || null, street)),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'f14-navigation' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`Overpass ${r.status}`);
    const j = await r.json();
    return [200, { pts: (j.elements || []).map((e) => ({ hn: e.tags?.['addr:housenumber'], lon: e.lon ?? e.center?.lon, lat: e.lat ?? e.center?.lat })).filter((p) => p.hn && p.lon) }];
  } catch (e) {
    return [502, { error: String(e.message || e) }];
  }
}

const api = {
  '/api/status': async () => ({
    source: source.name,
    live: Boolean(health.vd?.ok),
    health,
    files: source.status,
    cameras: cameras.length,
    historyLinks: history.size,
  }),
  '/api/vd': async (bbox) => {
    const vds = (await getVDs()).filter((v) => inBBox(v, bbox));
    const now = Date.now();
    return {
      vds: vds.map((v) => ({ ...v, links: v.links.map((l, i) => ({ ...l, hist: history.ahead(HistoryStore.key(v.id, i), now) })) })),
      time: new Date().toISOString(),
    };
  },
  '/api/etag': async (bbox) => ({
    segments: (await getETag()).filter((s) => inBBox({ lon: s.from[0], lat: s.from[1] }, bbox) || inBBox({ lon: s.to[0], lat: s.to[1] }, bbox)),
  }),
  '/api/cctv': async (bbox) => ({ cctv: (await getCCTV()).filter((c) => inBBox(c, bbox)) }),
  '/api/notices': async (bbox) => ({ notices: (await source.notices().catch(() => [])).filter((v) => inBBox(v, bbox)) }),
  '/api/incidents': async (bbox) => ({ incidents: (await source.incidents().catch(() => [])).filter((v) => inBBox(v, bbox)) }),
  '/api/osm': async (bbox) => osmFeatures(bbox),
  '/api/cameras': async (bbox) => ({ cameras: cameras.filter((c) => inBBox(c, bbox)), total: cameras.length }),
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/geo') return sendJSON(res, ...(await geoProxy(url.searchParams)));
    if (url.pathname === '/api/addr') return sendJSON(res, ...(await addrProxy(url.searchParams)));
    if (url.pathname === '/api/route') return sendJSON(res, ...(await routeProxy(url.searchParams)));
    if (url.pathname === '/api/gmaps') return sendJSON(res, ...(await resolveGmaps(url.searchParams.get('u') || '')));
    const handler = api[url.pathname];
    if (handler) {
      if (url.pathname === '/api/status') return sendJSON(res, 200, await handler());
      const bbox = parseBBox(url.searchParams.get('bbox'));
      if (!bbox) return sendJSON(res, 400, { error: 'bbox=minLon,minLat,maxLon,maxLat' });
      return sendJSON(res, 200, await handler(bbox));
    }
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (!p || p.endsWith('/')) p += 'index.html';
    const file = join(ROOT, p);
    if (!file.startsWith(ROOT)) return sendJSON(res, 403, { error: 'forbidden' });
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return sendJSON(res, 404, { error: 'not found' });
    const headers = { 'content-type': MIME[extname(file)] || 'application/octet-stream' };
    // App 外殼（sw.js、網頁、程式）不讓瀏覽器長期快取，更新後手機才拿得到新版
    if (/\.(html|js|webmanifest|css)$/.test(file)) headers['cache-control'] = 'no-cache';
    res.writeHead(200, headers);
    res.end(await readFile(file));
  } catch (e) {
    sendJSON(res, 502, { error: String(e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log(`F14 導航已啟動：http://localhost:${PORT}`);
  console.log(`路況來源：${source.name}`);
  console.log(`測速照相（政府開放資料）：${cameras.length} 筆${cameras.length ? '' : '，將改用 OpenStreetMap 資料'}`);
  console.log(`歷史路況：${RECORD ? `記錄中（已有 ${history.size} 個偵測器方向）` : '未啟用'}`);
  console.log('個人行車紀錄、目的地、我的最愛：只存在使用者手機，伺服器不收');
});
