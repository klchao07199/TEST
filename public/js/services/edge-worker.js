// Cloudflare 版：在手機背景執行緒下載並解析交通部 XML（不卡畫面）。
// Cloudflare 只負責轉送原始檔案（/raw/...），解析與篩選都在這裡做。
import { motcXmlSource, combinedSource, freewayFiles, highwayFiles } from '../core/motc-source.js';
import { inBBox } from '../core/normalize.js';

async function fetchText(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45_000);
  try {
    const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      // 檔案本身是 gzip（非傳輸壓縮）：自己解開
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      return await new Response(stream).text();
    }
    return new TextDecoder('utf-8').decode(buf);
  } finally {
    clearTimeout(timer);
  }
}

// 網站根目錄（相對於本檔位置 js/services/）
const ROOT = new URL('../../', import.meta.url).href;

const source = combinedSource([
  motcXmlSource({ name: '高速公路局', cls: 'freeway', prefix: 'FW', files: freewayFiles(`${ROOT}raw/fw`), fetchText }),
  motcXmlSource({ name: '公路局', cls: 'highway', prefix: 'THB', files: highwayFiles(`${ROOT}raw/thb`, `${ROOT}raw/thbcctv/opendataCCTVs.xml`), fetchText }),
]);

const ops = {
  vd: async (bbox) => (await source.vds()).filter((v) => inBBox(v, bbox)),
  etag: async (bbox) =>
    (await source.etag()).filter((s) => inBBox({ lon: s.from[0], lat: s.from[1] }, bbox) || inBBox({ lon: s.to[0], lat: s.to[1] }, bbox)),
  cctv: async (bbox) => (await source.cctv()).filter((c) => inBBox(c, bbox)),
  notices: async (bbox) => (await source.notices()).filter((v) => inBBox(v, bbox)),
  status: async () => source.status,
};

self.onmessage = async (e) => {
  const { id, op, bbox } = e.data;
  try {
    self.postMessage({ id, ok: true, value: await ops[op](bbox) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err.message || err) });
  }
};
