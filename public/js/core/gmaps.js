// 看懂 Google 地圖分享的連結（地點、路線規劃），轉成 F14 的目的地／經過點。
// 只解析文字，不連 Google；短網址（maps.app.goo.gl）由後端讀「跳轉到哪裡」，不開 Google 頁面、不存任何東西。

const URL_RE = /https?:\/\/[^\s<>"'，。）)]+/gi;
const SHORT_RE = /^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i;
const LONG_RE = /^https?:\/\/((www\.|maps\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+\/)/i;

/** 從貼上的文字找出 Google 地圖連結；回傳 { url, short } 或 null */
export function findGoogleMapsUrl(text) {
  for (const u of String(text || '').match(URL_RE) || []) {
    if (SHORT_RE.test(u)) return { url: u, short: true };
    if (LONG_RE.test(u)) return { url: u, short: false };
  }
  return null;
}

/** 允許後端去讀跳轉位置的短網址（避免被拿來當任意網址轉址器） */
export function isGoogleShortUrl(u) {
  return SHORT_RE.test(String(u || ''));
}

const num = (s) => (s == null || s === '' ? NaN : Number(s));
const okLatLon = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
const dec = (s) => {
  try {
    return decodeURIComponent(String(s).replace(/\+/g, ' ')).trim();
  } catch {
    return String(s).replace(/\+/g, ' ').trim();
  }
};

/** 「25.03,121.56」→ [lon, lat]；不是座標回傳 null */
export function latLonText(s) {
  const m = String(s || '').trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = num(m[1]);
  const lon = num(m[2]);
  return okLatLon(lat, lon) ? [lon, lat] : null;
}

const HERE_RE = /^(|我的位置|目前位置|你的位置|current location|my location|your location)$/i;

function place(name, p) {
  const n = name && !latLonText(name) ? name : '';
  return { name: n || (p ? `Google 地圖地點 ${p[1].toFixed(5)},${p[0].toFixed(5)}` : ''), p: p || null };
}

/** 「/dir/」連結 data 參數裡每個地點的座標（依順序；沒有座標的地點是 null） */
function dirDataPoints(data) {
  const t = String(data || '').split('!').filter(Boolean);
  let i = t.findIndex((x, k) => /^4m\d+$/.test(x) && /^4m\d+$/.test(t[k + 1] || ''));
  if (i < 0) return [];
  i += 2;
  const out = [];
  while (i < t.length) {
    const m = /^1m(\d+)$/.exec(t[i]);
    if (!m) break;
    const n = Number(m[1]);
    const body = t.slice(i + 1, i + 1 + n);
    const lon = num(body.find((x) => x.startsWith('1d'))?.slice(2));
    const lat = num(body.find((x) => x.startsWith('2d'))?.slice(2));
    out.push(okLatLon(lat, lon) ? [lon, lat] : null);
    i += 1 + n;
  }
  return out;
}

/**
 * 解析完整的 Google 地圖網址。
 * 回傳 { kind: 'place'|'dir', points: [{name, p}] }：points 依序是要去的地方（起點不算，F14 一律從你現在的位置出發），
 * 最後一個是目的地。p 是 [lon, lat]，沒有座標的地點 p 為 null（要再用名稱查）。看不懂回傳 null。
 */
export function parseGoogleMapsUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const qs = u.searchParams;
  const path = u.pathname;
  // 1. 官方格式：/maps/dir/?api=1&origin=&destination=&waypoints=a|b
  if (qs.get('destination')) {
    const pts = [...(qs.get('waypoints') || '').split('|').filter(Boolean), qs.get('destination')].map((s) => place(s.trim(), latLonText(s)));
    return { kind: 'dir', points: pts };
  }
  // 2. 舊格式：?saddr=A&daddr=B+to:C
  if (qs.get('daddr')) {
    const pts = qs
      .get('daddr')
      .split(/\s+to:/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => place(s, latLonText(s)));
    return { kind: 'dir', points: pts };
  }
  // 3. 路線規劃：/maps/dir/起點/經過點/目的地/@...
  const dm = path.match(/\/maps\/dir\/(.*)$/);
  if (dm) {
    const segs = dm[1].split('/');
    const end = segs.findIndex((s) => s.startsWith('@') || s.startsWith('data=') || s === 'am=t');
    const names = (end < 0 ? segs : segs.slice(0, end)).map(dec);
    const data = segs.find((s) => s.startsWith('data='))?.slice(5) || '';
    const coords = dirDataPoints(data);
    // data 裡每個地點各有一段（起點是「我的位置」時是空的 !1m0），數量對得上就照位置對應
    const aligned = coords.length === names.length;
    let k = 0;
    const pts = names.map((n, i) => {
      const ll = latLonText(n);
      if (ll) return place('', ll);
      if (HERE_RE.test(n)) return null;
      return place(n, (aligned ? coords[i] : coords[k++]) || null);
    });
    // 第一個是起點：F14 從你現在的位置出發，不用
    const dests = pts.slice(1).filter(Boolean);
    return dests.length ? { kind: 'dir', points: dests } : null;
  }
  // 4. 地點：優先用圖釘座標 !3d緯度!4d經度，其次 q=座標 / ll= / @中心
  const name = dec(path.match(/\/maps\/place\/([^/]+)/)?.[1] || '');
  const pin = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g);
  let p = null;
  if (pin) {
    const m = /!3d(-?[\d.]+)!4d(-?[\d.]+)/.exec(pin[pin.length - 1]);
    if (okLatLon(num(m[1]), num(m[2]))) p = [num(m[2]), num(m[1])];
  }
  const q = qs.get('q') || qs.get('query') || '';
  p = p || latLonText(q) || latLonText(qs.get('ll'));
  if (!p) {
    const at = path.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (at && name && okLatLon(num(at[1]), num(at[2]))) p = [num(at[2]), num(at[1])];
  }
  const label = name || (latLonText(q) ? '' : q.trim());
  if (!p && !label) return null;
  return { kind: 'place', points: [place(label, p)] };
}

/** 貼上的文字裡，連結以外的第一行（Google 分享時通常是店名） */
export function sharedTitle(text) {
  return (
    String(text || '')
      .replace(URL_RE, '\n')
      .split(/\n/)
      .map((s) => s.trim())
      .find((s) => s && !/^(google|分享|share)/i.test(s)) || ''
  );
}
