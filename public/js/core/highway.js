// 國道／快速道路優先：算路線上走國道、快速道路的里程，找「上國道」的經過點，挑國道優先的路線
import { haversine, bearing, angleDiff } from './geo.js';
import { isHighwayStep } from './voice.js';

const HW_ROAD = /國道|國\s*\d|高速|快速|台\s*(6[1-8]|7[2-8]|8[2-8])/;

/** 國道優先最多可以比最快路線慢多少：慢 30% 以內、而且最多多 15 分鐘 */
export const HW_MAX_RATIO = 1.3;
export const HW_MAX_EXTRA_SEC = 900;
export const HW_MIN_GAIN_M = 2000;
export const HW_SEC_PER_KM = 60;

/** 路線上走國道、快速道路（含交流道、系統）的公尺數 */
export function highwayMeters(raw) {
  let m = 0;
  for (const leg of raw?.legs || []) for (const s of leg.steps || []) if (isHighwayStep(s)) m += s.distance || 0;
  return m;
}

/**
 * 找「上國道」的經過點：起訖點連線附近的國道／快速道路點（偵測器或內建點位），
 * 方向要跟行進方向差不多（才不會跑到對向車道）。
 * 每條路挑兩個點：靠起點那段（連線 10%～50%）一個、靠目的地那段（50%～90%）一個，
 * 逼路線在國道上開一段，而不是上去一個交流道就下來。最多 3 條路。
 * vds: [{ lon, lat, cls, road, links:[{ bearing }] }]
 * 回傳 [{ road, ps:[[lon,lat], ...], cost }]
 */
export function highwayVias(origin, dest, vds, max = 3) {
  const d = haversine(origin, dest);
  if (d < 5000) return []; // 短程不需要特地上國道
  const brg = bearing(origin, dest);
  const kx = Math.cos(((origin[1] + dest[1]) / 2) * (Math.PI / 180)) * 111320;
  const ky = 110540;
  const ux = ((dest[0] - origin[0]) * kx) / d;
  const uy = ((dest[1] - origin[1]) * ky) / d;
  const byRoad = new Map();
  for (const v of vds || []) {
    if (!Number.isFinite(v.lon) || !Number.isFinite(v.lat)) continue;
    if (v.cls !== 'freeway' && !HW_ROAD.test(v.road || '')) continue;
    const dirs = (v.links || []).map((l) => l.bearing).filter(Number.isFinite);
    if (dirs.length && !dirs.some((b) => angleDiff(b, brg) <= 60)) continue;
    const x = (v.lon - origin[0]) * kx;
    const y = (v.lat - origin[1]) * ky;
    const t = (x * ux + y * uy) / d; // 沿連線的比例
    const side = Math.abs(x * uy - y * ux); // 離連線多遠（公尺）
    if (t < 0.1 || t > 0.9 || side > Math.max(3000, d * 0.3)) continue;
    const key = (v.road || '').replace(/\s/g, '') || v.id;
    const g = byRoad.get(key) || { road: v.road, a: null, b: null };
    // 入口挑靠 25% 的、出口挑靠 75% 的
    const slot = t < 0.5 ? 'a' : 'b';
    const cost = Math.abs(t - (slot === 'a' ? 0.25 : 0.75)) * d + side;
    const vb = dirs.length ? dirs.reduce((m, b) => (angleDiff(b, brg) < angleDiff(m, brg) ? b : m)) : null;
    if (!g[slot] || g[slot].cost > cost) g[slot] = { p: [v.lon, v.lat], cost, side, b: vb };
    byRoad.set(key, g);
  }
  const out = [];
  for (const g of byRoad.values()) {
    const ps = [g.a, g.b].filter(Boolean);
    if (!ps.length) continue;
    out.push({ road: g.road, ps: ps.map((x) => x.p), brgs: ps.map((x) => x.b), p: ps[0].p, cost: ps.reduce((t, x) => t + x.side, 0) / ps.length - (ps.length === 2 ? d * 0.2 : 0) });
  }
  const along = out.sort((a, b) => a.cost - b.cost).slice(0, max);
  return [...along, ...entryExitVias(origin, dest, vds, d, brg, { kx, ky, ux, uy })];
}

/**
 * 像人在想的方式：離起點最近、方向對的國道入口 × 離目的地最近的國道出口（可以是不同條路，例如國10 上、國3 下）。
 * 入口、出口各挑最近的 2 條路，組合起來最多 4 組。
 */
