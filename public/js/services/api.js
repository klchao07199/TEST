// 外部服務：路徑規劃、地點搜尋、天氣、OSM 隧道/測速照相、TDX 即時車流（經後端）
import { normalizeQuery, toTai, parseTwAddress, labelFromNominatim, labelFromPhoton, addressText, houseNo, locateHouse, inDistrict, addrQuery } from '../core/address.js';
import { parseCSV, normalizeCameraRecords } from '../core/speedcams.js';
import { CONFIG } from '../config.js';
import { describeWeather } from '../core/weather-codes.js';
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
export async function fetchRoutes(points, { alternatives = 3, bearings = null } = {}) {
  const coords = points.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(';');
  const alt = points.length === 2 ? alternatives : false;
  // bearings：指定經過點的行車方向（國道經過點用，才不會對到高架橋下的平面道路或對向車道）
  const brg = bearings?.some(Number.isFinite) ? `&bearings=${bearings.map((b) => (Number.isFinite(b) ? `${Math.round((b + 360) % 360)},45` : '')).join(';')}` : '';
  const path =
    `/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true` +
    `&annotations=duration,distance&alternatives=${alt}${brg}`;
  // OSRM 找不到路時回 400 + {code:'NoRoute'}：也要讀內容，才分得出「沒有路」和「伺服器壞了」
  const ask = async (url, timeout) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      const j = await r.json().catch(() => ({}));
      if (j.code === 'Ok') return j.routes;
      throw Object.assign(new Error(`路徑規劃失敗：${j.message || j.code || r.status}`), { final: j.code === 'NoRoute', status: r.status });
    } finally {
      clearTimeout(timer);
    }
  };
  // 三條路互相補位，誰先成功用誰：
  //   1. 直接問 OSRM 公開伺服器
  //   2. 3 秒沒回應（或失敗）→ 同時直接問 FOSSGIS 備援伺服器（同樣免費、同樣格式）
  //   3. 6 秒還沒結果（或前兩條都失敗）→ 再經由本網站轉送（/api/route，不儲存）。
  //      手機網路一時卡住、某台伺服器連不上時，走網站本身這條連線通常還是通的
  // 三條都失敗才算失敗，錯誤訊息用中文
  return new Promise((resolve, reject) => {
    let done = false;
    let fails = 0;
    let errs = [];
    const started = new Set();
    const ok = (r) => !done && ((done = true), resolve(r));
    const bad = (e) => {
      if (done) return;
      errs.push(e);
      fails++;
      if (fails >= 3) return reject(routeError(errs));
      if (!started.has('backup')) start('backup');
      else if (fails >= 2 || !started.has('proxy')) start('proxy');
    };
    const start = (k) => {
      if (started.has(k) || done) return;
      started.add(k);
      if (k === 'osrm') ask(CONFIG.osrmUrl + path, 10000).then(ok, bad);
      if (k === 'backup') ask(CONFIG.osrmBackupUrl + path, 10000).then(ok, bad);
      if (k === 'proxy') ask(`api/route?p=${encodeURIComponent(path)}`, 16000).then(ok, bad);
    };
    start('osrm');
    setTimeout(() => start('backup'), 3000);
    setTimeout(() => start('proxy'), 6000);
  });
}

/** 路線查詢全部失敗時，給使用者看得懂的中文原因 */
function routeError(errs) {
  const noRoute = errs.find((e) => e.final);
  if (noRoute) return Object.assign(new Error('這兩點之間找不到可以開車到達的路線'), { final: true });
  const busy = errs.some((e) => e.status === 429);
  return new Error(busy ? '路線伺服器目前太忙，請過幾秒再按一次「規劃路線」' : '路線伺服器沒有回應（手機網路可能不穩），請再按一次「規劃路線」');
}

