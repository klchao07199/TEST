// 路況：VD（車輛偵測器）比對路線、塞車路段、提前預警、行車時間修正
import { projectOnRoute, bearingAtAlong, angleDiff, segAt, timeAtAlong } from './geo.js';

export const DEFAULTS = {
  leadSeconds: 600, // 提早 10 分鐘預警
  freewayJamKmh: 40, // 國道低於此速度視為壅塞
  highwayJamKmh: 30, // 省道／快速公路低於此速度視為壅塞
  cityJamKmh: 15, // 市區道路低於此速度視為壅塞
  matchDistFreeway: 45,
  matchDistHighway: 40,
  matchDistCity: 30,
  mergeGap: 1500, // 相鄰壅塞點小於此距離合併為同一路段
  influence: 500, // 單一 VD 代表前後 500 m 路況
  watchSeconds: 1800, // 前方 30 分鐘內的壅塞就先預先計算替代路線
  onsetWindowSec: 300, // 突發壅塞：5 分鐘內…
  onsetDropRatio: 0.35, // …車速下降超過 35%
  onsetMaxKmh: 70, // …且目前車速低於 70 km/h（國道）/ 25 km/h（市區）
  onsetMaxHighwayKmh: 50,
  onsetMaxCityKmh: 25,
  divergeMeters: 40, // 替代路線離開原路線超過 40 m 視為分岔
  denseOccPct: 28, // 占有率（車道被車佔用的時間比例）達此值＝車流密集，常比車速先變化
  denseMaxKmh: 80, // …且車速低於此值（國道）
  denseMaxHighwayKmh: 50, // …（省道快速公路）
};

/** 依道路等級取值：國道 / 省道快速公路 / 市區 */
const byCls = (cls, freeway, highway, city) => (cls === 'freeway' ? freeway : cls === 'highway' ? highway : city);

/** 平均有效車道速度（TDX 無效值為 -99 或 0 ） */
/**
 * 汽車的平均車速：有車種資料時，以各車道「小型車輛數」加權，
 * 只有大貨車、聯結車在跑的車道（通常是外側車道）不拿來代表汽車車速。
 * 沒有車種資料或這一分鐘沒有汽車通過，就用各車道平均。
 */
export function avgLaneSpeed(lanes) {
  const ok = (lanes || []).filter((l) => Number.isFinite(l.speed) && l.speed > 0);
  if (!ok.length) {
    // 所有車道車速都是 0：占有率高 → 車子停在偵測器上（完全塞住），回傳 0；
    // 占有率低 → 這一分鐘根本沒車經過，不是塞車，當作沒有資料
    const occ = avgLaneOcc(lanes);
    return occ !== null && occ >= STOP_OCC_PCT ? 0 : null;
  }
  const withCars = ok.filter((l) => Number.isFinite(l.cars) && l.cars > 0);
  if (withCars.length) {
    const n = withCars.reduce((a, l) => a + l.cars, 0);
    return withCars.reduce((a, l) => a + l.speed * l.cars, 0) / n;
  }
  return ok.reduce((a, l) => a + l.speed, 0) / ok.length;
}

/** 車速 0 時，占有率達到這個百分比才算「車停著」（不是沒車） */
export const STOP_OCC_PCT = 30;

