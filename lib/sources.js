// 交通資料來源
//   高速公路局（免金鑰）：所有國道
//   公路局（免金鑰）：省道與快速公路，含蘇花改、台 74
//   TDX（選用）：需 TDX_CLIENT_ID / TDX_CLIENT_SECRET，可另加國道事件與縣市道路
import { gunzipSync } from 'node:zlib';
import { parseXML, rootContent } from './xml.js';
import { normalizeVDs, normalizeIncidents, normalizeETag, normalizeCCTV } from './normalize.js';

const env = process.env;

// ---------------------------------------------------------------- 快取
class Cache {
  constructor() {
    this.map = new Map();
  }
  async get(key, ttlMs, loader) {
    const c = this.map.get(key);
    if (c?.data && Date.now() - c.t < ttlMs) return c.data;
    if (c?.pending) return c.pending;
    const pending = loader()
      .then((data) => {
        this.map.set(key, { t: Date.now(), data });
        return data;
      })
      .catch((e) => {
        if (c?.data) {
          this.map.set(key, { t: c.t, data: c.data }); // 失敗時沿用舊資料
          return c.data;
        }
        this.map.delete(key);
        throw e;
      });
    this.map.set(key, { ...(c || { t: 0 }), pending });
    return pending;
  }
}

// ---------------------------------------------------------------- MOTC 2.0 XML 來源（免金鑰）
/**
 * 通用的「即時路況資料標準 v2.0」XML 來源。
 * files: { vd, vdLive, etag, etagPair, etagLive, cctv }（完整網址）
 */
export function motcXmlSource({ name, cls, prefix, files }) {
  const cache = new Cache();
  const status = {};

  async function fetchFile(key) {
    const url = files[key];
    if (!url) throw new Error(`${name} 未提供 ${key}`);
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'f14-navigation', 'accept-encoding': 'gzip' }, signal: AbortSignal.timeout(45_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let buf = Buffer.from(await r.arrayBuffer());
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
      const data = rootContent(parseXML(buf.toString('utf8')));
      status[key] = { ok: true, url, at: new Date().toISOString() };
      return data;
    } catch (e) {
      status[key] = { ok: false, url, error: String(e.message || e), at: new Date().toISOString() };
      throw new Error(`${name} ${key} 取得失敗（${e.message}）`);
    }
  }
  // 兩個來源都規定：重複擷取間隔不得小於 60 秒
  const file = (key, ttl) => cache.get(key, Math.max(ttl, 60_000), () => fetchFile(key));
  const tag = (arr) => arr.map((x) => ({ ...x, id: `${prefix}:${x.id}` }));

  return {
    name,
    status,
    async vds() {
      const [s, l] = await Promise.all([file('vd', 12 * 3600_000), file('vdLive', 60_000)]);
      return normalizeVDs(s, l, cls);
    },
    async etag() {
      if (!files.etagLive) return [];
      const [g, p, l] = await Promise.all([
        file('etag', 12 * 3600_000),
        files.etagPair ? file('etagPair', 12 * 3600_000).catch(() => null) : null,
        file('etagLive', 120_000),
      ]);
      return tag(normalizeETag(g, p, l));
    },
    async cctv() {
      if (!files.cctv) return [];
      return normalizeCCTV(await file('cctv', 12 * 3600_000));
    },
    async incidents() {
      return [];
    },
  };
}

/** 高速公路局：所有國道 */
export function freewaySource() {
  const b = env.FREEWAY_BASE || 'https://tisvcloud.freeway.gov.tw/history/motc20';
  return motcXmlSource({
    name: '高速公路局',
    cls: 'freeway',
    prefix: 'FW',
    files: {
      vd: `${b}/VD.xml`,
      vdLive: `${b}/VDLive.xml`,
      etag: `${b}/ETag.xml`,
      etagPair: `${b}/ETagPair.xml`,
      etagLive: `${b}/ETagPairLive.xml`,
      cctv: `${b}/CCTV.xml`,
    },
  });
}

/** 公路局：省道與快速公路（含蘇花改台 9 線、台 74 線） */
export function highwaySource() {
  const b = env.HIGHWAY_BASE || 'https://thbapp.thb.gov.tw/opendata';
  return motcXmlSource({
    name: '公路局',
    cls: 'highway',
    prefix: 'THB',
    files: {
      vd: `${b}/vd/info/VDList.xml`,
      vdLive: `${b}/vd/one/VDLiveList.xml`,
      etag: `${b}/etag/info/ETagList.xml`,
      etagPair: `${b}/etag/info/ETagPairList.xml`,
      etagLive: `${b}/etagpair/five/ETagPairLive.xml`,
      cctv: env.HIGHWAY_CCTV_URL || 'https://cctv-maintain.thb.gov.tw/opendataCCTVs.xml',
    },
  });
}

