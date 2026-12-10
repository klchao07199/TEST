// F14 資料檢查頁：在台灣用手機打開，確認高公局 CCTV 影像、國 5／國 4 隧道偵測器的車道資料。
import { parseXML, rootContent } from './core/xml.js';
import { normalizeCCTV, normalizeVDs } from './core/normalize.js';

const out = document.getElementById('out');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const html = [];
const flush = () => (out.innerHTML = html.join(''));
const add = (s) => {
  html.push(s);
  flush();
};

async function load(path) {
  const t0 = performance.now();
  const r = await fetch(path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 80)}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  const text =
    buf[0] === 0x1f && buf[1] === 0x8b
      ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
      : new TextDecoder().decode(buf);
  const data = rootContent(parseXML(text));
  return { data, kb: Math.round(buf.length / 1024), ms: Math.round(performance.now() - t0) };
}

function firstRecord(data, key) {
  const list = Array.isArray(data) ? data : data?.[key];
  return Array.isArray(list) ? list[0] : null;
}

function camGrid(cams) {
  if (!cams.length) return '<div class="bad">沒有找到</div>';
  return (
    '<div class="cams">' +
    cams
      .map((c, i) => {
        const src = c.image || c.stream;
        const id = `img${Math.random().toString(36).slice(2)}`;
        setTimeout(() => {
          const img = document.getElementById(id);
          const st = document.getElementById(`${id}s`);
          if (!img) return;
          // 串流（MJPEG）不會觸發「載入完成」：改成檢查是否已有畫面（naturalWidth > 0）
          let done = false;
          const ok = (how) => {
            if (done) return;
            done = true;
            st.innerHTML = `<span class="ok">✅ 有畫面${how} ${img.naturalWidth}×${img.naturalHeight}</span>`;
          };
          img.onload = () => ok('');
          img.onerror = () => {
            done = true;
            st.innerHTML = '<span class="bad">❌ 影像載入失敗</span>';
          };
          img.src = src;
          const poll = setInterval(() => {
            if (done) return clearInterval(poll);
            if (img.naturalWidth > 0) ok('（串流）');
          }, 500);
          setTimeout(() => {
            clearInterval(poll);
            if (!done) st.innerHTML = '<span class="bad">⏳ 15 秒仍沒有畫面</span>';
          }, 15000);
        }, i * 300);
        return `<div class="cam"><img id="${id}" alt=""><div id="${id}s">載入中…</div><b>${esc(c.road)} ${esc(c.mile)}</b><br>${esc(c.id)}<br><span class="muted">圖：</span><code>${esc(c.image || '（無）')}</code><br><span class="muted">串流：</span><code>${esc(c.stream || '（無）')}</code></div>`;
      })
      .join('') +
    '</div>'
  );
}

/** 每條路平均挑 n 支 */
function spread(list, n) {
  if (list.length <= n) return list;
  const step = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
}

function laneTable(vds, title) {
  if (!vds.length) return `<div class="bad">${esc(title)}：沒有隧道偵測器</div>`;
  const rows = vds
    .slice(0, 40)
    .map(
      (v) =>
        `<tr><td>${esc(v.road)}<br><span class="muted">${esc(v.mile)}</span></td><td>${v.links
          .map((l) => `方向 ${l.bearing ?? '?'}°：` + l.lanes.map((x) => `車道${x.lane}=${x.speed}`).join('、'))
          .join('<br>')}</td></tr>`,
    )
    .join('');
  return `<div class="muted">${esc(title)}：${vds.length} 個（最多列 40 個）。LaneID 0 應為最內側（左）車道。</div><table><tr><th>位置</th><th>各車道車速 km/h</th></tr>${rows}</table>`;
}

