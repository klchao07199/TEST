// 幾何工具：座標一律為 [lon, lat]（與 GeoJSON / OSRM 相同）

const R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

export function haversine(a, b) {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** 方位角（0 = 北，順時針，度） */
export function bearing(a, b) {
  const φ1 = toRad(a[1]);
  const φ2 = toRad(b[1]);
  const Δλ = toRad(b[0] - a[0]);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** 兩方位角的最小夾角 0..180 */
export function angleDiff(a, b) {
  const d = Math.abs(((a - b) % 360 + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** 將 [lon,lat] 依起點 o 投影為局部平面公尺座標 */
function local(o, p) {
  const k = Math.cos(toRad(o[1]));
  return [toRad(p[0] - o[0]) * R * k, toRad(p[1] - o[1]) * R];
}

/**
 * 建立路線索引。
 * @param {number[][]} coords 路線座標
 * @param {number[]} [segDurations] 每段（coords[i]→coords[i+1]）秒數
 */
export function buildRouteIndex(coords, segDurations) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
  const index = { coords, cum, length: cum[cum.length - 1] };
  setDurations(index, segDurations);
  return index;
}

/** 設定（或更新）各段行駛秒數，並計算累積時間 */
export function setDurations(index, segDurations) {
  const n = index.coords.length;
  const dur = [];
  for (let i = 0; i < n - 1; i++) {
    const d = segDurations && Number.isFinite(segDurations[i]) ? segDurations[i] : (index.cum[i + 1] - index.cum[i]) / 13.9;
    dur.push(Math.max(0, d));
  }
  const cumTime = [0];
  for (let i = 0; i < dur.length; i++) cumTime.push(cumTime[i] + dur[i]);
  index.segDur = dur;
  index.cumTime = cumTime;
  index.duration = cumTime[cumTime.length - 1];
  return index;
}

/**
 * 將點投影到路線上。
 * @returns {{along:number, dist:number, seg:number, point:number[]}}
 */
export function projectOnRoute(index, p, hint) {
  const { coords, cum } = index;
  let lo = 0;
  let hi = coords.length - 1;
  if (hint && Number.isInteger(hint.seg)) {
    lo = Math.max(0, hint.seg - (hint.back ?? 30));
    hi = Math.min(coords.length - 1, hint.seg + (hint.fwd ?? 200));
  }
  let best = { along: 0, dist: Infinity, seg: 0, point: coords[0] };
  for (let i = lo; i < hi; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const pb = local(a, b);
    const pp = local(a, p);
    const L2 = pb[0] * pb[0] + pb[1] * pb[1];
    let t = L2 > 0 ? (pp[0] * pb[0] + pp[1] * pb[1]) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const dx = pp[0] - pb[0] * t;
    const dy = pp[1] - pb[1] * t;
    const dist = Math.hypot(dx, dy);
    if (dist < best.dist) {
      const segLen = cum[i + 1] - cum[i];
      best = {
        along: cum[i] + segLen * t,
        dist,
        seg: i,
        point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
      };
    }
  }
  if (coords.length === 1) best = { along: 0, dist: haversine(coords[0], p), seg: 0, point: coords[0] };
  return best;
}

/** 依沿線距離找段索引 */
export function segAt(index, along) {
  const { cum } = index;
  if (along <= 0) return 0;
  if (along >= index.length) return Math.max(0, cum.length - 2);
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= along) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** 沿線距離 → 座標 */
export function pointAtAlong(index, along) {
  const i = segAt(index, along);
  const a = index.coords[i];
  const b = index.coords[i + 1] ?? a;
  const segLen = index.cum[i + 1] - index.cum[i] || 1;
  const t = Math.max(0, Math.min(1, (along - index.cum[i]) / segLen));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** 沿線距離 → 該處路線方位角 */
export function bearingAtAlong(index, along) {
  const i = segAt(index, along);
  const a = index.coords[i];
  const b = index.coords[Math.min(i + 1, index.coords.length - 1)];
  return bearing(a, b);
}

/** 沿線距離 → 自起點的累積秒數 */
export function timeAtAlong(index, along) {
  const i = segAt(index, along);
  const segLen = index.cum[i + 1] - index.cum[i] || 1;
  const t = Math.max(0, Math.min(1, (along - index.cum[i]) / segLen));
  return index.cumTime[i] + (index.segDur[i] ?? 0) * t;
}

/** 從 p 出發，往方位角 brg 移動 dist 公尺 */
export function offsetPoint(p, brg, dist) {
  const δ = dist / R;
  const θ = toRad(brg);
  const φ1 = toRad(p[1]);
  const λ1 = toRad(p[0]);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return [toDeg(λ2), toDeg(φ2)];
}

export function bboxOf(coords, padDeg = 0) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of coords) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX - padDeg, minY - padDeg, maxX + padDeg, maxY + padDeg];
}

const DIR_DEG = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

/** 將 TDX 的方向（"N"、"S"、數字…）轉為度數；無法判斷回傳 null */
export function parseDirection(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return ((v % 360) + 360) % 360;
  const s = String(v).trim().toUpperCase();
  if (/^-?\d+(\.\d+)?$/.test(s)) return ((Number(s) % 360) + 360) % 360;
  return DIR_DEG[s] ?? null;
}
