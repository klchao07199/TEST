// 國道／快速道路優先：算路線上走國道、快速道路的里程，找「上國道」的經過點，挑國道優先的路線
import { haversine, bearing, angleDiff } from './geo.js';
import { isHighwayStep } from './voice.js';

const HW_ROAD = /國道|國\s*\d|高速|快速|台\s*(6[1-8]|7[2-8]|8[2-8])/;

/** 國道優先最多可以比最快路線慢多少：慢 30% 以內、而且最多多 15 分鐘 */
export const HW_MAX_RATIO = 1.3;
export const HW_MAX_EXTRA_SEC = 900;

/** 路線上走國道、快速道路（含交流道、系統）的公尺數 */
export function highwayMeters(raw) {
  let m = 0;
  for (const leg of raw?.legs || []) for (const s of leg.steps || []) if (isHighwayStep(s)) m += s.distance || 0;
  return m;
}

/**
 * 找「上國道」的經過點：起訖點連線中段（15%～85%）附近的國道／快速道路偵測器，
 * 方向要跟行進方向差不多（才不會跑到對向車道），每條路挑一個最靠近中間的。最多 3 個。
 * vds: [{ lon, lat, cls, road, links:[{ bearing }] }]
 */
export function highwayVias(origin, dest, vds, max = 3) {
  const d = haversine(origin, dest);
  if (d < 5000) return []; // 短程不需要特地上國道
  const brg = bearing(origin, dest);
  const kx = Math.cos(((origin[1] + dest[1]) / 2) * (Math.PI / 180)) * 111320;
  const ky = 110540;
  const ux = ((dest[0] - origin[0]) * kx) / d;
  const uy = ((dest[1] - origin[1]) * ky) / d;
  const best = new Map();
  for (const v of vds || []) {
    if (!Number.isFinite(v.lon) || !Number.isFinite(v.lat)) continue;
    if (v.cls !== 'freeway' && !HW_ROAD.test(v.road || '')) continue;
    const dirs = (v.links || []).map((l) => l.bearing).filter(Number.isFinite);
    if (dirs.length && !dirs.some((b) => angleDiff(b, brg) <= 60)) continue;
    const x = (v.lon - origin[0]) * kx;
    const y = (v.lat - origin[1]) * ky;
    const t = (x * ux + y * uy) / d; // 沿連線的比例
    const side = Math.abs(x * uy - y * ux); // 離連線多遠（公尺）
    if (t < 0.15 || t > 0.85 || side > Math.max(3000, d * 0.3)) continue;
    const cost = Math.abs(t - 0.5) * d + side;
    const key = (v.road || '').replace(/\s/g, '') || v.id;
    if (!best.has(key) || best.get(key).cost > cost) best.set(key, { p: [v.lon, v.lat], cost, road: v.road });
  }
  return [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, max);
}

/**
 * 國道優先：在「不比最快路線慢太多」的路線中，選國道／快速道路里程最長的。
 * 都沒有走國道（例如市區短程）就回傳 null（照原本最快的）。
 */
export function pickHighwayPreferred(routes, score = (r) => r.trafficDuration) {
  if (!routes.length) return null;
  const fastest = Math.min(...routes.map((r) => r.trafficDuration));
  const limit = Math.min(fastest * HW_MAX_RATIO, fastest + HW_MAX_EXTRA_SEC);
  const ok = routes.filter((r) => r.trafficDuration <= limit && (r.hwMeters ?? highwayMeters(r.raw)) >= 1000);
  if (!ok.length) return null;
  // 國道里程差 2 公里內算差不多，選比較快的
  const maxHw = Math.max(...ok.map((r) => r.hwMeters ?? highwayMeters(r.raw)));
  return ok.filter((r) => (r.hwMeters ?? highwayMeters(r.raw)) >= maxHw - 2000).sort((a, b) => score(a) - score(b))[0];
}