// ---------- 地點搜尋 ----------
// 1. 台灣門牌地址：拆成 縣市／區／路段／門牌 用 Nominatim 分欄位查（整串中文丟進去常查不到）
//    門牌查不到 → 先帶到那條路（標示「門牌查不到」，可再用地圖選點微調）
// 2. 地標、店名（中友百貨、逢甲夜市）：Photon（OpenStreetMap 資料，中文店名找得比 Nominatim 準）
// 3. 都沒有 → Nominatim 一般搜尋
// 手機直連查詢服務失敗過（iCloud 私密轉送、電信網路被限流）→ 10 分鐘內直接走本站備援，不再白等
let directBadUntil = 0;
async function geoJSON(src, base, params, opt = {}) {
  const qs = params instanceof URLSearchParams ? params : new URLSearchParams(params);
  const p = new URLSearchParams(qs);
  p.set('src', src);
  const viaProxy = () => getJSON(`api/geo?${p}`, { ...opt, timeout: 12000 });
  // 直連剛失敗過：先走備援；備援也失敗再試一次直連（兩條路互相補位，不會一條壞了就報錯）
  if (Date.now() < directBadUntil)
    return viaProxy().catch(() =>
      getJSON(`${base}?${qs}`, { ...opt, timeout: 8000 }).then((j) => {
        directBadUntil = 0;
        return j;
      }),
    );
  // 先直連；2.5 秒沒回應就同時走備援，誰先成功用誰（不會再等 15 秒逾時才換）
  return new Promise((resolve, reject) => {
    let done = false;
    let fails = 0;
    let proxyStarted = false;
    const ok = (j) => !done && ((done = true), resolve(j));
    const bad = (e) => {
      if (done) return;
      if (++fails >= 2 && proxyStarted) {
        // 兩條都失敗：1 秒後走備援再試最後一次
        return setTimeout(() => viaProxy().then(ok, reject), 1000);
      }
      if (!proxyStarted) startProxy();
    };
    const startProxy = () => {
      if (proxyStarted || done) return;
      proxyStarted = true;
      viaProxy().then(ok, bad);
    };
    getJSON(`${base}?${qs}`, { ...opt, timeout: 8000 }).then(ok, (e) => {
      directBadUntil = Date.now() + 10 * 60_000;
      bad(e);
    });
    setTimeout(startProxy, 2500);
  });
}
const NOMI_GAP_MS = 1100; // Nominatim 規定每秒最多 1 次
let lastNomi = 0;
async function nominatim(params) {
  const wait = lastNomi + NOMI_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNomi = Date.now();
  // 沒寫縣市時 city 是 undefined：不能送出「city=undefined」（會一筆都找不到）
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  const u = new URLSearchParams({ format: 'jsonv2', limit: '6', 'accept-language': 'zh-TW', countrycodes: 'tw', addressdetails: '1', ...clean });
  return geoJSON('nominatim', `${CONFIG.nominatimUrl}/search`, u);
}
const fromNomi = (r, extra = {}) => ({ ...labelFromNominatim(r), lon: Number(r.lon), lat: Number(r.lat), ...extra });

/**
 * 某鄉鎮區某條路上已登錄的門牌（OpenStreetMap Overpass）。
 * 手機先直連 Overpass；2 秒沒回應同時走 F14 後端；最多等 6 秒，等不到就放棄（改帶到那條路）
 */
async function houseNumbers(county, dist, street) {
  const toPts = (j) => (j.elements || []).map((e) => ({ hn: e.tags?.['addr:housenumber'], lon: e.lon ?? e.center?.lon, lat: e.lat ?? e.center?.lat })).filter((p) => p.hn && p.lon);
  const direct = () =>
    getJSON(CONFIG.overpassUrl, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(addrQuery(county, dist, street)),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      timeout: 9000,
    }).then(toPts);
  const proxy = () => getJSON(`api/addr?${new URLSearchParams({ county, dist, street })}`, { timeout: 7000 }).then((j) => j.pts || []);
  const later = new Promise((r) => setTimeout(r, 2000)).then(proxy);
  const cap = new Promise((_, rej) => setTimeout(() => rej(new Error('門牌資料逾時')), 6000));
  return Promise.race([Promise.any([direct(), later]), cap]);
}

