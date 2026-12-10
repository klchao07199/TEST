// 交通資料來源
//   高速公路局（免金鑰）：所有國道
//   公路局（免金鑰）：省道與快速公路，含蘇花改、台 74
//   TDX（選用）：需 TDX_CLIENT_ID / TDX_CLIENT_SECRET，可另加國道事件與縣市道路
import { gunzipSync } from 'node:zlib';
import { normalizeVDs, normalizeIncidents, normalizeETag, normalizeCCTV } from '../public/js/core/normalize.js';
import { Cache, motcXmlSource, combinedSource, freewayFiles, highwayFiles } from '../public/js/core/motc-source.js';

export { motcXmlSource, combinedSource };

const env = process.env;

/** 下載檔案（自動解開 gzip） */
async function fetchText(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'f14-navigation', 'accept-encoding': 'gzip' }, signal: AbortSignal.timeout(45_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  let buf = Buffer.from(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  return buf.toString('utf8');
}

/** 高速公路局：所有國道 */
export function freewaySource() {
  const b = env.FREEWAY_BASE || 'https://tisvcloud.freeway.gov.tw/history/motc20';
  return motcXmlSource({ name: '高速公路局', cls: 'freeway', prefix: 'FW', files: freewayFiles(b), fetchText });
}

/** 公路局：省道與快速公路（含蘇花改台 9 線、台 74 線） */
export function highwaySource() {
  const b = env.HIGHWAY_BASE || 'https://thbapp.thb.gov.tw/opendata';
  const cctv = env.HIGHWAY_CCTV_URL || 'https://cctv-maintain.thb.gov.tw/opendataCCTVs.xml';
  return motcXmlSource({ name: '公路局', cls: 'highway', prefix: 'THB', files: highwayFiles(b, cctv), fetchText });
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