(async () => {
  html.length = 0;
  add(`<div class="muted">檢查時間：${new Date().toLocaleString('zh-TW')}</div>`);

  // ---------------- 高公局 CCTV
  add('<h2>① 高公局 CCTV 清單</h2>');
  let fwCams = [];
  try {
    const { data, kb, ms } = await load('raw/fw/CCTV.xml');
    const rec = firstRecord(data, 'CCTVs');
    fwCams = normalizeCCTV(data);
    add(`<div class="ok">✅ 取得 ${fwCams.length} 支（${kb} KB，${ms} ms）</div>`);
    add(`<div class="muted">第一筆原始欄位：</div><code>${esc(JSON.stringify(rec)).slice(0, 900)}</code>`);
    const roads = {};
    for (const c of fwCams) roads[c.road] = (roads[c.road] || 0) + 1;
    add(`<div class="muted">各路線支數：${esc(Object.entries(roads).map(([k, v]) => `${k} ${v}`).join('、'))}</div>`);
    const withImg = fwCams.filter((c) => c.image).length;
    add(`<div class="muted">有靜態圖網址：${withImg} 支；有串流網址：${fwCams.filter((c) => c.stream).length} 支</div>`);
  } catch (e) {
    add(`<div class="bad">❌ ${esc(e.message)}</div>`);
  }

  if (fwCams.length) {
    add('<h2>② 國道 5 號影像（含雪山隧道）</h2>');
    add(camGrid(spread(fwCams.filter((c) => /5/.test(c.road)), 6)));
    add('<h2>②-b 國道 5 號：試試看單張截圖網址（猜測格式）</h2>');
    add(
      camGrid(
        spread(fwCams.filter((c) => /5/.test(c.road) && c.stream), 2).map((c) => ({
          ...c,
          image: c.stream.replace('abs2mjpg/bmjpg', 'abs2jpg/bmjpg'),
        })),
      ),
    );
    add('<h2>③ 國道 4 號影像</h2>');
    add(camGrid(spread(fwCams.filter((c) => /國道4號|國4|^4/.test(c.road) || c.road.includes('4號')), 4)));
    add('<h2>④ 國道 1 號影像（對照）</h2>');
    add(camGrid(spread(fwCams.filter((c) => c.road.includes('1號') || c.road.includes('國1')), 2)));
  }

  // ---------------- 公路局 CCTV（對照）
  add('<h2>⑤ 公路局 蘇花改影像（對照）</h2>');
  try {
    const { data } = await load('raw/thbcctv/opendataCCTVs.xml');
    const cams = normalizeCCTV(data).filter((c) => c.lat > 23.9 && c.lat < 24.6 && c.lon > 121.5 && c.lon < 121.9);
    add(camGrid(spread(cams, 2)));
  } catch (e) {
    add(`<div class="bad">❌ ${esc(e.message)}</div>`);
  }

  // ---------------- 隧道偵測器
  add('<h2>⑥ 高公局隧道偵測器（左右車道）</h2>');
  try {
    const [s, l] = await Promise.all([load('raw/fw/VD.xml'), load('raw/fw/VDLive.xml')]);
    const rec = firstRecord(s.data, 'VDs');
    add(`<div class="muted">VD 靜態第一筆（截斷）：</div><code>${esc(JSON.stringify(rec)).slice(0, 600)}</code>`);
    const vds = normalizeVDs(s.data, l.data, 'freeway');
    const tun = vds.filter((v) => v.loc === 4);
    const byRoad = {};
    for (const v of tun) byRoad[v.road] = (byRoad[v.road] || 0) + 1;
    add(`<div class="ok">✅ 即時偵測器 ${vds.length} 個，其中隧道內 ${tun.length} 個</div>`);
    add(`<div class="muted">隧道偵測器各路線：${esc(Object.entries(byRoad).map(([k, v]) => `${k} ${v}`).join('、') || '（無）')}</div>`);
    add(laneTable(tun.filter((v) => /5/.test(v.road)), '國道 5 號隧道'));
    add(laneTable(tun.filter((v) => v.road.includes('4號') || v.road.includes('國4')), '國道 4 號隧道'));
  } catch (e) {
    add(`<div class="bad">❌ ${esc(e.message)}</div>`);
  }
  // ---------------- 其他監控參數：國道是否也有
  add('<h2>⑦ 國道其他監控參數（是否存在）</h2>');
  const probes = [
    ['LiveTraffic.xml', '路段即時路況（車速、壅塞等級、GPS 資料來源）'],
    ['Section.xml', '路段基本資料'],
    ['SectionLink.xml', '路段對應'],
    ['CongestionLevel.xml', '壅塞等級定義'],
    ['CMSLive.xml', '資訊可變標誌即時內容'],
    ['CMS.xml', '資訊可變標誌位置'],
    ['News.xml', '最新消息'],
  ];
  for (const [f, label] of probes) {
    try {
      const r = await fetch(`raw/fw/${f}`, { cache: 'no-store' });
      const text = r.ok ? await r.text() : '';
      add(
        r.ok
          ? `<div><span class="ok">✅ ${esc(f)}</span>（${esc(label)}，${Math.round(text.length / 1024)} KB）<br><code>${esc(text.replace(/\s+/g, ' ').slice(0, 500))}</code></div>`
          : `<div><span class="bad">❌ ${esc(f)}</span>（${esc(label)}）HTTP ${r.status}</div>`,
      );
    } catch (e) {
      add(`<div><span class="bad">❌ ${esc(f)}</span> ${esc(e.message)}</div>`);
    }
  }
  add('<h2>完成</h2><div class="muted">請截圖給 F14。</div>');
})();
