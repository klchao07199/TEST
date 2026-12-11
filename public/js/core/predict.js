// 預測：依「你到達該路段的時間」估計當時車速
//   近段（15 分鐘內）：即時車速
//   中段（15–45 分鐘）：即時車速 + 趨勢（最近 10 分鐘的升降斜率）
//   遠段（45 分鐘以上）：逐步改用歷史同星期、同時段的平均車速
// 以及：追蹤塞車車陣尾巴往後延伸的速度，推算你會在哪裡碰到車尾。
import { timeAtAlong, segAt } from './geo.js';

export const PREDICT = {
  nearSec: 900,
  farSec: 2700,
  trendWindowSec: 600,
  trendDamping: 0.6, // 趨勢外推打折，避免過度預測
  trendMaxSec: 1200, // 趨勢最多外推 20 分鐘
  minKmh: 5,
  maxKmh: 110,
  slotMinutes: 30,
};

/** 最近 windowSec 內車速的線性斜率（km/h 每秒） */
export function speedSlope(samples, nowSec, windowSec = PREDICT.trendWindowSec) {
  const pts = (samples || []).filter((s) => nowSec - s.t <= windowSec);
  if (pts.length < 3) return 0;
  const n = pts.length;
  const mt = pts.reduce((a, p) => a + p.t, 0) / n;
  const mv = pts.reduce((a, p) => a + p.speed, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += (p.t - mt) * (p.speed - mv);
    den += (p.t - mt) ** 2;
  }
  return den > 0 ? num / den : 0;
}

/**
 * 預測抵達時的車速。
 * @param live 目前車速
 * @param slope 斜率（km/h 每秒）
 * @param arriveSec 多少秒後抵達
 * @param histSpeed 歷史同時段平均車速（可為 null）
 */
export function predictSpeed(live, slope, arriveSec, histSpeed, opt = {}) {
  const o = { ...PREDICT, ...opt };
  if (arriveSec <= o.nearSec) return live;
  const h = Math.min(arriveSec, o.trendMaxSec);
  let trend = live + slope * h * o.trendDamping;
  trend = Math.max(o.minKmh, Math.min(o.maxKmh, trend));
  if (arriveSec <= o.farSec || !(histSpeed > 0)) return trend;
  const w = Math.min(1, (arriveSec - o.farSec) / o.farSec);
  return trend * (1 - w) + histSpeed * w;
}

/** 台北時間的星期（0=日）與時段索引 */
export function taipeiSlot(ms, slotMinutes = PREDICT.slotMinutes) {
  const d = new Date(ms + 8 * 3600_000);
  const dow = d.getUTCDay();
  const slot = Math.floor((d.getUTCHours() * 60 + d.getUTCMinutes()) / slotMinutes);
  return { dow, slot, slotsPerDay: (24 * 60) / slotMinutes };
}

/**
 * 依預測車速修正路線每段秒數。
 * matches: matchVDsToRoute 結果，每筆可含 slope、hist（從現在起每 30 分鐘一格的歷史車速陣列）
 * etag: matchETagSegments 結果 [{ startAlong, endAlong, speed }]
 */