/** 平均有效車道占有率（%），無資料回傳 null */
export function avgLaneOcc(lanes) {
  const v = (lanes || []).map((l) => l.occ).filter((x) => Number.isFinite(x) && x >= 0 && x <= 100);
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

/**
 * 將 VD 比對到路線（考慮距離與行車方向）。
 * vd: { id, lon, lat, cls:'freeway'|'city', road, links:[{ bearing:deg|null, tol:deg, lanes:[{lane,speed,occ}] }] }
 */
export function matchVDsToRoute(index, vds, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const out = [];
  for (const vd of vds || []) {
    const p = [vd.lon, vd.lat];
    const proj = projectOnRoute(index, p);
    const maxD = byCls(vd.cls, o.matchDistFreeway, o.matchDistHighway, o.matchDistCity);
    if (proj.dist > maxD) continue;
    const routeBrg = bearingAtAlong(index, proj.along);
    let link = null;
    let li = -1;
    (vd.links || []).forEach((l, i) => {
      if (link || l.bearing === null || l.bearing === undefined) return;
      if (angleDiff(l.bearing, routeBrg) <= (l.tol ?? 60)) {
        link = l;
        li = i;
      }
    });
    if (!link) continue;
    const speed = avgLaneSpeed(link.lanes);
    if (speed === null) continue;
    out.push({
      id: vd.id,
      key: `${vd.id}#${li}`, // 偵測器 + 方向（與伺服器歷史資料同鍵值）
      cls: vd.cls,
      road: vd.road,
      along: proj.along,
      speed,
      occ: avgLaneOcc(link.lanes),
      lanes: link.lanes,
      hist: link.hist || null,
      loc: vd.loc ?? null,
      time: vd.time,
    });
  }
  return out.sort((a, b) => a.along - b.along);
}

/**
 * 車速歷史：用來偵測「正在形成」的突發壅塞（車速急降），
 * 不必等到車速低於壅塞門檻才預警。
 */
export class SpeedHistory {
  constructor(keepSec = 1200) {
    this.keepSec = keepSec;
    this.map = new Map(); // id -> [{t, speed}]
  }
  record(id, speed, t = Date.now() / 1000) {
    if (!(speed > 0)) return;
    const arr = this.map.get(id) || [];
    if (!arr.length || t - arr[arr.length - 1].t >= 1) arr.push({ t, speed });
    while (arr.length && t - arr[0].t > this.keepSec) arr.shift();
    this.map.set(id, arr);
  }
  samples(id) {
    return this.map.get(id) || [];
  }
  /** windowSec 內的最高車速 */
  peak(id, windowSec, t = Date.now() / 1000) {
    const arr = this.map.get(id) || [];
    let p = null;
    for (const r of arr) if (t - r.t <= windowSec && (p === null || r.speed > p)) p = r.speed;
    return p;
  }
}

/** 標記車速急降的偵測點（m.forming = true, m.drop = 下降比例） */
export function markForming(matches, history, opt = {}, t = Date.now() / 1000) {
  const o = { ...DEFAULTS, ...opt };
  for (const m of matches) {
    if (m.historical) continue;
    const key = m.key ?? m.id;
    const peak = history.peak(key, o.onsetWindowSec, t);
    history.record(key, m.speed, t);
    const maxNow = byCls(m.cls, o.onsetMaxKmh, o.onsetMaxHighwayKmh, o.onsetMaxCityKmh);
    if (peak && peak > 0) {
      const drop = (peak - m.speed) / peak;
      m.drop = drop;
      m.forming = drop >= o.onsetDropRatio && m.speed < maxNow;
    }
    // 占有率高、車速開始下降：車流密集，通常幾分鐘內就會塞（市區偵測器不適用）
    if (!m.forming && m.cls !== 'city' && m.occ !== null && m.occ !== undefined) {
      const maxDense = m.cls === 'freeway' ? o.denseMaxKmh : o.denseMaxHighwayKmh;
      if (m.occ >= o.denseOccPct && m.speed < maxDense) {
        m.forming = true;
        m.dense = true;
      }
    }
  }
  return matches;
}

/**
 * 由比對結果找出壅塞路段。
 * kind: 'jam'（已壅塞）｜'forming'（突發形成中）｜'incident'（事故/施工事件）
 * incidents: [{ along, text, length? }]（已投影到路線上的事件）
 */
export function congestionZones(matches, opt = {}, incidents = []) {
  const o = { ...DEFAULTS, ...opt };
  const pts = [];
  for (const m of matches) {
    if (m.historical) continue; // 個人行車紀錄只用於估算時間
    const thr = byCls(m.cls, o.freewayJamKmh, o.highwayJamKmh, o.cityJamKmh);
    const jam = m.speed < thr;
    if (!jam && !m.forming) continue;
    pts.push({
      start: Math.max(0, m.along - o.influence / 2),
      end: m.along + o.influence / 2,
      speed: m.speed,
      road: m.road,
      cls: m.cls,
      kind: jam ? 'jam' : 'forming',
      dense: !jam && !!m.dense,
    });
  }
  for (const inc of incidents) {
    pts.push({
      start: Math.max(0, inc.along - 200),
      end: inc.along + (inc.length || 500),
      speed: null,
      road: inc.road,
      cls: 'freeway',
      kind: 'incident',
      text: inc.text,
    });
  }
  pts.sort((a, b) => a.start - b.start);
  const rank = { jam: 1, forming: 2, incident: 3 };
  const zones = [];
  for (const p of pts) {
    const z = zones[zones.length - 1];
    if (z && p.start - z.end <= o.mergeGap) {
      z.end = Math.max(z.end, p.end);
      if (p.speed !== null) z.speeds.push(p.speed);
      if (p.road && !z.roads.includes(p.road)) z.roads.push(p.road);
      if (p.text) z.texts.push(p.text);
      if (p.dense) z.dense = true;
      if (rank[p.kind] > rank[z.kind]) z.kind = p.kind;
    } else {
      zones.push({
        start: p.start,
        end: p.end,
        speeds: p.speed !== null ? [p.speed] : [],
        roads: p.road ? [p.road] : [],
        texts: p.text ? [p.text] : [],
        dense: !!p.dense,
        cls: p.cls,
        kind: p.kind,
      });
    }
  }
  return zones.map((z) => ({
    id: `${z.kind}@${Math.round(z.start / 1000)}`,
    start: z.start,
    end: z.end,
    length: z.end - z.start,
    minSpeed: z.speeds.length ? Math.round(Math.min(...z.speeds)) : null,
    avgSpeed: z.speeds.length ? Math.round(z.speeds.reduce((a, b) => a + b, 0) / z.speeds.length) : null,
    roads: z.roads,
    texts: z.texts,
    dense: z.dense,
    cls: z.cls,
    kind: z.kind,
  }));
}

/** 事件（事故、施工）投影到路線上 */
export function matchIncidents(index, incidents, maxDist = 80) {
  const out = [];
  for (const e of incidents || []) {
    const pr = projectOnRoute(index, [e.lon, e.lat]);
    if (pr.dist > maxDist) continue;
    if (e.bearing !== null && e.bearing !== undefined && angleDiff(e.bearing, bearingAtAlong(index, pr.along)) > 90) continue;
    out.push({ along: pr.along, text: e.text, road: e.road, length: e.length });
  }
  return out;
}

/**
 * 施工／管制公告、電子看板 投影到路線上（只當提醒，不加時間）。
 * 同一段文字只留第一個（同一則訊息常常好幾面看板都在播）。
 * 回傳 [{ id, along, text, src, type }]，依沿線距離排序
 */
export function matchNotices(index, notices, maxDist = 60) {
  const out = [];
  const seen = new Set();
  for (const e of notices || []) {
    const pr = projectOnRoute(index, [e.lon, e.lat]);
    if (pr.dist > maxDist) continue;
    if (e.bearing !== null && e.bearing !== undefined && angleDiff(e.bearing, bearingAtAlong(index, pr.along)) > 90) continue;
    const key = String(e.text).replace(/\s+/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: e.id, along: pr.along, text: e.text, src: e.src, type: e.type });
  }
  return out.sort((a, b) => a.along - b.along);
}

