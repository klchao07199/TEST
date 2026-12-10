// 個人行車紀錄：把每次開車的實際車速，依「約 200 公尺一格 + 行車方向」累積。
// 沒有政府偵測器的市區道路，靠這份資料學習「什麼時段常塞」。資料只存在自己的伺服器。
import { pointAtAlong, bearingAtAlong } from './geo.js';
import { taipeiSlot } from './predict.js';

export const CELL_DEG = 0.002; // 約 200 m
const DIRS = 8; // 方向分 8 格（每格 45°）

export function cellKey(lon, lat, bearing) {
  const x = Math.round(lon / CELL_DEG);
  const y = Math.round(lat / CELL_DEG);
  const d = Math.round(((bearing % 360) + 360) % 360 / (360 / DIRS)) % DIRS;
  return `${x}_${y}_${d}`;
}

export function parseCellKey(key) {
  const m = /^(-?\d+)_(-?\d+)_(\d)$/.exec(key);
  if (!m) return null;
  return { lon: Number(m[1]) * CELL_DEG, lat: Number(m[2]) * CELL_DEG, bearing: Number(m[3]) * (360 / DIRS) };
}

/** 收集行車樣本，每格每分鐘取平均後批次上傳 */
export class TraceRecorder {
  constructor() {
    this.buf = new Map(); // key -> { sum, n, t }
  }
  add(lon, lat, bearing, speedKmh, ms = Date.now()) {
    if (!(speedKmh >= 0 && speedKmh < 160) || bearing === null || bearing === undefined) return;
    const k = cellKey(lon, lat, bearing);
    const b = this.buf.get(k) || { sum: 0, n: 0, t: ms };
    b.sum += speedKmh;
    b.n++;
    this.buf.set(k, b);
  }
  /** 取出並清空：[{ k, v, t }] */
  drain() {
    const out = [...this.buf].map(([k, b]) => ({ k, v: Math.round((b.sum / b.n) * 10) / 10, t: b.t }));
    this.buf.clear();
    return out;
  }
  get size() {
    return this.buf.size;
  }
}

/**
 * 沿路線每 100 m 查一次歷史格子，轉成路況計算可用的「比對結果」。
 * cells: Map(key -> hist[現在起每 30 分鐘一格的平均車速])
 */
export function traceMatches(index, cells, step = 100) {
  const out = [];
  if (!cells?.size) return out;
  let last = null;
  for (let a = step / 2; a < index.length; a += step) {
    const p = pointAtAlong(index, a);
    const k = cellKey(p[0], p[1], bearingAtAlong(index, a));
    if (k === last) continue;
    last = k;
    const hist = cells.get(k);
    const now = hist?.find((v) => v > 0);
    if (!now) continue;
    out.push({
      id: `TR:${k}`,
      key: `TR:${k}`,
      cls: 'city',
      road: '個人行車紀錄',
      along: a,
      speed: hist[0] > 0 ? hist[0] : now,
      hist,
      lanes: [],
      historical: true, // 歷史平均：只影響行車時間，不觸發即時塞車警告
    });
  }
  return out;
}

/**
 * 存在手機上的行車紀錄（Cloudflare 版使用）：只記有資料的時段，省空間。
 * 規則同伺服器版：同星期、同 30 分鐘時段，指數移動平均（最多 20 筆權重）。
 * data: { key: { 時段編號: [平均車速, 筆數] } }
 */
export class LocalTraceStore {
  constructor(storage, name = 'f14-trace') {
    this.storage = storage;
    this.name = name;
    try {
      this.data = JSON.parse(storage?.getItem(name) || '{}') || {};
    } catch {
      this.data = {};
    }
  }
  record(key, speed, ms = Date.now()) {
    if (!parseCellKey(key) || !(speed > 0 && speed < 160)) return;
    const { dow, slot, slotsPerDay } = taipeiSlot(ms);
    const i = dow * slotsPerDay + slot;
    const cell = (this.data[key] ||= {});
    const [s, n] = cell[i] || [0, 0];
    const w = Math.min(n + 1, 20);
    cell[i] = [Math.round((n ? s + (speed - s) / w : speed) * 10) / 10, Math.min(n + 1, 65535)];
  }
  /** samples: [{ k, v, t }]（TraceRecorder.drain() 的結果） */
  addSamples(samples) {
    for (const r of samples) if (typeof r?.k === 'string' && Number.isFinite(r.v) && Number.isFinite(r.t)) this.record(r.k, Math.max(1, r.v), r.t);
    this.save();
  }
  save() {
    try {
      this.storage?.setItem(this.name, JSON.stringify(this.data));
    } catch {
      /* 手機空間不足：略過 */
    }
  }
  /** 範圍內各格「從現在起 count 個時段」的歷史車速 → Map(key -> hist) */
  query(bbox, ms = Date.now(), count = 6, minSamples = 2) {
    const [minX, minY, maxX, maxY] = bbox;
    const { dow, slot, slotsPerDay } = taipeiSlot(ms);
    const total = 7 * slotsPerDay;
    const start = dow * slotsPerDay + slot;
    const out = new Map();
    for (const [k, cell] of Object.entries(this.data)) {
      const p = parseCellKey(k);
      if (!p || p.lon < minX || p.lon > maxX || p.lat < minY || p.lat > maxY) continue;
      const hist = [];
      for (let j = 0; j < count; j++) {
        const c = cell[(start + j) % total];
        hist.push(c && c[1] >= minSamples ? Math.round(c[0]) : null);
      }
      if (hist.some((x) => x !== null)) out.set(k, hist);
    }
    return out;
  }
  get size() {
    return Object.keys(this.data).length;
  }
}