function entryExitVias(origin, dest, vds, d, brg, { kx, ky, ux, uy }) {
  const reach = Math.max(4000, d * 0.35);
  const pick = (from, tMin, tMax) => {
    const best = new Map();
    for (const v of vds || []) {
      if (!Number.isFinite(v.lon) || !Number.isFinite(v.lat)) continue;
      if (v.cls !== 'freeway' && !HW_ROAD.test(v.road || '')) continue;
      const dirs = (v.links || []).map((l) => l.bearing).filter(Number.isFinite);
      if (dirs.length && !dirs.some((b) => angleDiff(b, brg) <= 75)) continue;
      const dist = haversine(from, [v.lon, v.lat]);
      if (dist > reach) continue;
      const t = (((v.lon - origin[0]) * kx) * ux + ((v.lat - origin[1]) * ky) * uy) / d;
      if (t < tMin || t > tMax) continue;
      const key = (v.road || '').replace(/\s/g, '') || v.id;
      const vb = dirs.length ? dirs.reduce((m, b) => (angleDiff(b, brg) < angleDiff(m, brg) ? b : m)) : null;
      if (!best.has(key) || best.get(key).dist > dist) best.set(key, { p: [v.lon, v.lat], dist, t, road: v.road, b: vb });
    }
    return [...best.values()].sort((a, b) => a.dist - b.dist).slice(0, 2);
  };
  const ins = pick(origin, -0.1, 0.6);
  const outs = pick(dest, 0.4, 1.1);
  const res = [];
  for (const a of ins)
    for (const b of outs) {
      if (b.t - a.t < 0.2) continue; // 入口要在出口前面，而且中間要有一段
      res.push({ road: `${a.road}→${b.road}`, ps: [a.p, b.p], brgs: [a.b, b.b], p: a.p, cost: a.dist + b.dist, entryExit: true });
    }
  return res.slice(0, 4);
}

/**
 * 國道優先＝少走平面道路：在「不比最快路線慢太多」的路線中，選平面道路（非國道快速道路）里程最少的。
 * 換路線的條件（避免為了多上一點國道而繞遠路）：
 *  - 平面道路至少少 2 公里、而且少 20% 以上
 *  - 每少走 1 公里平面道路，最多多花 1 分鐘（HW_SEC_PER_KM）
 *  - 總時間不超過最快的 130%、最多多 15 分鐘
 * 沒有符合的就回傳 null（照原本最快的）。
 */
export function pickHighwayPreferred(routes, score = (r) => r.trafficDuration) {
  if (!routes.length) return null;
  const hwOf = (r) => r.hwMeters ?? highwayMeters(r.raw);
  const localOf = (r) => Math.max(0, (r.raw?.distance ?? 0) - hwOf(r));
  const fastestR = [...routes].sort((a, b) => a.trafficDuration - b.trafficDuration)[0];
  const fastest = fastestR.trafficDuration;
  const limit = Math.min(fastest * HW_MAX_RATIO, fastest + HW_MAX_EXTRA_SEC);
  const lf = localOf(fastestR);
  const ok = routes.filter((r) => {
    if (r === fastestR) return hwOf(r) >= 1000;
    const saved = lf - localOf(r);
    return (
      r.trafficDuration <= limit &&
      hwOf(r) >= 1000 &&
      saved >= Math.max(HW_MIN_GAIN_M, lf * 0.2) &&
      r.trafficDuration - fastest <= (HW_SEC_PER_KM * saved) / 1000
    );
  });
  if (!ok.length) return null;
  // 平面道路差 2 公里內算差不多，選比較快的
  const minLocal = Math.min(...ok.map(localOf));
  return ok.filter((r) => localOf(r) <= minLocal + HW_MIN_GAIN_M).sort((a, b) => score(a) - score(b))[0];
}

/** 內建的國道／快速公路主線點位（public/data/hw-points.json）→ 跟偵測器一樣的格式，給 highwayVias 用 */
export function hwPointsFromData(data) {
  const roads = data?.roads || [];
  return (data?.points || []).map(([lon, lat, brg, ri], i) => ({ id: `hw${i}`, lon, lat, cls: 'freeway', road: roads[ri] || '', links: [{ bearing: brg }] }));
}