/**
 * 替代路線與目前路線的分岔點（=「最後決策點」，通常是交流道出口）。
 * 回傳分岔點在目前路線上的沿線距離；替代路線與原路線完全不重疊則回傳 fromAlong。
 */
export function divergenceAlong(index, altCoords, fromAlong = 0, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  let last = fromAlong;
  let hint;
  for (const p of altCoords) {
    const pr = projectOnRoute(index, p, hint);
    hint = { seg: pr.seg, back: 5, fwd: 400 };
    if (pr.dist > o.divergeMeters) return last;
    if (pr.along >= fromAlong) last = Math.max(last, pr.along);
  }
  return last;
}

/**
 * 依即時車速修正每段行車秒數（只會變慢，不會比導航引擎預估還快）。
 * 回傳新的 segDurations 陣列。
 */
export function trafficAdjustedDurations(index, matches, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const dur = index.segDur.slice();
  for (const m of matches) {
    if (!(m.speed > 0)) continue;
    const ms = m.speed / 3.6;
    const a = segAt(index, m.along - o.influence / 2);
    const b = segAt(index, m.along + o.influence / 2);
    for (let i = a; i <= b && i < dur.length; i++) {
      const len = index.cum[i + 1] - index.cum[i];
      dur[i] = Math.max(dur[i], len / ms);
    }
  }
  return dur;
}

