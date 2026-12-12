// F14 導航：Cloudflare 版後端（免費方案；Workers 與 Pages 共用）
//   - 靜態網頁由 Cloudflare 直接提供（public/）
//   - /raw/...：轉送交通部公開 XML 原檔（不解析，手機自己解析；免費方案 CPU 時間很短）
//   - /api/osm：轉送 OpenStreetMap 隧道與測速查詢（不儲存任何查詢；快取只存在使用者手機）
//   - /api/gmaps：Google 地圖分享短網址 → 讀出它跳轉到哪個網址（不開 Google 頁面、不儲存任何東西）
//   - /api/geo：地址／地標搜尋的備援（手機直接查 Nominatim、Photon 失敗時才用；不儲存任何查詢）
//   - /api/addr：某鄉鎮區某條路已登錄的門牌（OpenStreetMap Overpass，固定查詢格式；推算找不到的門牌位置用，不儲存）
//   - /api/route：路線規劃的備援（手機直接連兩台路線伺服器都不順時才用；固定格式、不儲存）
//   - /api/status：告訴手機目前是 Cloudflare 版

// 與 public/js/core/osm.js 的 overpassQuery 相同（本檔不能 import，Cloudflare Pages 直接執行；測試會比對兩者一致）
function overpassQuery([w, s, e, n]) {
  const b = `${s},${w},${n},${e}`;
  return `[out:json][timeout:60];(
    way["tunnel"="yes"]["highway"~"^(motorway|trunk|primary|secondary|motorway_link|trunk_link)$"](${b});
    node["highway"="speed_camera"](${b});
  );out geom tags;`;
}

const RAW = {
  fw: { base: 'https://tisvcloud.freeway.gov.tw/history/motc20/', files: [
      'VD.xml', 'VDLive.xml', 'ETag.xml', 'ETagPair.xml', 'ETagPairLive.xml', 'CCTV.xml',
      // 其他監控參數（檢查頁確認是否存在）
      'CMS.xml', 'CMSLive.xml', 'Section.xml', 'SectionLink.xml', 'LiveTraffic.xml', 'CongestionLevel.xml', 'News.xml',
    ],
  },
  thb: {
    base: 'https://thbapp.thb.gov.tw/opendata/',
    files: [
      'vd/info/VDList.xml', 'vd/one/VDLiveList.xml', 'etag/info/ETagList.xml', 'etag/info/ETagPairList.xml', 'etagpair/five/ETagPairLive.xml',
      'cms/info/CMSList.xml', 'cms/two/CMSLiveList.xml', 'section/sectioninfo/SectionList.xml', 'section/sectionlinkinfo/SectionLinkList.xml',
      'section/livetrafficdata/LiveTrafficList.xml', 'section/congetioninfo/CongestionLevelList.xml', 'new/info/VCMSList.xml', 'new/info/NewsList.xml',
    ],
  },
  thbcctv: { base: 'https://cctv-maintain.thb.gov.tw/', files: ['opendataCCTVs.xml'] },
  // 警政署「測速執法設置點」CSV（一天更新一次就夠）
  moi: {
    base: 'https://opdadm.moi.gov.tw/api/v1/no-auth/resource/api/dataset/EA5E6FCD-B82D-43B7-A5CF-E9893253187E/resource/63C8A4CE-6A7D-49F8-8D3F-CE4F791941C6/',
    files: ['download'],
    ttl: 86400,
    type: 'text/csv; charset=utf-8',
  },
};
const OVERPASS = 'https://overpass-api.de/api/interpreter';
// 主站會拒絕 Cloudflare 的連線（521）→ 依序試其他公開的 Overpass 站（都是免費、同一份 OpenStreetMap 資料）
const OVERPASS_LIST = [OVERPASS, 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
/** 依序試各 Overpass 站，回傳 { j, host }；回應不是 JSON、帶錯誤訊息或（allowEmpty=false 時）是空的，就換下一站 */
async function overpassFetch(query, ms, allowEmpty = true) {
  let last;
  let empty = null;
  for (const u of OVERPASS_LIST) {
    const host = new URL(u).host;
    try {
      const r = await fetch(u, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(query),
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'f14-navigation/1.0 (+https://f14-1vl.pages.dev)' },
        signal: AbortSignal.timeout(ms),
      });
      if (!r.ok) throw new Error(`Overpass ${r.status} ${host}`);
      const j = JSON.parse(await r.text());
      if (/error|runtime|timed? ?out/i.test(j.remark || '')) throw new Error(`Overpass ${host}: ${j.remark.slice(0, 80)}`);
      if (!allowEmpty && !(j.elements || []).length) {
        empty ??= { j, host };
        continue;
      }
      return { j, host };
    } catch (e) {
      last = e;
    }
  }
  if (empty) return empty;
  throw last;
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function raw(src, path) {
  const s = RAW[src];
  if (!s || !s.files.includes(path)) return json({ error: 'not found' }, 404);
  const ttl = s.ttl || (/Live|VCMS|News/.test(path) ? 60 : 3600);
  const r = await fetch(s.base + path, { headers: { 'user-agent': 'f14-navigation' }, cf: { cacheTtl: ttl, cacheEverything: true } });
  if (!r.ok) return json({ error: `上游回應 ${r.status}` }, 502);
  return new Response(r.body, { headers: { 'content-type': s.type || 'application/xml; charset=utf-8', 'cache-control': `public, max-age=${Math.min(ttl, s.ttl ? 3600 : 60)}` } });
}