export function predictedDurations(index, baseSegDur, matches, { currentAlong = 0, influence = 500, etag = [] } = {}) {
  const dur = baseSegDur.slice();
  const t0 = timeAtAlong({ ...index, segDur: baseSegDur, cumTime: cumOf(baseSegDur) }, currentAlong);
  const cumBase = cumOf(baseSegDur);
  const covered = new Uint8Array(dur.length);
  const arriveAt = (along) => {
    const i = segAt(index, along);
    return cumBase[i] - t0;
  };
  for (const m of matches) {
    if (m.along < currentAlong - influence) continue;
    const arrive = Math.max(0, arriveAt(m.along));
    const histIdx = Math.floor(arrive / (PREDICT.slotMinutes * 60));
    const hist = m.hist?.[histIdx] ?? null;
    const v = predictSpeed(m.speed, m.slope || 0, arrive, hist);
    m.predicted = Math.round(v);
    m.arriveSec = arrive;
    const ms = Math.max(v, PREDICT.minKmh) / 3.6; // 車速 0（完全停住）也不能讓時間變成無限大
    const a = segAt(index, m.along - influence / 2);
    const b = segAt(index, m.along + influence / 2);
    for (let i = a; i <= b && i < dur.length; i++) {
      const len = index.cum[i + 1] - index.cum[i];
      dur[i] = Math.max(baseSegDur[i], len / ms);
      covered[i] = 1;
    }
  }
  // ETC 門架旅行時間：補足偵測器沒涵蓋的路段
  for (const e of etag) {
    if (!(e.speed > 0) || e.endAlong < currentAlong) continue;
    const ms = e.speed / 3.6;
    const a = segAt(index, e.startAlong);
    const b = segAt(index, e.endAlong);
    for (let i = a; i <= b && i < dur.length; i++) {
      if (covered[i]) continue;
      const len = index.cum[i + 1] - index.cum[i];
      dur[i] = Math.max(dur[i], len / ms);
    }
  }
  return dur;
}

function cumOf(dur) {
  const c = [0];
  for (let i = 0; i < dur.length; i++) c.push(c[i] + dur[i]);
  return c;
}

/**
 * 追蹤壅塞路段的車尾位置，估計車尾往後（往你的方向）延伸的速度。
 * 只在同一條路線上有效；換路線時呼叫 reset()。
 */
export class ZoneTracker {
  constructor(windowSec = 900) {
    this.windowSec = windowSec;
    this.tracks = []; // { id, samples:[{t, start}] }
    this.seq = 0;
  }
  reset() {
    this.tracks = [];
  }
  /** 更新並回傳每個 zone 的 { trackId, growthMps }（growthMps > 0 表示車尾往後延伸） */
  update(zones, tSec) {
    const used = new Set();
    for (const z of zones) {
      let best = null;
      for (const tr of this.tracks) {
        if (used.has(tr)) continue;
        const last = tr.samples[tr.samples.length - 1];
        if (Math.abs(last.start - z.start) < 3000 || (z.start <= last.end && z.end >= last.start)) {
          if (!best || Math.abs(last.start - z.start) < Math.abs(best.samples[best.samples.length - 1].start - z.start)) best = tr;
        }
      }
      if (!best) {
        best = { id: `Z${++this.seq}`, samples: [] };
        this.tracks.push(best);
      }
      used.add(best);
      const s = best.samples;
      if (!s.length || tSec - s[s.length - 1].t >= 1) s.push({ t: tSec, start: z.start, end: z.end });
      while (s.length && tSec - s[0].t > this.windowSec) s.shift();
      const first = s[0];
      const dt = tSec - first.t;
      z.trackId = best.id;
      z.growthMps = dt >= 60 ? Math.max(0, (first.start - z.start) / dt) : 0;
    }
    this.tracks = this.tracks.filter((t) => used.has(t));
    return zones;
  }
}

/**
 * 你與車尾相遇的位置：車尾以 growthMps 往後延伸，你依路線時間前進。
 * 回傳相遇點的沿線距離（介於 currentAlong 與 tailAlong 之間）。
 */
export function meetAlong(index, currentAlong, tailAlong, growthMps) {
  if (!(growthMps > 0) || tailAlong <= currentAlong) return tailAlong;
  const t0 = timeAtAlong(index, currentAlong);
  // f(a) = 你到 a 的時間 − 車尾退到 a 所需時間；f 遞增，二分搜尋 f(a)=0
  const f = (a) => timeAtAlong(index, a) - t0 - (tailAlong - a) / growthMps;
  let lo = currentAlong;
  let hi = tailAlong;
  if (f(lo) >= 0) return lo;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < 0) lo = mid;
    else hi = mid;
  }
  return hi;
}