async function geocodeAddress(a, near) {
  const city = a.county || a.dist; // OpenStreetMap 的「城市」是縣市；沒寫縣市就用區
  const road = a.lane ? `${a.road}${a.lane}巷` : a.road;
  const street = `${road}${a.alley ? `${a.alley}弄` : ''}`;
  const sameRoad = (r) => toTai(r.address?.road || '').startsWith(toTai(a.road));
  if (a.no) {
    const want = houseNo(a.no);
    // 門牌推算資料跟第一次查詢同時抓，查不到門牌時不用再多等
    const nums = a.county && a.dist ? houseNumbers(toTai(a.county), toTai(a.dist), street) : null;
    nums?.catch(() => {});
    const j = await nominatim({ street: `${a.no} ${road}`, city, limit: '20' });
    // 門牌號碼要一樣（1 號不能給 18之1 號）、鄉鎮區要一樣（羅東鎮不能給冬山鄉）、路名要一樣
    const hit = j
      .filter((r) => sameRoad(r) && inDistrict(r, a.dist) && houseNo(r.address?.house_number)?.n === want.n)
      .sort((x, y) => (houseNo(x.address.house_number).sub ? 1 : 0) - (houseNo(y.address.house_number).sub ? 1 : 0));
    if (hit.length) {
      // 沒寫縣市：全台同名路同門牌可能好幾個，離你最近的排第一
      const d = (r) => (near ? (Number(r.lon) - near[0]) ** 2 + (Number(r.lat) - near[1]) ** 2 : 0);
      if (!city) hit.sort((x, y) => d(x) - d(y));
      return hit.map((r) => fromNomi(r));
    }
    // 地圖資料沒有這個門牌：用同一鄉鎮區、同一條路已登錄的門牌推算位置
    if (nums) {
      try {
        const loc = locateHouse(await nums, a.no);
        if (loc) {
          return [{
            name: addressText({ ...a, county: toTai(a.county), dist: toTai(a.dist) }),
            detail: loc.exact ? '' : `地圖資料沒有 ${a.no} 號，依附近 ${loc.from.map((h) => h.replace(/號$/, '')).join('、')} 號推算的位置`,
            lon: loc.lon,
            lat: loc.lat,
            approx: !loc.exact,
            inferred: !loc.exact,
          }];
        }
      } catch {
        /* Overpass 忙碌：退回找那條路 */
      }
    }
  }
  // 門牌查不到：先找那條路，一定要在你寫的鄉鎮區裡
  let j = (await nominatim({ street: a.road, city })).filter(sameRoad);
  if (a.dist) {
    const inD = j.filter((r) => inDistrict(r, a.dist));
    j = inD.length ? inD : (await nominatim({ street: a.road, city: a.dist })).filter((r) => sameRoad(r) && inDistrict(r, a.dist));
  }
  return j.map((r) => fromNomi(r, { approx: !!a.no, detail: a.no ? `找不到 ${a.no} 號的位置，先帶到 ${a.road}，可用地圖選點微調` : labelFromNominatim(r).detail }));
}

