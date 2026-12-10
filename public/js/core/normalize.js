// 把交通部 MOTC 2.0 標準資料（高公局 XML 或 TDX JSON，欄位相同）整理成前端使用的精簡格式
import { parseDirection } from './geo.js';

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
        lanes: (lf.Lanes || []).map((l) => ({ lane: l.LaneID, speed: l.Speed, occ: l.Occupancy, ...vehicleMix(l.Vehicles) })),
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

/**
 * 車道的車種組成：S = 小型車（汽車）、L = 大型車、T = 聯結車
 * 回傳 { cars, heavy }（這一分鐘通過的輛數）；沒有車種資料回傳 {}
 */
function vehicleMix(v) {
  const list = Array.isArray(v) ? v : v ? [v] : [];
  if (!list.length) return {};
  let cars = 0;
  let heavy = 0;
  for (const x of list) {
    const n = Number(x.Volume);
    if (!Number.isFinite(n) || n < 0) continue;
    if (String(x.VehicleType).toUpperCase() === 'S') cars += n;
    else heavy += n;
  }
  return { cars, heavy };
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
    // 只用汽車：小客車（國道 31、公路局 3），沒有才用小貨車（32）；大客車、大貨車、聯結車不採用
    const car = [31, 3, 32].map((t) => flows.find((f) => Number(f.VehicleType) === t)).find(Boolean);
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

// ── 公告與看板（數字以外的路況訊息）──────────────────────────────
// 真正會影響行車的字眼；看板上常見的宣導文字不算
const NOTICE_KW = /事故|車禍|回堵|壅塞|雍塞|車多|封閉|封路|管制|改道|施工|作業|落石|坍方|中斷|濃霧|大雨|豪雨|積水|故障|高乘載|只出不進|車道縮減/;
// 公告要「真的占用車道或封路」才提醒；一般巡查、清掃、綠美化不提
const IMPACT = /封閉|封路|管制|改道|中斷|只出不進|單線雙向|調撥|縮減|占用|佔用|高乘載|事故|回堵|落石|坍方|全車道|內車道|外車道|車道/;
const ROUTINE = /清掃|撿拾|垃圾|巡查|巡檢|綠帶|整地|除草|植栽|路容/;
const NOTICE_JUNK = /請撥|專線|APP|下載|歡迎|常有|注意車距|請隨時注意|保持車距|出沒|動物|宣導|安檢/i;

/** 標題裡的行車方向（北上／南下／東向／西向）→ 方位角；雙向或看不出來回傳 null */
export function directionFromText(s) {
  const t = String(s || '');
  if (/雙向/.test(t)) return null;
  if (/北上|北向/.test(t)) return 0;
  if (/南下|南向/.test(t)) return 180;
  if (/東向|往東/.test(t)) return 90;
  if (/西向|往西/.test(t)) return 270;
  return null;
}

const clean = (s) =>
  String(s || '')
    .replace(/\\[rn]/g, ' ')
    .replace(/[\s　]+/g, ' ')
    .trim();

/**
 * 公路局「路況事件」VCMSList → [{ id, lon, lat, text, road, bearing, src:'event', type }]
 * 只取 類別1（管制/封路）與 類別5（施工），而且要有實際影響行車的字眼
 */
export function normalizeVCMS(data) {
  const out = [];
  for (const e of listOf(data, 'VCMSes')) {
    const cat = Number(e.VCMSCategory);
    if (cat !== 1 && cat !== 5) continue;
    if (!Number.isFinite(e.PositionLon) || !Number.isFinite(e.PositionLat)) continue;
    const title = clean(e.Title);
    const desc = clean(e.Description);
    const all = title + desc;
    if (!NOTICE_KW.test(all) || !IMPACT.test(all) || NOTICE_JUNK.test(title)) continue;
    if (ROUTINE.test(title) && !/封閉|封路|中斷|只出不進|單線雙向/.test(all)) continue;
    const road = (title.match(/^(台\s*\d+[甲乙丙丁戊己庚]?線|國道?\s*\d+號?)/) || [])[1] || '';
    out.push({
      id: `VCMS:${e.VCMSID}`,
      lon: e.PositionLon,
      lat: e.PositionLat,
      text: title.replace(/[。.]$/, ''),
      detail: desc,
      road,
      bearing: directionFromText(title),
      src: 'event',
      type: /封閉|封路|中斷|只出不進/.test(title + desc) ? 'closure' : cat === 5 ? 'work' : 'control',
    });
  }
  return out;
}

/**
 * 資訊可變標誌（路邊電子看板）：位置 CMSList ＋ 即時內容 CMSLiveList
 * → [{ id, lon, lat, text, road, bearing, src:'sign', type }]
 */
export function normalizeCMS(info, live) {
  const pos = new Map(listOf(info, 'CMSs').map((c) => [c.CMSID, c]));
  const out = [];
  for (const l of listOf(live, 'CMSLives')) {
    if (l.Status !== undefined && Number(l.Status) !== 0) continue;
    const c = pos.get(l.CMSID);
    if (!c || !Number.isFinite(c.PositionLon) || !Number.isFinite(c.PositionLat)) continue;
    const msgs = Array.isArray(l.Messages) ? l.Messages : l.Messages ? [l.Messages] : [];
    const text = clean(msgs.map((m) => (typeof m === 'string' ? m : m?.Text || '')).join(' '));
    if (!text || !NOTICE_KW.test(text) || NOTICE_JUNK.test(text)) continue;
    out.push({
      id: `CMS:${l.CMSID}`,
      lon: c.PositionLon,
      lat: c.PositionLat,
      text,
      road: c.RoadName || '',
      bearing: parseDirection(c.RoadDirection ?? null),
      src: 'sign',
      type: /事故|車禍|回堵|壅塞|雍塞|車多/.test(text) ? 'jam' : /封閉|封路|中斷|只出不進/.test(text) ? 'closure' : 'info',
    });
  }
  return out;
}
