// 隧道：辨識路線上的隧道路段，並依各車道即時車速建議較快車道
import { projectOnRoute, bearingAtAlong, angleDiff } from './geo.js';

/**
 * 由 OSM（Overpass）隧道 way 找出路線上的隧道路段。
 * ways: [{ geometry:[[lon,lat],...], tags:{ name, lanes, ref } }]
 * 只取與行車方向同向的那一孔（國道隧道兩孔約相距 30~60 m）。
 */
export function tunnelsFromWays(index, ways, { maxDist = 15, minLength = 150 } = {}) {
  const segs = [];
  for (const w of ways || []) {
    const geom = w.geometry || [];
    if (geom.length < 2) continue;
    const alongs = [];
    let ok = 0;
    for (const p of geom) {
      const pr = projectOnRoute(index, p);
      if (pr.dist <= maxDist) {
        ok++;
        alongs.push(pr.along);
      }
    }
    if (ok < Math.max(2, Math.ceil(geom.length * 0.6))) continue;
    // 單行道的節點順序須與路線同向（避免抓到對向隧道孔）
    if (w.tags?.oneway !== 'no' && alongs.length >= 2 && alongs[alongs.length - 1] < alongs[0]) continue;
    const start = Math.min(...alongs);
    const end = Math.max(...alongs);
    if (end - start < 1) continue;
    segs.push({ start, end, name: w.tags?.name || '', lanes: Number(w.tags?.lanes) || null, ref: w.tags?.ref || '' });
  }
  return mergeTunnels(segs, minLength);
}

/** 由 OSRM step intersections 的 classes 含 "tunnel" 推得（備援） */
export function tunnelsFromOsrm(index, route, minLength = 150) {
  const segs = [];
  let open = null;
  for (const leg of route.legs || []) {
    for (const step of leg.steps || []) {
      for (const it of step.intersections || []) {
        const along = projectOnRoute(index, it.location).along;
        const isT = (it.classes || []).includes('tunnel');
        if (isT && !open) open = { start: along, name: step.name || '' };
        else if (!isT && open) {
          segs.push({ ...open, end: along, lanes: null, ref: step.ref || '' });
          open = null;
        }
      }
    }
  }
  if (open) segs.push({ ...open, end: index.length, lanes: null, ref: '' });
  return mergeTunnels(segs, minLength);
}

function mergeTunnels(segs, minLength) {
  segs.sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end + 50) {
      last.end = Math.max(last.end, s.end);
      if (!last.name && s.name) last.name = s.name;
      if (!last.lanes && s.lanes) last.lanes = s.lanes;
    } else out.push({ ...s });
  }
  return out
    .filter((t) => t.end - t.start >= minLength)
    .map((t, i) => ({ ...t, id: `T${i}`, length: t.end - t.start, name: t.name || `隧道 ${i + 1}` }));
}

/** MOTC 2.0 偵測器設置位置類型：隧道 */
export const LOC_TUNNEL = 4;

/**
 * 由「設置在隧道內」的偵測器推得隧道路段（OSM 查不到時的備援）。
 * 相鄰 gap 公尺內的隧道偵測器視為同一座隧道，前後各延伸 pad 公尺。
 */
export function tunnelsFromVDs(matches, { gap = 1500, pad = 300 } = {}) {
  const segs = [];
  for (const m of matches || []) {
    if (m.loc !== LOC_TUNNEL) continue;
    const last = segs[segs.length - 1];
    if (last && m.along - last.end <= gap) last.end = m.along + pad;
    else segs.push({ start: Math.max(0, m.along - pad), end: m.along + pad, name: `${m.road || ''}隧道段`, lanes: null, ref: '', fromVD: true });
  }
  return segs.map((t, i) => ({ ...t, id: `VT${i}`, length: t.end - t.start }));
}