/**
 * 找出前方壅塞路段：目前位置抵達該路段的預估時間 <= horizonSeconds（預設 leadSeconds）。
 * index 須已套用路況修正後的時間。
 */
export function zonesToWarn(index, zones, currentAlong, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const now = timeAtAlong(index, currentAlong);
  const res = [];
  for (const z of zones) {
    if (z.end <= currentAlong) continue;
    const eta = z.start <= currentAlong ? 0 : timeAtAlong(index, z.start) - now;
    const zoneSeconds = timeAtAlong(index, z.end) - timeAtAlong(index, Math.max(z.start, currentAlong));
    if (eta <= (o.horizonSeconds ?? o.leadSeconds)) res.push({ ...z, etaSeconds: eta, distance: Math.max(0, z.start - currentAlong), zoneSeconds });
  }
  return res;
}

/**
 * 預警判斷：以「抵達決策點（分岔交流道）」與「抵達壅塞點」兩者較早者計算。
 * 過了決策點就無法改道，所以必須在抵達決策點前 leadSeconds 提醒。
 */
export function warningState(index, zone, currentAlong, decisionAlong, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const now = timeAtAlong(index, currentAlong);
  const etaZone = Math.max(0, timeAtAlong(index, zone.start) - now);
  const hasDecision = Number.isFinite(decisionAlong) && decisionAlong >= currentAlong;
  const etaDecision = hasDecision ? Math.max(0, timeAtAlong(index, decisionAlong) - now) : null;
  const trigger = Math.min(etaZone, etaDecision ?? Infinity);
  return {
    etaZone,
    etaDecision,
    decisionDistance: hasDecision ? decisionAlong - currentAlong : null,
    shouldWarn: trigger <= o.leadSeconds,
    canStillDivert: hasDecision,
  };
}

/**
 * ETC 門架配對路段比對到路線：起訖門架都要在路線上且順向。
 * segs: [{ id, from:[lon,lat], to:[lon,lat], speed }]
 */
export function matchETagSegments(index, segs, maxDist = 80) {
  const out = [];
  for (const g of segs || []) {
    const a = projectOnRoute(index, g.from);
    if (a.dist > maxDist) continue;
    const b = projectOnRoute(index, g.to);
    if (b.dist > maxDist || b.along <= a.along) continue;
    out.push({ id: g.id, startAlong: a.along, endAlong: b.along, speed: g.speed, travelTime: g.travelTime });
  }
  return out.sort((x, y) => x.startAlong - y.startAlong);
}

/**
 * 車速顏色（使用者指定）：
 *   車速 0 而且持續 2 分鐘以上 深咖啡色；未滿 20 咖啡色；20～39 紅色；40～59 橘色；60 以上綠色
 */
