// 外部服務：路徑規劃、地點搜尋、天氣、OSM 隧道/測速照相、TDX 即時車流（經後端）
import { CONFIG } from '../config.js';
import { describeWeather, drivingHint } from '../core/weather-codes.js';
import { overpassQuery, parseOverpass } from '../core/osm.js';
import { LocalTraceStore } from '../core/trace.js';

// ---------- 執行模式 ----------
// 伺服器版（Node）：路況由伺服器整理好再給手機。
// Cloudflare 版：Cloudflare 只轉送原始檔案，手機自己在背景執行緒解析；行車紀錄存在手機上。
let edge = null; // null = 尚未確認
let statusPromise = null;
let edgeWorker = null;
let edgeSeq = 0;
const edgeWaiting = new Map();
let localTrace = null;

function edgeCall(op, bbox) {
  if (!edgeWorker) {
    edgeWorker = new Worker(new URL('./edge-worker.js', import.meta.url), { type: 'module' });
    edgeWorker.onmessage = (e) => {
      const w = edgeWaiting.get(e.data.id);
      if (!w) return;
      edgeWaiting.delete(e.data.id);
      e.data.ok ? w.resolve(e.data.value) : w.reject(new Error(e.data.error));
    };
  }
  const id = ++edgeSeq;
  return new Promise((resolve, reject) => {
    edgeWaiting.set(id, { resolve, reject });
    edgeWorker.postMessage({ id, op, bbox });
  });
}
async function isEdge() {
  if (edge === null) await fetchStatus();
  return edge === true;
}
async function isStatic() {
  if (edge === null) await fetchStatus();
  return edge === 'static';
}
function traceStore() {
  if (!localTrace) localTrace = new LocalTraceStore(globalThis.localStorage);
  return localTrace;
}

async function getJSON(url, opt = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opt.timeout ?? 15000);
  try {
    const r = await fetch(url, { ...opt, signal: ctl.signal });
    if (!r.ok) throw Object.assign(new Error(`${r.status} ${url.split('?')[0]}`), { status: r.status });
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 路徑規劃（OSRM） ----------
/** points: [[lon,lat], ...] ；回傳 OSRM routes[] */
export async function fetchRoutes(points, { alternatives = 3 } = {}) {
  const coords = points.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(';');
  const alt = points.length === 2 ? alternatives : false;
  const url =
    `${CONFIG.osrmUrl}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true` +
    `&annotations=duration,distance&alternatives=${alt}`;
  const j = await getJSON(url, { timeout: 20000 });
  if (j.code !== 'Ok') throw new Error(`路徑規劃失敗：${j.message || j.code}`);
  return j.routes;
}

// ---------- 地點搜尋（Nominatim） ----------
export async function geocode(q, near) {
  const m = q.trim().match(/^(-?\d+(\.\d+)?)\s*[, ]\s*(-?\d+(\.\d+)?)$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[3]);
    const [lat, lon] = Math.abs(a) > 90 ? [b, a] : [a, b]; // 接受「緯度,經度」或「經度,緯度」
    return [{ name: `座標 ${lat}, ${lon}`, lon, lat }];
  }
  let url = `${CONFIG.nominatimUrl}/search?format=jsonv2&limit=6&accept-language=zh-TW&countrycodes=tw&q=${encodeURIComponent(q)}`;
  if (near) url += `&viewbox=${near[0] - 1},${near[1] + 1},${near[0] + 1},${near[1] - 1}`;
  const j = await getJSON(url);
  return j.map((r) => ({ name: r.display_name, lon: Number(r.lon), lat: Number(r.lat) }));
}

// ---------- 天氣（Open-Meteo） ----------
/** 取得某點目前天氣，以及 atTime（Date）那個小時的預報 */
export async function fetchWeather([lon, lat], atTime) {
  const url =
    `${CONFIG.weatherUrl}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=temperature_2m,apparent_temperature,weather_code,precipitation,wind_speed_10m,relative_humidity_2m` +
    `&hourly=temperature_2m,weather_code,precipitation_probability,wind_speed_10m,visibility` +
    `&timezone=Asia%2FTaipei&forecast_days=2`;
  let j;
  try {
    j = await getJSON(url);
  } catch {
    await new Promise((r) => setTimeout(r, 2000)); // 行動網路不穩：重試一次
    j = await getJSON(url);
  }
  const c = j.current;
  const now = {
    temp: Math.round(c.temperature_2m),
    feels: Math.round(c.apparent_temperature),
    code: c.weather_code,
    rain: c.precipitation,
    wind: Math.round(c.wind_speed_10m),
    humidity: c.relative_humidity_2m,
    ...describeWeather(c.weather_code),
  };
  let at = null;
  if (atTime && j.hourly?.time) {
    // hourly.time 為台北當地時間字串 "YYYY-MM-DDTHH:00"
    const tp = new Date(atTime.getTime() + 8 * 3600_000).toISOString().slice(0, 13) + ':00';
    let i = j.hourly.time.indexOf(tp);
    if (i < 0) i = 0;
    const h = j.hourly;
    at = {
      time: h.time[i],
      temp: Math.round(h.temperature_2m[i]),
      code: h.weather_code[i],
      precipProb: h.precipitation_probability?.[i] ?? 0,
      wind: Math.round(h.wind_speed_10m?.[i] ?? 0),
      visibility: h.visibility?.[i],
      ...describeWeather(h.weather_code[i]),
    };
    at.hints = drivingHint({ code: at.code, precipProb: at.precipProb, windKmh: at.wind, visibilityM: at.visibility });
  }
  now.hints = drivingHint({ code: now.code, precipProb: 0, windKmh: now.wind });
  return { now, at };
}

