// 測速照相：比對路線上（同方向）的測速點，並在接近時提醒
import { projectOnRoute, bearingAtAlong, angleDiff } from './geo.js';

const DIR = { 北: 0, 東: 90, 南: 180, 西: 270 };

/**
 * 解析中文方向描述為行車方位角（度）。雙向或無法判斷回傳 null。
 * 例："北上"、"南下"、"往北"、"南向北"、"東往西"、"N"、"180"
 */
export function parseCameraDirection(text) {
  if (text === null || text === undefined) return null;
  if (typeof text === 'number') return Number.isFinite(text) ? ((text % 360) + 360) % 360 : null;
  const s = String(text).trim();
  if (!s || /雙向|雙方向|不分/.test(s)) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return ((Number(s) % 360) + 360) % 360;
  const up = s.toUpperCase();
  const letters = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
  if (letters[up] !== undefined) return letters[up];
  let m = s.match(/([東西南北])\s*(向|往|至|到|→)\s*([東西南北])/); // 南向北 = 往北
  if (m) return DIR[m[3]];
  m = s.match(/(往|向)\s*([東西南北])/);
  if (m) return DIR[m[2]];
  if (/北上/.test(s)) return 0;
  if (/南下/.test(s)) return 180;
  if (/東行/.test(s)) return 90;
  if (/西行/.test(s)) return 270;
  m = s.match(/^([東西南北])/);
  if (m) return DIR[m[1]];
  return null;
}

/**
 * cams: [{ lon, lat, limit, dir(度|null), text, source }]
 * 回傳路線上的測速點 [{ ...cam, along }]（依沿線距離排序，去除重複）
 */
export function matchCameras(index, cams, { maxDist = 35, maxAngle = 60 } = {}) {
  const out = [];
  for (const c of cams || []) {
    const pr = projectOnRoute(index, [c.lon, c.lat]);
    if (pr.dist > maxDist) continue;
    if (c.dir !== null && c.dir !== undefined) {
      if (angleDiff(c.dir, bearingAtAlong(index, pr.along)) > maxAngle) continue;
    }
    out.push({ ...c, along: pr.along });
  }
  out.sort((a, b) => a.along - b.along);
  // 不同來源重複的同一支相機（30 m 內）只留一筆，優先保留有速限資料者
  const dedup = [];
  for (const c of out) {
    const prev = dedup[dedup.length - 1];
    if (prev && c.along - prev.along < 30) {
      if (!prev.limit && c.limit) dedup[dedup.length - 1] = c;
    } else dedup.push(c);
  }
  return dedup;
}

/**
 * 需要播報的測速點：距離落入提醒門檻且該門檻尚未播報過。
 * announced: Set，紀錄 `${along}@${threshold}`
 */
export function cameraAlerts(matched, currentAlong, announced, thresholds = [1000, 300]) {
  const res = [];
  for (const c of matched) {
    const d = c.along - currentAlong;
    if (d < 0) continue;
    if (d > Math.max(...thresholds)) break;
    // 只播報目前所在的最小門檻（避免同時播兩次）
    const th = thresholds.filter((t) => d <= t).sort((a, b) => a - b)[0];
    const key = `${Math.round(c.along)}@${th}`;
    if (announced.has(key)) continue;
    thresholds.filter((t) => t >= th).forEach((t) => announced.add(`${Math.round(c.along)}@${t}`));
    res.push({ camera: c, distance: d, threshold: th });
  }
  return res;
}

export function cameraMessage(c, distance) {
  const d = distance >= 950 ? `${(distance / 1000).toFixed(1)} 公里` : `${Math.max(50, Math.round(distance / 50) * 50)} 公尺`;
  return `前方 ${d} 測速照相${c.limit ? `，速限 ${c.limit}` : ''}`;
}
