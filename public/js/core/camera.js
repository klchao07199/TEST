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
  if (/^(東西|南北)向?$/.test(s)) return null; // 「東西向」「南北向」＝兩個方向都拍
  // 斜向：「西南向東北」「東北往西南」→ 取後面的方向
  const D2 = { 東北: 45, 東南: 135, 西南: 225, 西北: 315 };
  let m2 = s.match(/(東北|東南|西南|西北|[東西南北])\s*(?:向|往|至|到|→)\s*(東北|東南|西南|西北)/);
  if (m2) return D2[m2[2]];
  m2 = s.match(/^(?:往|向)?\s*(東北|東南|西南|西北)\s*(?:向|方向)?$/);
  if (m2) return D2[m2[1]];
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
export function matchCameras(index, cams, { maxDist = 45, maxAngle = 60 } = {}) {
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
      // 保留資料較完整的：有速限、警政署資料（有種類、區間長度）優先
      const score = (x) => (x.limit ? 2 : 0) + (x.source === 'gov' ? 1 : 0);
      if (score(c) > score(prev)) dedup[dedup.length - 1] = { ...c, kind: c.kind || prev.kind, red: c.red || prev.red };
    } else dedup.push(c);
  }
  return dedup;
}

/**
 * 需要播報的測速點：距離落入提醒門檻且該門檻尚未播報過。
 * announced: Set，紀錄 `${along}@${threshold}`
 */
export function cameraAlerts(matched, currentAlong, announced, fixedThresholds = null) {
  const res = [];
  for (const c of matched) {
    const d = c.along - currentAlong;
    if (d < 0) continue;
    // fixedThresholds：固定的距離陣列，或依每支測速照相決定距離的函式
    const thresholds = typeof fixedThresholds === 'function' ? fixedThresholds(c) : fixedThresholds || alertDistances(c);
    if (d > 1000) break;
    if (d > Math.max(...thresholds)) continue;
    // 只播報目前所在的最小門檻（避免同時播兩次）
    const th = thresholds.filter((t) => d <= t).sort((a, b) => a - b)[0];
    const key = `${Math.round(c.along)}@${th}`;
    if (announced.has(key)) continue;
    thresholds.filter((t) => t >= th).forEach((t) => announced.add(`${Math.round(c.along)}@${t}`));
    res.push({ camera: c, distance: d, threshold: th });
  }
  return res;
}

/**
 * 提醒距離（參考南極星）：快速道路（限速 ≥ 80）1 公里、500 公尺；一般道路 500、200 公尺
 */
export function alertDistances(c) {
  return (c.limit || 0) >= 80 ? [1000, 500] : [500, 200];
}

/** 種類名稱 */
export function cameraKind(c) {
  if (c.kind === 'average') return '區間測速';
  if (c.red) return '測速兼闖紅燈';
  return '測速照相';
}

export function cameraMessage(c, distance) {
  const d = distance >= 950 ? `${(distance / 1000).toFixed(1)} 公里` : `${Math.max(50, Math.round(distance / 50) * 50)} 公尺`;
  return `前方 ${d} ${cameraKind(c)}${c.limit ? `，限速 ${c.limit}` : ''}`;
}

/** 是否超速（GPS 車速 > 速限） */
export function isOver(speedKmh, limit) {
  return Number.isFinite(speedKmh) && Number.isFinite(limit) && limit > 0 && speedKmh > limit;
}

/**
 * 區間測速：通過起點後開始計算平均車速。
 * st：每次導航自己的狀態物件；cams：路線上的測速點（含 along）；tMs：現在時間（毫秒）
 * 回傳 { event: 'enter'|'exit'|null, zone: { limit, start, end, known, avg, remaining } | null }
 */
export function updateAverageZone(st, cams, along, tMs) {
  let event = null;
  if (st.zone && along >= st.zone.end) {
    st.done = st.done || new Set();
    st.done.add(st.zone.key);
    st.zone = null;
    event = 'exit';
  }
  if (!st.zone) {
    const c = (cams || []).find((x) => x.kind === 'average' && x.along <= along && along - x.along < 150 && !st.done?.has(Math.round(x.along)));
    if (c) {
      st.zone = { key: Math.round(c.along), limit: c.limit, start: c.along, t0: tMs, end: c.along + (c.length || 3000), known: !!c.length, text: c.text };
      event = 'enter';
    }
  }
  if (!st.zone) return { event, zone: null };
  const z = st.zone;
  const sec = (tMs - z.t0) / 1000;
  const avg = sec >= 10 ? ((along - z.start) / sec) * 3.6 : null; // 前 10 秒樣本太少不算
  return { event, zone: { limit: z.limit, start: z.start, end: z.end, known: z.known, avg, remaining: z.end - along } };
}
