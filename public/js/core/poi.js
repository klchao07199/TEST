// 加油站、停車場資料庫（public/data/fuel.json、parking.json）：解析、找附近、找沿途
import { haversine, projectOnRoute } from './geo.js';

const FUEL_FLAGS = [
  [1, '92'],
  [2, '95'],
  [4, '98'],
  [8, '柴油'],
  [16, '自助'],
];

/** fuel.json → [{ p, name, addr, brand, lpg, hours, flags, tags[] }] */
export function parseFuel(data) {
  const brands = data?.brands || [];
  return (data?.items || []).map(([lon, lat, name, addr, bi, lpg, hours, flags]) => {
    const tags = [];
    if (hours === '00:00-24:00') tags.push('24小時');
    else if (hours) tags.push(hours);
    for (const [bit, t] of FUEL_FLAGS) if (flags & bit) tags.push(t);
    if (lpg) tags.push('加氣站');
    if (flags & 32) tags.push('國道服務區');
    return { p: [lon, lat], name, addr: addr || '', brand: brands[bi] || '', lpg: !!lpg, hours: hours || '', flags: flags || 0, tags, kind: 'fuel' };
  });
}

/** parking.json → [{ p, name, addr, cap, fee, type, customers, tags[] }] */
export function parseParking(data) {
  return (data?.items || []).map(([lon, lat, name, addr, cap, fee, type, cust]) => {
    const tags = [];
    if (cap) tags.push(`約 ${cap} 格`);
    if (fee) tags.push(fee);
    if (type) tags.push(type);
    if (cust) tags.push('限顧客');
    return { p: [lon, lat], name: name || `${type || ''}停車場`, addr: addr || '', cap: cap || 0, fee: fee || '', type: type || '', customers: !!cust, tags, kind: 'parking' };
  });
}

/** 離 p 最近的幾個（直線距離），radius 公尺內 */
export function nearby(items, p, { max = 20, radius = 5000 } = {}) {
  if (!p) return [];
  const dLat = radius / 110540;
  const dLon = radius / (111320 * Math.cos((p[1] * Math.PI) / 180));
  const out = [];
  for (const it of items) {
    if (Math.abs(it.p[1] - p[1]) > dLat || Math.abs(it.p[0] - p[0]) > dLon) continue;
    const d = haversine(p, it.p);
    if (d <= radius) out.push({ ...it, dist: d });
  }
  return out.sort((a, b) => a.dist - b.dist).slice(0, max);
}

/**
 * 沿途：路線前方（目前位置之後）、離路線 maxOff 公尺內的，依「還要開多遠」排序。
 * index：buildRouteIndex 的結果；along：目前在路線上的位置（公尺）
 */
export function alongRoute(items, index, along = 0, { maxOff = 500, max = 20, ahead = 80000 } = {}) {
  if (!index?.coords?.length) return [];
  // 先用路線範圍粗篩，再投影到路線上
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of index.coords) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  const pad = maxOff / 100000;
  const out = [];
  for (const it of items) {
    const [x, y] = it.p;
    if (x < w - pad || x > e + pad || y < s - pad || y > n + pad) continue;
    const pr = projectOnRoute(index, it.p);
    if (pr.dist > maxOff || pr.along < along - 20 || pr.along > along + ahead) continue;
    out.push({ ...it, dist: pr.along - along, off: pr.dist });
  }
  return out.sort((a, b) => a.dist - b.dist).slice(0, max);
}