export const SPEED_COLORS = { halt: '#3b1a08', stop: '#8b4513', jam: '#ef4444', slow: '#f97316', free: '#22c55e' };
export const HALT_SEC = 120;
export function speedClass(kmh, stoppedSec = 0) {
  if (!Number.isFinite(kmh)) return null;
  if (kmh < 1 && stoppedSec >= HALT_SEC) return 'halt';
  return kmh < 20 ? 'stop' : kmh < 40 ? 'jam' : kmh < 60 ? 'slow' : 'free';
}

/**
 * 記錄每個偵測器（方向）車速 0 從什麼時候開始：
 * 用偵測器資料本身的時間（沒有才用現在時間）；車速大於 0 就重新計時；5 分鐘沒更新的紀錄丟掉
 */
export class StopTracker {
  constructor() {
    this.map = new Map(); // key -> { since, last }
  }
  update(matches, nowSec = Date.now() / 1000) {
    for (const m of matches || []) {
      if (!m.key || !Number.isFinite(m.speed)) continue;
      const t = Number.isFinite(Date.parse(m.time)) ? Date.parse(m.time) / 1000 : nowSec;
      if (m.speed < 1) {
        const e = this.map.get(m.key);
        if (e) e.last = Math.max(e.last, t);
        else this.map.set(m.key, { since: t, last: t });
      } else this.map.delete(m.key);
    }
    for (const [k, e] of this.map) if (nowSec - e.last > 300) this.map.delete(k);
  }
  /** 這個偵測器已經連續停住幾秒（沒停住回傳 0） */
  stoppedSec(key) {
    const e = this.map.get(key);
    return e ? e.last - e.since : 0;
  }
}

/**
 * 路線上每一段的實測車速（畫在地圖上用）：
 *   ・ETC 區間：整段的平均車速（國道上涵蓋最完整）
 *   ・偵測器（VD）：前後各最多 1 公里，跟鄰近偵測器各分一半；VD 比 ETC 新，重疊時以 VD 為準
 * 相鄰同顏色的段落合併。回傳 [{ start, end, speed, cls }]（沿路線距離，公尺）
 */
export function speedSegments(matches = [], etag = [], length = Infinity) {
  const pieces = [];
  for (const e of etag) {
    if (!(e.speed > 0) || !(e.endAlong > e.startAlong)) continue;
    pieces.push({ start: Math.max(0, e.startAlong), end: Math.min(length, e.endAlong), speed: e.speed, pri: 0 });
  }
  const vds = matches.filter((m) => Number.isFinite(m.speed) && Number.isFinite(m.along)).sort((a, b) => a.along - b.along);
  vds.forEach((m, i) => {
    const prev = vds[i - 1];
    const next = vds[i + 1];
    const back = prev ? Math.min(1000, (m.along - prev.along) / 2) : 1000;
    const fwd = next ? Math.min(1000, (next.along - m.along) / 2) : 1000;
    pieces.push({ start: Math.max(0, m.along - back), end: Math.min(length, m.along + fwd), speed: m.speed, stopped: m.stoppedSec || 0, pri: 1 });
  });
  // 切成不重疊的小段：每個位置取優先度最高（VD）的資料
  const cuts = [...new Set(pieces.flatMap((p) => [p.start, p.end]))].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i];
    const b = cuts[i + 1];
    if (b - a < 1) continue;
    const mid = (a + b) / 2;
    const cover = pieces.filter((p) => p.start <= mid && p.end >= mid).sort((x, y) => y.pri - x.pri)[0];
    if (!cover) continue;
    const cls = speedClass(cover.speed, cover.stopped || 0);
    const last = out[out.length - 1];
    if (last && last.cls === cls && Math.abs(last.end - a) < 1) {
      last.end = b;
      last.speeds.push(cover.speed);
    } else out.push({ start: a, end: b, cls, speeds: [cover.speed] });
  }
  return out.map((s) => ({ start: s.start, end: s.end, cls: s.cls, speed: Math.round(Math.min(...s.speeds)) }));
}
