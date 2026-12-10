// 個人行車紀錄：把每次開車的實際車速，依「約 200 公尺一格 + 行車方向」累積。
// 沒有政府偵測器的市區道路，靠這份資料學習「什麼時段常塞」。資料只存在自己的伺服器。
import { pointAtAlong, bearingAtAlong } from './geo.js';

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