/** 合併多個來源：任一來源失敗不影響其他來源 */
export function combinedSource(sources) {
  const merge = (fn) => async () => {
    const res = await Promise.allSettled(sources.map((s) => s[fn]()));
    const ok = res.filter((r) => r.status === 'fulfilled');
    if (!ok.length) throw res[0].reason;
    return ok.flatMap((r) => r.value);
  };
  return {
    name: sources.map((s) => s.name).join(' + '),
    get status() {
      return Object.fromEntries(sources.map((s) => [s.name, s.status]));
    },
    vds: merge('vds'),
    etag: merge('etag'),
    cctv: merge('cctv'),
    incidents: merge('incidents'),
  };
}

// ---------------------------------------------------------------- TDX（選用）
export function tdxSource() {
  const BASE = env.TDX_BASE || 'https://tdx.transportdata.tw/api/basic';
  const AUTH = env.TDX_AUTH_URL || 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
  const CITIES = (env.TDX_CITIES || '').split(',').map((s) => s.trim()).filter(Boolean);
  const EVENT_PATH = env.TDX_EVENT_PATH || '/v1/Traffic/RoadEvent/LiveEvent/Freeway';
  const cache = new Cache();
  const status = {};
  let token = null;
  let exp = 0;

  async function getToken() {
    if (token && Date.now() < exp - 60_000) return token;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: env.TDX_CLIENT_ID, client_secret: env.TDX_CLIENT_SECRET });
    const r = await fetch(AUTH, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    if (!r.ok) throw new Error(`TDX 認證失敗 ${r.status}`);
    const j = await r.json();
    token = j.access_token;
    exp = Date.now() + (j.expires_in || 3600) * 1000;
    return token;
  }
  const get = (path, ttl) =>
    cache.get(path, ttl, async () => {
      const r = await fetch(`${BASE}${path}${path.includes('?') ? '&' : '?'}%24format=JSON`, { headers: { authorization: `Bearer ${await getToken()}` } });
      status[path] = { ok: r.ok, code: r.status, at: new Date().toISOString() };
      if (!r.ok) throw new Error(`TDX ${path} 回應 ${r.status}`);
      return r.json();
    });

  return {
    name: `交通部 TDX${CITIES.length ? '（國道 + ' + CITIES.join('、') + '）' : ''}`,
    status,
    async vds() {
      const src = [{ cls: 'freeway', s: '/v2/Road/Traffic/VD/Freeway', l: '/v2/Road/Traffic/Live/VD/Freeway' }];
      for (const c of CITIES) src.push({ cls: 'city', s: `/v2/Road/Traffic/VD/City/${c}`, l: `/v2/Road/Traffic/Live/VD/City/${c}` });
      const parts = await Promise.all(
        src.map(async (x) => {
          try {
            const [s, l] = await Promise.all([get(x.s, 12 * 3600_000), get(x.l, 55_000)]);
            return normalizeVDs(s, l, x.cls);
          } catch {
            return [];
          }
        }),
      );
      return parts.flat();
    },
    async etag() {
      const [g, p, l] = await Promise.all([
        get('/v2/Road/Traffic/ETag/Freeway', 12 * 3600_000),
        get('/v2/Road/Traffic/ETagPair/Freeway', 12 * 3600_000).catch(() => null),
        get('/v2/Road/Traffic/Live/ETag/Freeway', 120_000),
      ]);
      return normalizeETag(g, p, l);
    },
    async cctv() {
      return normalizeCCTV(await get('/v2/Road/Traffic/CCTV/Freeway', 12 * 3600_000));
    },
    async incidents() {
      return normalizeIncidents(await get(EVENT_PATH, 55_000));
    },
  };
}

export function createSource() {
  const list = [freewaySource()];
  if (env.HIGHWAY !== '0') list.push(highwaySource());
  if (env.TDX_CLIENT_ID && env.TDX_CLIENT_SECRET) list.push(tdxSource()); // 選用：事件、縣市道路
  return combinedSource(list);
}