async function geocodePlace(q, near) {
  const u = new URLSearchParams({ q, limit: '8', bbox: '119.3,21.8,122.1,25.4' });
  if (near) {
    u.set('lon', String(near[0]));
    u.set('lat', String(near[1]));
  }
  const j = await geoJSON('photon', CONFIG.photonUrl, u, { timeout: 10000 });
  return (j.features || [])
    .filter((f) => !f.properties?.countrycode || f.properties.countrycode === 'TW')
    .map((f) => ({ ...labelFromPhoton(f), lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
}

/** 去掉同名、位置幾乎一樣的重複結果 */
function dedupe(list) {
  const out = [];
  for (const r of list) {
    if (out.some((o) => o.name === r.name && Math.abs(o.lat - r.lat) < 0.002 && Math.abs(o.lon - r.lon) < 0.002)) continue;
    out.push(r);
  }
  return out.slice(0, 8);
}

export async function geocode(q, near) {
  const m = q.trim().match(/^(-?\d+(\.\d+)?)\s*[, ]\s*(-?\d+(\.\d+)?)$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[3]);
    const [lat, lon] = Math.abs(a) > 90 ? [b, a] : [a, b]; // 接受「緯度,經度」或「經度,緯度」
    return [{ name: `座標 ${lat}, ${lon}`, lon, lat }];
  }
  const nq = normalizeQuery(q);
  const addr = parseTwAddress(nq);
  const errors = [];
  let answered = 0; // 有回應（就算是空的）的查詢次數
  const tryIt = async (fn) => {
    try {
      const r = await fn();
      answered++;
      return r;
    } catch (e) {
      errors.push(e);
      return [];
    }
  };
  let res = [];
  if (addr) res = await tryIt(() => geocodeAddress(addr, near));
  if (!res.length || res.every((r) => r.approx && !r.inferred)) res = res.concat(await tryIt(() => geocodePlace(nq, near)));
  if (!res.length) {
    res = await tryIt(async () => {
      const p = { q: toTai(nq) };
      if (near) p.viewbox = `${near[0] - 1},${near[1] + 1},${near[0] + 1},${near[1] - 1}`;
      return (await nominatim(p)).map((r) => fromNomi(r));
    });
  }
  if (!res.length && errors.length && !answered) throw errors[0]; // 全部連線失敗才報錯；有服務回應但查不到 → 回傳空陣列（顯示「找不到」）
  return dedupe(res);
}

/** 座標 → 地址或地名（地圖選點後顯示用；查不到回傳 null） */
export async function reverseGeocode([lon, lat]) {
  try {
    const j = await geoJSON('reverse', `${CONFIG.nominatimUrl}/reverse`, { format: 'jsonv2', zoom: '18', 'accept-language': 'zh-TW', lat: lat.toFixed(6), lon: lon.toFixed(6) }, { timeout: 8000 });
    const a = j.address || {};
    // 台灣地址：縣市 + 區 + 路 + 號，或地標名稱
    const road = [a.city || a.county, a.suburb || a.town || a.district, a.road, a.house_number ? `${a.house_number}號` : ''].filter(Boolean).join('');
    return j.name || road || j.display_name || null;
  } catch {
    return null;
  }
}

// ---------- 天氣（Open-Meteo） ----------
/** 取得某點目前天氣，以及 atTime（Date）那個小時的預報 */
export async function fetchWeather([lon, lat], atTime) {
  const url =
    `${CONFIG.weatherUrl}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=temperature_2m,apparent_temperature,weather_code,precipitation,wind_speed_10m,wind_gusts_10m,is_day` +
    `&hourly=temperature_2m,apparent_temperature,weather_code,precipitation_probability,precipitation,wind_speed_10m,wind_gusts_10m,visibility,is_day` +
    `&timezone=Asia%2FTaipei&forecast_days=2`;
  let j;
  try {
    j = await getJSON(url);
  } catch {
    await new Promise((r) => setTimeout(r, 2000)); // 行動網路不穩：重試一次
    j = await getJSON(url);
  }
  const h = j.hourly || {};
  // hourly.time 為台北當地時間字串 "YYYY-MM-DDTHH:00"
  const hourIndex = (date) => {
    const tp = new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 13) + ':00';
    const i = (h.time || []).indexOf(tp);
    return i < 0 ? 0 : i;
  };
  const hourly = (i) => ({
    temp: Math.round(h.temperature_2m?.[i]),
    feels: Math.round(h.apparent_temperature?.[i]),
    code: h.weather_code?.[i],
    rain: h.precipitation?.[i] ?? 0,
    precipProb: h.precipitation_probability?.[i] ?? null,
    wind: Math.round(h.wind_speed_10m?.[i] ?? 0),
    gust: Math.round(h.wind_gusts_10m?.[i] ?? 0),
    visibility: h.visibility?.[i],
    isDay: h.is_day?.[i],
  });
  // 之後幾小時的最高降雨機率（判斷「快下雨了」）
  const maxProb = (i, n) => Math.max(0, ...(h.precipitation_probability || []).slice(i, i + n).filter(Number.isFinite));
  const c = j.current;
  const ni = hourIndex(new Date());
  const nowW = {
    ...hourly(ni),
    temp: Math.round(c.temperature_2m),
    feels: Math.round(c.apparent_temperature),
    code: c.weather_code,
    rain: c.precipitation ?? 0,
    wind: Math.round(c.wind_speed_10m),
    gust: Math.round(c.wind_gusts_10m ?? 0),
    isDay: c.is_day,
    soonProb: maxProb(ni + 1, 2),
    soonText: '2 小時內',
  };
  const now = { ...nowW, ...describeWeather(nowW.code) };
  now.extra = weatherExtra(now, 'origin');
  let at = null;
  if (atTime && h.time) {
    const i = hourIndex(atTime);
    const w = { ...hourly(i), time: h.time[i], soonProb: maxProb(Math.max(0, i - 1), 3), soonText: '抵達前後' };
    at = { ...w, ...describeWeather(w.code) };
    at.extra = weatherExtra(at, 'dest');
  }
  return { now, at };
}

/**
 * 天氣第四項：依各地情況挑「最該注意的一件事」（出發地、目的地可以不同）。
 * 回傳 { icon, text, warn }；warn = 需要特別注意
 */
export function weatherExtra(w, where = 'origin') {
  const vis = Number.isFinite(w.visibility) ? w.visibility : null;
  const visKm = vis === null ? '' : vis >= 10000 ? '10+ km' : `${(vis / 1000).toFixed(1)} km`;
  if (w.code >= 95) return { icon: '⛈️', text: '雷雨：避開山區與易淹水路段', warn: true };
  if ([45, 48].includes(w.code) || (vis !== null && vis < 1000))
    return { icon: '🌫️', text: `起霧，能見度 ${visKm || '低'}：開霧燈、拉大車距`, warn: true };
  if (w.gust >= 50) return { icon: '🌬️', text: `陣風 ${w.gust} km/h：橋梁、隧道出口握穩方向盤`, warn: true };
  if (w.rain >= 10 || [65, 82].includes(w.code)) return { icon: '🌧️', text: '大雨：減速、注意積水與視線', warn: true };
  if (Number.isFinite(w.temp) && w.temp <= 3) return { icon: '🧊', text: '低溫：山區路面可能結冰', warn: true };
  if (Number.isFinite(w.feels) && w.feels >= 35) return { icon: '🥵', text: `體感 ${w.feels}°C：注意車內高溫、補充水分`, warn: true };
  if (!(w.rain > 0) && w.soonProb >= 60) return { icon: '🌂', text: `${w.soonText}可能下雨（${w.soonProb}%）`, warn: true };
  if (w.isDay === 0) return { icon: '🌙', text: where === 'dest' ? '抵達時天已黑，注意行人與路況' : '夜間行車，注意視線', warn: false };
  if (vis !== null && vis < 5000) return { icon: '👁️', text: `能見度 ${visKm}，略差`, warn: false };
  return { icon: '👁️', text: `能見度 ${visKm || '良好'}`, warn: false };
}

// ---------- OSM（Overpass）：隧道、測速照相 ----------
// 先經由本專案伺服器（有快取、避開瀏覽器跨網域限制），失敗才直接查 Overpass
// 隧道、測速資料很少變動：存在手機上 7 天（Cache Storage，容量比 localStorage 大），
// 下次規劃同一區域（或被包含的較小區域）直接用，不必再等 OpenStreetMap
const OSM_CACHE = 'f14-data-osm';
const OSM_KEEP_MS = 7 * 86400_000;
async function osmFromCache(bbox) {
  try {
    const c = await caches.open(OSM_CACHE);
    for (const req of await c.keys()) {
      const m = req.url.match(/osm-cache\/(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\/(\d+)$/);
      if (!m) continue;
      const [a, b, cc, d, t] = m.slice(1).map(Number);
      if (Date.now() - t > OSM_KEEP_MS) {
        c.delete(req);
        continue;
      }
      if (a <= bbox[0] && b <= bbox[1] && cc >= bbox[2] && d >= bbox[3]) return await (await c.match(req)).json();
    }
  } catch {
    /* 不支援 Cache Storage：直接查 */
  }
  return null;
}
async function osmToCache(bbox, data) {
  try {
    const c = await caches.open(OSM_CACHE);
    const keys = await c.keys();
    if (keys.length >= 8) await c.delete(keys[0]); // 最多留 8 個區域
    await c.put(`osm-cache/${bbox.map((v) => v.toFixed(4)).join(',')}/${Date.now()}`, new Response(JSON.stringify(data)));
  } catch {
    /* 存不了就算了 */
  }
}

export async function fetchOsmFeatures(bbox) {
  const cached = await osmFromCache(bbox);
  if (cached) return cached;
  let data;
  try {
    if (await isStatic()) throw new Error('static');
    const j = await getJSON(`api/osm?bbox=${bbox.map((v) => v.toFixed(4)).join(',')}`, { timeout: 15000 });
    data = j.elements ? parseOverpass(j) : j; // Cloudflare 版回傳 Overpass 原始資料
  } catch {
    const j = await getJSON(CONFIG.overpassUrl, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(overpassQuery(bbox)),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      timeout: 15000,
    });
    data = parseOverpass(j);
  }
  osmToCache(bbox, data);
  return data;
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

/** 施工／管制公告、電子看板內容（只當提醒，不改變路線時間） */
export async function fetchNotices(bbox) {
  try {
    if (await isStatic()) return [];
    if (await isEdge()) return await edgeCall('notices', bbox);
    const j = await getJSON(`api/notices?bbox=${bboxParam(bbox)}`, { timeout: 20000 });
    return j.notices || [];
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

/** 個人行車紀錄：只存在這支手機（localStorage），不會上傳到網站或任何伺服器 */
export async function fetchTrace(bbox) {
  try {
    return traceStore().query(bbox);
  } catch {
    return new Map();
  }
}

/** 個人行車紀錄：存到這支手機（不上傳） */
export function postTrace(samples) {
  if (!samples.length) return;
  try {
    traceStore().addSamples(samples);
  } catch {
    /* 手機空間滿了：略過，不影響導航 */
  }
}

let moiCams = null;
/** 警政署測速點（Cloudflare 版：經 /raw/moi 轉送 CSV，在手機上解析；一次下載全台約 1900 筆） */
async function moiCameras() {
  if (moiCams) return moiCams;
  const r = await fetch('raw/moi/download', { cache: 'default' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  moiCams = normalizeCameraRecords(parseCSV(await r.text()));
  return moiCams;
}

export async function fetchGovCameras(bbox) {
  try {
    if (await isStatic()) return [];
    if (await isEdge()) {
      const [w, s, e, n] = bbox;
      return (await moiCameras()).filter((c) => c.lon >= w && c.lon <= e && c.lat >= s && c.lat <= n);
    }
    const j = await getJSON(`api/cameras?bbox=${bboxParam(bbox)}`, { timeout: 10000 });
    return j.cameras || [];
  } catch {
    return [];
  }
}

/** Google 地圖分享短網址 → 完整網址（經過 F14 後端讀跳轉位置；不儲存） */
export async function resolveGoogleShort(u) {
  const j = await getJSON(`api/gmaps?u=${encodeURIComponent(u)}`, { timeout: 10000 });
  if (!j?.url) throw new Error(j?.error || '短網址讀不到');
  return j.url;
}
