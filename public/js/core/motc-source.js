// 交通部「即時路況資料標準 v2.0」XML 來源（免金鑰）：高速公路局、公路局。
// 伺服器版（Node）與 Cloudflare 版（在手機上解析）共用這份程式，
// 只差在「怎麼把檔案抓下來」（fetchText）。
import { parseXML, rootContent } from './xml.js';
import { normalizeVDs, normalizeETag, normalizeCCTV, normalizeVCMS, normalizeCMS } from './normalize.js';

/** 簡單快取：同一檔案同時只抓一次；失敗時沿用舊資料 */
export class Cache {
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
          this.map.set(key, { t: c.t, data: c.data });
          return c.data;
        }
        this.map.delete(key);
        throw e;
      });
    this.map.set(key, { ...(c || { t: 0 }), pending });
    return pending;
  }
}

/** 兩個機關的檔案位置（相對路徑）；base 可換成代理網址 */
export function freewayFiles(base) {
  return {
    vd: `${base}/VD.xml`,
    vdLive: `${base}/VDLive.xml`,
    etag: `${base}/ETag.xml`,
    etagPair: `${base}/ETagPair.xml`,
    etagLive: `${base}/ETagPairLive.xml`,
    cctv: `${base}/CCTV.xml`,
    // 電子看板：高公局若沒有這兩個檔案，會自動略過
    cms: `${base}/CMS.xml`,
    cmsLive: `${base}/CMSLive.xml`,
  };
}
export function highwayFiles(base, cctvUrl) {
  return {
    vd: `${base}/vd/info/VDList.xml`,
    vdLive: `${base}/vd/one/VDLiveList.xml`,
    etag: `${base}/etag/info/ETagList.xml`,
    etagPair: `${base}/etag/info/ETagPairList.xml`,
    etagLive: `${base}/etagpair/five/ETagPairLive.xml`,
    cctv: cctvUrl,
    vcms: `${base}/new/info/VCMSList.xml`,
    cms: `${base}/cms/info/CMSList.xml`,
    cmsLive: `${base}/cms/two/CMSLiveList.xml`,
  };
}

/**
 * files: { vd, vdLive, etag, etagPair, etagLive, cctv }（完整網址）
 * fetchText(url) → Promise<string>
 */
export function motcXmlSource({ name, cls, prefix, files, fetchText }) {
  const cache = new Cache();
  const status = {};

  async function fetchFile(key) {
    const url = files[key];
    if (!url) throw new Error(`${name} 未提供 ${key}`);
    try {
      const data = rootContent(parseXML(await fetchText(url)));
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
    /** 施工／管制公告與電子看板內容；任何一個檔案拿不到就略過 */
    async notices() {
      const [ev, signs] = await Promise.all([
        files.vcms ? file('vcms', 120_000).then(normalizeVCMS).catch(() => []) : [],
        files.cms && files.cmsLive
          ? Promise.all([file('cms', 12 * 3600_000), file('cmsLive', 120_000)])
              .then(([i, l]) => normalizeCMS(i, l))
              .catch(() => [])
          : [],
      ]);
      return [...ev, ...signs].map((x) => ({ ...x, id: `${prefix}:${x.id}` }));
    },
  };
}

/** 合併多個來源：任一來源失敗不影響其他來源 */
export function combinedSource(sources) {
  const merge = (fn) => async () => {
    const res = await Promise.allSettled(sources.map((s) => (s[fn] ? s[fn]() : Promise.resolve([]))));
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
    notices: merge('notices'),
  };
}
