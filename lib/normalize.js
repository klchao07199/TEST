// 把交通部 MOTC 2.0 標準資料（高公局 XML 或 TDX JSON，欄位相同）整理成前端使用的精簡格式
import { parseDirection } from '../public/js/core/geo.js';

const listOf = (data, key) => (Array.isArray(data) ? data : data?.[key] || []);

/**
 * static: TDX /v2/Road/Traffic/VD/...（含 VDs[]）
 * live:   TDX /v2/Road/Traffic/Live/VD/...（含 VDLives[]）
 * 回傳 [{ id, lon, lat, cls, road, time, links:[{ bearing, tol, lanes:[{lane, speed, occ}] }] }]
 */
export function normalizeVDs(staticData, liveData, cls) {
  const stat = new Map();
  for (const v of listOf(staticData, 'VDs')) stat.set(v.VDID, v);
  const out = [];
  for (const live of listOf(liveData, 'VDLives')) {
    const s = stat.get(live.VDID);
    if (!s || !Number.isFinite(s.PositionLon) || !Number.isFinite(s.PositionLat)) continue;
    if (live.Status !== undefined && live.Status !== 0) continue; // 0 = 正常
    const linkInfo = new Map((s.DetectionLinks || []).map((d) => [d.LinkID, d]));
    const links = [];
    for (const lf of live.LinkFlows || []) {
      const d = linkInfo.get(lf.LinkID) || (s.DetectionLinks || [])[0] || {};
      const numeric = parseDirection(typeof d.Bearing === 'number' ? d.Bearing : null);
      const lettered = parseDirection(d.Bearing ?? d.RoadDirection);
      const bearing = numeric ?? lettered;
      links.push({
        bearing,
        tol: numeric !== null ? 50 : 89, // 只有 N/S/E/W 這類粗略方向時放寬容許角
        lanes: (lf.Lanes || []).map((l) => ({ lane: l.LaneID, speed: l.Speed, occ: l.Occupancy })),
      });
    }
    if (!links.length) continue;
    out.push({
      id: live.VDID,
      lon: s.PositionLon,
      lat: s.PositionLat,
      cls,
      road: s.RoadName || '',
      mile: s.LocationMile || '',
      loc: Number(s.LocationType) || null, // MOTC 2.0 設置位置類型：4 = 隧道
      time: live.DataCollectTime || '',
      links,
    });
  }
  return out;
}

/** 從任意事件物件中找出座標 */
function findPoint(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 4) return null;
  const lon = o.PositionLon ?? o.Lon ?? o.Longitude;
  const lat = o.PositionLat ?? o.Lat ?? o.Latitude;
  if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat];
  for (const v of Object.values(o)) {
    if (typeof v === 'string') {
      const m = v.match(/POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i);
      if (m) return [Number(m[1]), Number(m[2])];
    } else if (v && typeof v === 'object') {
      const p = findPoint(v, depth + 1);
      if (p) return p;
    }
  }
  return null;
}

/** 國道事故／施工事件 → [{ lon, lat, text, road, bearing }] */
export function normalizeIncidents(data) {
  const list = Array.isArray(data) ? data : data?.LiveEvents || data?.Events || data?.News || [];
  const out = [];
  for (const e of list) {
    const p = findPoint(e);
    if (!p) continue;
    out.push({
      lon: p[0],
      lat: p[1],
      text: e.Description || e.EventTitle || e.Title || e.Comment || '路況事件',
      road: e.RoadName || e.Road?.RoadName || '',
      bearing: parseDirection(e.Direction ?? e.RoadDirection ?? null),
    });
  }
  return out;
}

export function inBBox(v, [minX, minY, maxX, maxY]) {
  return v.lon >= minX && v.lon <= maxX && v.lat >= minY && v.lat <= maxY;
}

/**
 * ETC 門架配對路段即時旅行時間 → [{ id, from:[lon,lat], to:[lon,lat], speed, travelTime, time }]
 * gantries: ETag 靜態資料（ETags[]：ETagGantryID, PositionLon, PositionLat）
 * pairs:    ETagPair 靜態（可省略；ETagPairID 通常為「起點門架-終點門架」）
 * live:     ETagPairLive（ETagPairLives[]：ETagPairID, Flows[{VehicleType, TravelTime, SpaceMeanSpeed}]）
 * 只取小客車（國道 VehicleType 31、公路局 3）；該時段沒有車通過則略過
 */
export function normalizeETag(gantries, pairs, live) {
  const g = new Map(listOf(gantries, 'ETags').map((x) => [x.ETagGantryID, x]));
  const p = new Map(listOf(pairs, 'ETagPairs').map((x) => [x.ETagPairID, x]));
  const out = [];
  for (const l of listOf(live, 'ETagPairLives')) {
    const pair = p.get(l.ETagPairID);
    const [sId, eId] = pair ? [pair.StartETagGantryID, pair.EndETagGantryID] : String(l.ETagPairID).split('-');
    const s = g.get(sId);
    const e = g.get(eId);
    if (!s || !e) continue;
    const flows = Array.isArray(l.Flows) ? l.Flows : l.Flows ? [l.Flows] : [];
    // 小客車：國道代碼 31、公路局代碼 3
    const car = flows.find((f) => Number(f.VehicleType) === 31) || flows.find((f) => Number(f.VehicleType) === 3) || flows[0];
    if (!car) continue;
    const speed = Number(car.SpaceMeanSpeed);
    if (!(speed > 0) || Number(car.VehicleCount) === 0) continue; // 沒有車通過時速度無意義
    out.push({
      id: l.ETagPairID,
      lon: s.PositionLon,
      lat: s.PositionLat,
      from: [s.PositionLon, s.PositionLat],
      to: [e.PositionLon, e.PositionLat],
      speed,
      travelTime: Number(car.TravelTime) || null,
      time: l.DataCollectTime || l.EndTime || '',
    });
  }
  return out;
}

/** CCTV → [{ id, lon, lat, road, mile, dir, stream, image }] */
export function normalizeCCTV(data) {
  const out = [];
  for (const c of listOf(data, 'CCTVs')) {
    if (!Number.isFinite(c.PositionLon) || !Number.isFinite(c.PositionLat)) continue;
    out.push({
      id: c.CCTVID,
      lon: c.PositionLon,
      lat: c.PositionLat,
      road: c.RoadName || '',
      mile: c.LocationMile || '',
      dir: parseDirection(c.RoadDirection ?? null),
      stream: c.VideoStreamURL || '',
      image: c.VideoImageURL || '',
    });
  }
  return out;
}