async function osm(url) {
  const b = (url.searchParams.get('bbox') || '').split(',').map(Number);
  if (b.length !== 4 || !b.every(Number.isFinite)) return json({ error: 'bbox=minLon,minLat,maxLon,maxLat' }, 400);
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  try {
    const { j } = await overpassFetch(overpassQuery(b), 12000); // Overpass 很忙時會拖很久，手機那邊不要乾等
    const text = JSON.stringify(j);
    return new Response(text, { headers });
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
}

// 與 public/js/core/gmaps.js 的 isGoogleShortUrl 相同（只接受 Google 地圖短網址，不能拿來轉任意網址）
const GMAPS_SHORT = /^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i;
async function gmaps(url) {
  let u = url.searchParams.get('u') || '';
  if (!GMAPS_SHORT.test(u)) return json({ error: '只接受 Google 地圖分享連結' }, 400);
  // 最多跟 3 次跳轉，拿到完整的 Google 地圖網址就停（只讀跳轉位置，不讀 Google 頁面內容）
  for (let i = 0; i < 3; i++) {
    const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    const loc = r.headers.get('location');
    if (!loc) return json({ error: `短網址沒有跳轉（${r.status}）` }, 502);
    u = new URL(loc, u).href;
    if (!GMAPS_SHORT.test(u)) return json({ url: u });
  }
  return json({ error: '跳轉太多次' }, 502);
}

// 地址搜尋備援：只轉送到固定的三個免費服務，不能拿來轉任意網址；不快取、不記錄
const GEO = {
  nominatim: 'https://nominatim.openstreetmap.org/search',
  reverse: 'https://nominatim.openstreetmap.org/reverse',
  photon: 'https://photon.komoot.io/api/',
};
async function geo(url) {
  const base = GEO[url.searchParams.get('src')];
  if (!base) return json({ error: 'src=nominatim|reverse|photon' }, 400);
  const q = new URLSearchParams(url.searchParams);
  q.delete('src');
  try {
    const r = await fetch(`${base}?${q}`, {
      headers: { 'user-agent': 'F14-navigation/1.0 (+https://f14-1vl.pages.dev)', 'accept-language': 'zh-TW' },
      signal: AbortSignal.timeout(10000),
    });
    return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
}

// 與 public/js/core/address.js 的 addrQuery 相同（測試會比對）
function addrQuery(county, dist, street) {
  const area = dist
    ? `area["name"="${county}"]["admin_level"="4"]->.c;area["name"="${dist}"]["admin_level"="7"](area.c)->.a;`
    : `area["name"="${county}"]["admin_level"="4"]->.a;`;
  return `[out:json][timeout:20];${area}nwr(area.a)["addr:street"="${street}"]["addr:housenumber"];out center tags 400;`;
}
const ADDR_PART = /^[\u4e00-\u9fff0-9]{1,24}$/;
async function addr(url) {
  const county = url.searchParams.get('county') || '';
  const dist = url.searchParams.get('dist') || '';
  const street = url.searchParams.get('street') || '';
  if (!ADDR_PART.test(county) || !ADDR_PART.test(street) || (dist && !ADDR_PART.test(dist))) return json({ error: 'county、street（中文、數字）' }, 400);
  try {
    const { j, host } = await overpassFetch(addrQuery(county, dist || null, street), 8000, false);
    const pts = (j.elements || []).map((e) => ({ hn: e.tags?.['addr:housenumber'], lon: e.lon ?? e.center?.lon, lat: e.lat ?? e.center?.lat })).filter((p) => p.hn && p.lon);
    return new Response(JSON.stringify({ pts, src: host }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
}

// 路線規劃備援：只轉送 OSRM 格式的路線查詢到兩台免費路線伺服器；不快取、不記錄
// 與 server.js 的 ROUTE_PATH 相同（測試會比對）
const ROUTE_PATH = /^\/route\/v1\/driving\/[0-9.,;-]{7,3000}\?[A-Za-z0-9_=&.,;-]{0,3000}$/;
const ROUTERS = ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car'];
async function route(url) {
  const path = url.searchParams.get('p') || '';
  if (!ROUTE_PATH.test(path)) return json({ error: '路線查詢格式不對' }, 400);
  let last = '';
  for (const [i, base] of ROUTERS.entries()) {
    try {
      const r = await fetch(base + path, { headers: { 'user-agent': 'F14-navigation/1.0 (+https://f14-1vl.pages.dev)' }, signal: AbortSignal.timeout(i ? 8000 : 5000) });
      const text = await r.text();
      const j = JSON.parse(text);
      if (j.code === 'Ok' || j.code === 'NoRoute' || i === ROUTERS.length - 1) return new Response(text, { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
      last = j.code;
    } catch (e) {
      last = String(e.message || e);
    }
  }
  return json({ error: last }, 502);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === '/api/status') return json({ edge: true, source: '高速公路局 + 公路局', live: true, cameras: 0 });
      if (p === '/api/osm') return await osm(url);
      if (p === '/api/gmaps') return await gmaps(url);
      if (p === '/api/geo') return await geo(url);
      if (p === '/api/addr') return await addr(url);
      if (p === '/api/route') return await route(url);
      const m = /^\/raw\/(fw|thb|thbcctv|moi)\/(.+)$/.exec(p);
      if (m) return await raw(m[1], m[2]);
      if (p.startsWith('/api/')) return json({ error: 'Cloudflare 版不提供此功能' }, 404);
      return env.ASSETS.fetch(req);
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  },
};