// ---------- OSM（Overpass）：隧道、測速照相 ----------
// 先經由本專案伺服器（有快取、避開瀏覽器跨網域限制），失敗才直接查 Overpass
export async function fetchOsmFeatures(bbox) {
  try {
    if (await isStatic()) throw new Error('static');
    const j = await getJSON(`api/osm?bbox=${bbox.map((v) => v.toFixed(4)).join(',')}`, { timeout: 40000 });
    return j.elements ? parseOverpass(j) : j; // Cloudflare 版回傳 Overpass 原始資料
  } catch {
    const j = await getJSON(CONFIG.overpassUrl, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(overpassQuery(bbox)),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      timeout: 30000,
    });
    return parseOverpass(j);
  }
}

// ---------- 後端：國道即時車流、ETC、CCTV、事件、政府測速資料 ----------
export function fetchStatus() {
  // Cloudflare 版確認一次就好；伺服器版每次都重新讀取健康狀態
  if (!statusPromise || edge === false) {
    statusPromise = getJSON('api/status', { timeout: 8000 })
      .then((st) => {
        edge = Boolean(st.edge);
        return st;
      })
      .catch((e) => {
        if (e.status === 404 || e.status === 405) {
          // 純網頁空間（GitHub Pages）：沒有後端，行車紀錄存手機、不提供即時路況
          edge = 'static';
          return { static: true, live: false, cameras: 0 };
        }
        statusPromise = null;
        return { live: false, cameras: 0, offline: true };
      });
  }
  return statusPromise.then((st) => (st.edge === true ? { ...st, live: true } : st));
}

const bboxParam = (b) => b.map((v) => v.toFixed(5)).join(',');

export async function fetchVDs(bbox) {
  if (await isStatic()) throw new Error('網頁版無即時路況');
  if (await isEdge()) return edgeCall('vd', bbox);
  const j = await getJSON(`${CONFIG.vdApi}?bbox=${bboxParam(bbox)}`, { timeout: 20000 });
  return j.vds || [];
}

export async function fetchETag(bbox) {
  try {
    if (await isStatic()) return [];
    if (await isEdge()) return await edgeCall('etag', bbox);
    const j = await getJSON(`api/etag?bbox=${bboxParam(bbox)}`, { timeout: 20000 });
    return j.segments || [];
  } catch {
    return [];
  }
}

export async function fetchCCTV(bbox) {
  try {
    if (await isStatic()) return [];
    if (await isEdge()) return await edgeCall('cctv', bbox);
    const j = await getJSON(`api/cctv?bbox=${bboxParam(bbox)}`, { timeout: 20000 });
    return j.cctv || [];
  } catch {
    return [];
  }
}

export async function fetchIncidents(bbox) {
  try {
    if ((await isEdge()) || (await isStatic())) return []; // 事件資料需 TDX 金鑰，Cloudflare 版不提供
    const j = await getJSON(`api/incidents?bbox=${bboxParam(bbox)}`, { timeout: 15000 });
    return j.incidents || [];
  } catch {
    return [];
  }
}

/** 個人行車紀錄：讀取路線範圍內的歷史格子 → Map(key -> hist) */
export async function fetchTrace(bbox) {
  try {
    if ((await isEdge()) || (await isStatic())) return traceStore().query(bbox);
    const j = await getJSON(`api/trace?bbox=${bboxParam(bbox)}`, { timeout: 15000 });
    return new Map((j.cells || []).map((c) => [c.k, c.hist]));
  } catch {
    return new Map();
  }
}

/** 個人行車紀錄：上傳（失敗就丟掉，不影響導航） */
export function postTrace(samples) {
  if (!samples.length) return;
  if (edge === true || edge === 'static') return traceStore().addSamples(samples);
  fetch('api/trace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(samples), keepalive: true }).catch(() => {});
}

export async function fetchGovCameras(bbox) {
  try {
    if ((await isEdge()) || (await isStatic())) return []; // 測速改用 OpenStreetMap 資料
    const j = await getJSON(`api/cameras?bbox=${bboxParam(bbox)}`, { timeout: 10000 });
    return j.cameras || [];
  } catch {
    return [];
  }
}