/** 把備援來源的隧道加入（與既有隧道重疊者略過） */
export function mergeTunnelLists(primary, extra) {
  const out = [...primary];
  for (const t of extra) if (!out.some((p) => t.start < p.end + 100 && t.end > p.start - 100)) out.push(t);
  return out.sort((a, b) => a.start - b.start);
}

/** 依車道數給位置名稱（idx 0 = 最左/內側） */
export function laneLabel(idx, count) {
  if (count === 2) return ['左車道', '右車道'][idx];
  if (count === 3) return ['左車道', '中車道', '右車道'][idx];
  if (idx === 0) return '最左車道';
  if (idx === count - 1) return '最右車道';
  return `左起第 ${idx + 1} 車道`;
}

/**
 * 隧道車道車速報告。
 * matches: matchVDsToRoute 的結果（含 lanes:[{lane,speed}]）
 * lane0IsLeft: TDX LaneID 0 是否為內側（左）車道
 */
export function tunnelLaneReport(tunnel, matches, { lane0IsLeft = true, portalMargin = 300, upstream = 1500, minDiffKmh = 5 } = {}) {
  matches = matches.filter((m) => !m.historical);
  let inside = matches.filter((m) => m.along >= tunnel.start - portalMargin && m.along <= tunnel.end + portalMargin);
  let basis = '隧道內偵測器';
  if (!inside.some((m) => (m.lanes || []).some((l) => l.speed > 0))) {
    // 隧道內沒有偵測器：改用洞口前最近的偵測器
    const up = matches.filter((m) => m.along < tunnel.start && m.along >= tunnel.start - upstream);
    inside = up.length ? [up[up.length - 1]] : [];
    basis = '洞口前偵測器';
  }
  const acc = new Map();
  for (const m of inside) {
    for (const l of m.lanes || []) {
      if (!(Number.isFinite(l.speed) && l.speed > 0)) continue;
      const a = acc.get(l.lane) || { sum: 0, n: 0 };
      a.sum += l.speed;
      a.n++;
      acc.set(l.lane, a);
    }
  }
  const ids = [...acc.keys()].sort((a, b) => a - b);
  if (!lane0IsLeft) ids.reverse();
  const lanes = ids.map((id, i) => ({
    laneId: id,
    label: laneLabel(i, ids.length),
    speed: Math.round(acc.get(id).sum / acc.get(id).n),
    samples: acc.get(id).n,
  }));
  if (!lanes.length) return { tunnel, lanes, basis, detectors: inside.length, recommend: null, advice: '此隧道目前無車道偵測資料' };
  const sorted = [...lanes].sort((a, b) => b.speed - a.speed);
  const best = sorted[0];
  const second = sorted[1];
  let advice;
  let recommend = null;
  if (!second) advice = `僅有 ${best.label} 資料：${best.speed} km/h`;
  else if (best.speed - second.speed < minDiffKmh) advice = `各車道車速相近（差距小於 ${minDiffKmh} km/h），維持目前車道即可`;
  else {
    recommend = best;
    advice = `建議行駛${best.label}（${best.speed} km/h，比次快車道快 ${best.speed - second.speed} km/h）`;
  }
  return { tunnel, lanes, basis, detectors: inside.length, recommend, advice };
}


/**
 * 隧道內（含洞口前後 margin 公尺）路線經過的 CCTV，依沿線距離排序。
 * 有方向資料時只取同方向的鏡頭。
 */
export function tunnelCameras(index, tunnel, cctvs, { maxDist = 60, margin = 300 } = {}) {
  const out = [];
  for (const c of cctvs || []) {
    const pr = projectOnRoute(index, [c.lon, c.lat]);
    if (pr.dist > maxDist || pr.along < tunnel.start - margin || pr.along > tunnel.end + margin) continue;
    if (c.dir !== null && c.dir !== undefined && angleDiff(c.dir, bearingAtAlong(index, pr.along)) > 90) continue;
    out.push({ ...c, along: pr.along });
  }
  return out.sort((a, b) => a.along - b.along);
}
