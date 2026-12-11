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
import { parseCellKey } from './public/js/core/trace.js';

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
const traces = await new HistoryStore(join(DATA_DIR, 'trace.json')).load(); // 個人行車紀錄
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
setInterval(() => traces.save().catch((e) => console.warn('行車紀錄存檔失敗', e.message)), 300_000).unref();
for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, async () => {
    await Promise.all([history.save(), traces.save()]).catch(() => {});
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
  '/api/trace': async (bbox) => {
    const now = Date.now();
    const cells = [];
    for (const k of traces.data.keys()) {
      const p = parseCellKey(k);
      if (!p || !inBBox(p, bbox)) continue;
      const hist = traces.ahead(k, now, 6, 2);
      if (hist) cells.push({ k, hist });
    }
    return { cells };
  },
  '/api/cameras': async (bbox) => ({ cameras: cameras.filter((c) => inBBox(c, bbox)), total: cameras.length }),
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/trace' && req.method === 'POST') {
      // 手機上傳行車紀錄：[{ k, v, t }]
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1_000_000) return sendJSON(res, 413, { error: 'too large' });
      }
      let n = 0;
      for (const r of JSON.parse(body || '[]')) {
        if (typeof r?.k === 'string' && parseCellKey(r.k) && Number.isFinite(r.v) && Number.isFinite(r.t)) {
          traces.record(r.k, Math.max(1, r.v), r.t); // 停等（0 km/h）也算，記為 1
          n++;
        }
      }
      return sendJSON(res, 200, { saved: n });
    }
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
  console.log(`個人行車紀錄：${traces.size} 個路段格`);
});
