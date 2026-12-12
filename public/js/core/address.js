// 台灣地址處理：把「臺中市北區三民路三段129號5樓」拆成 縣市／區／路段／門牌，
// 讓免費的 OpenStreetMap 地址搜尋（Nominatim）用「分欄位查詢」找得到門牌；
// 整串中文直接丟給 Nominatim 常常一筆都找不到（中文沒有空格，它斷不了詞）

const FULL = '０１２３４５６７８９';

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 中文數字 → 阿拉伯數字字串：「二十八」「一百一十」→ 位值；「二八」「一一〇」→ 逐字 */
export function cnNum(t) {
  if (!/[十百千]/.test(t)) return [...t].map((c) => CN_DIGIT[c] ?? '').join('');
  let n = 0;
  let cur = 0;
  for (const c of t) {
    if (c in CN_DIGIT) cur = CN_DIGIT[c];
    else {
      const u = { 十: 10, 百: 100, 千: 1000 }[c];
      n += (cur || (u === 10 ? 1 : 0)) * u;
      cur = 0;
    }
  }
  return String(n + cur);
}

/** 全形數字轉半形、去空白、「台」統一成「臺」（OpenStreetMap 的縣市名用「臺」） */
export function normalizeQuery(q) {
  return String(q || '')
    .replace(/[０-９]/g, (c) => String(FULL.indexOf(c)))
    // 巷、弄、號、樓、鄰、之 前後的中文數字 → 阿拉伯數字（語音輸入、手寫常見「110巷二八號」「三樓之一」）；「三段」不動
    .replace(/[零〇一二兩三四五六七八九十百千]+(?=[巷弄號樓鄰])/g, cnNum)
    .replace(/之([零〇一二兩三四五六七八九十]+)/g, (_, n) => `之${cnNum(n)}`)
    .replace(/\s+/g, ' ')
    .trim()
    // 開頭的郵遞區號（970、10491、970-01），後面接縣市名才算：Google、信封上的地址常帶，搜尋時去掉（「101大樓」不動）
    .replace(/^\d{3}(?:\d{2,3})?(?:-\d{2})?\s*(?=[\u4e00-\u9fff]{2}[市縣])/, '');
}
export const toTai = (s) => s.replace(/台(?=[北中南東灣])/g, '臺');

const COUNTY = '(?:臺北|台北|新北|桃園|臺中|台中|臺南|台南|高雄|基隆|新竹|嘉義)市|(?:新竹|苗栗|彰化|南投|雲林|嘉義|屏東|宜蘭|花蓮|臺東|台東|澎湖|金門|連江)縣';
// 區／鄉／鎮／市：「前鎮區」「鳳山區」這種名字裡有鎮、山的，要吃到最後的「區」
// 村／里（＋鄰）：Google 地址常寫「花蓮市主農里中正路…」，村里不是路名的一部分，拆出來不用
const DIST = '[^\\d市縣]{1,3}?(?:區|鄉|鎮|市)(?!區)';
const ROAD = '[^\\d]+?(?:路|街|大道|公路)(?:[一二三四五六七八九十]+段)?';
const RE = new RegExp(
  `^(?<county>${COUNTY})?(?<dist>${DIST})?(?:(?<village>[^\\d市縣區鄉鎮]{1,3}?[村里])(?:\\d+鄰)?)?(?<road>${ROAD})(?:(?<lane>\\d+)巷)?(?:(?<alley>\\d+)弄)?(?:(?<no>\\d+)(?:-\\d+)?(?:之\\d+)?號?)?(?<rest>.*)$`,
);

/**
 * 拆台灣地址。不是地址（例如「中友百貨」）回傳 null。
 * @returns {{county?:string, dist?:string, road:string, lane?:string, alley?:string, no?:string}|null}
 */
// 縣市簡寫：「彰化旭光路190號」「台中公益路」→ 補上縣／市（新竹、嘉義分縣和市，不猜）
const SHORT_COUNTY = { 臺北: '臺北市', 新北: '新北市', 桃園: '桃園市', 臺中: '臺中市', 臺南: '臺南市', 高雄: '高雄市', 基隆: '基隆市',
  苗栗: '苗栗縣', 彰化: '彰化縣', 南投: '南投縣', 雲林: '雲林縣', 屏東: '屏東縣', 宜蘭: '宜蘭縣', 花蓮: '花蓮縣', 臺東: '臺東縣', 澎湖: '澎湖縣', 金門: '金門縣' };
export function expandShortCounty(s) {
  const m = s.match(/^(臺北|新北|桃園|臺中|臺南|高雄|基隆|苗栗|彰化|南投|雲林|屏東|宜蘭|花蓮|臺東|澎湖|金門)(?![市縣])/);
  return m ? SHORT_COUNTY[m[1]] + s.slice(m[1].length) : s;
}

export function parseTwAddress(q) {
  const s = expandShortCounty(toTai(normalizeQuery(q)).replace(/\s/g, '').replace(/^\d{3,6}(?=\D)/, '')); // 去郵遞區號
  const m = s.match(RE);
  if (!m) return null;
  const g = m.groups;
  // 至少要有縣市或區，或有門牌號碼，才當成地址（避免把「XX路口的店」之類當地址）
  if (!g.county && !g.dist && !g.no) return null;
  // 路名裡不能還夾著縣市名稱（拆錯了）；「縣民大道」「市府路」這種沒關係
  if (new RegExp(COUNTY).test(g.road)) return null;
  const out = { road: g.road };
  for (const k of ['county', 'dist', 'lane', 'alley', 'no']) if (g[k]) out[k] = g[k];
  return out;
}

/** 地址的完整中文寫法（顯示用） */
export function addressText(a) {
  return [a.county, a.dist, a.road, a.lane && `${a.lane}巷`, a.alley && `${a.alley}弄`, a.no && `${a.no}號`].filter(Boolean).join('');
}

/** Nominatim 回傳 → 台灣習慣的名稱：「臺中市北區三民路三段129號」或「中友百貨（臺中市北區）」 */
export function labelFromNominatim(r) {
  const a = r.address || {};
  const city = a.city || a.county || a.state || '';
  const dist = a.suburb || a.town || a.city_district || a.district || '';
  const no = a.house_number ? (/號$/.test(a.house_number) ? a.house_number : `${a.house_number}號`) : '';
  const addr = `${city}${dist}${a.road || ''}${no}`;
  const name = r.name && r.name !== a.road && r.name !== a.house_number ? r.name : '';
  if (name) return { name, detail: addr || r.display_name };
  return { name: addr || r.display_name, detail: '' };
}

/** Photon 回傳 → 同上格式 */
export function labelFromPhoton(f) {
  const p = f.properties || {};
  const city = p.city || p.county || p.state || '';
  const dist = p.district && p.district !== city ? p.district : '';
  const no = p.housenumber ? (/號$/.test(p.housenumber) ? p.housenumber : `${p.housenumber}號`) : '';
  const addr = `${city}${dist}${p.street || ''}${no}`;
  if (p.name) return { name: p.name, detail: addr };
  return { name: addr, detail: '' };
}

/** 語音輸入的句子 → 目的地：去掉「導航到」「我要去」「帶我去」等開頭、句尾的語助詞和標點 */
export function destFromSpeech(text) {
  return String(text || '')
    .trim()
    .replace(/^(請|幫我)?(導航|開車|帶我|載我|我要|我想)?(到|去|前往|回)+/, '')
    .replace(/^(導航|前往)/, '')
    .replace(/[。．.，,！!？?\s]+$/g, '')
    .replace(/(好了|謝謝|吧|喔|啊)$/, '')
    .trim();
}

// ---------------------------------------------------------------- 門牌推算
// OpenStreetMap 在台灣很多門牌沒有登錄。找不到你要的號碼時，抓同一鄉鎮區、同一條路已登錄的門牌，
// 依「單雙號同一側、號碼越大越往後」推算位置，比直接帶到整條路的中間準很多。

/** 地址欄位只允許中文、數字（拿來組 Overpass 查詢，不能夾帶其他語法） */
export const validAddrPart = (s) => typeof s === 'string' && /^[一-鿿0-9]{1,24}$/.test(s);

/** 某縣市（＋鄉鎮區）裡、某條路（含巷弄）上所有有門牌號碼的地點（與 _worker.js、server.js 的 addrQuery 相同） */
export function addrQuery(county, dist, street) {
  const area = dist
    ? `area["name"="${county}"]["admin_level"="4"]->.c;area["name"="${dist}"]["admin_level"="7"](area.c)->.a;`
    : `area["name"="${county}"]["admin_level"="4"]->.a;`;
  return `[out:json][timeout:20];${area}nwr(area.a)["addr:street"="${street}"]["addr:housenumber"];out center tags 400;`;
}

/** 「123」「123號」「123-1」「123之1」→ { n: 123, sub: '1' }；看不懂回傳 null */
export function houseNo(s) {
  const m = String(s || '').trim().match(/^(\d+)(?:\s*(?:-|之)\s*(\d+))?\s*號?/);
  return m ? { n: Number(m[1]), sub: m[2] || null } : null;
}

/**
 * 在同一條路的已知門牌裡找 / 推算 no 號的位置。
 * @param {{hn:string, lon:number, lat:number}[]} pts
 * @param {string} no 例如 "300"、"300-1"
 * @returns {{lon:number, lat:number, exact:boolean, from?:string[]}|null}
 */
export function locateHouse(pts, no) {
  const want = houseNo(no);
  if (!want) return null;
  const list = pts.map((p) => ({ ...p, h: houseNo(p.hn) })).filter((p) => p.h && Number.isFinite(p.lon) && Number.isFinite(p.lat));
  if (!list.length) return null;
  const exact = list.find((p) => p.h.n === want.n && p.h.sub === want.sub) || (!want.sub ? null : list.find((p) => p.h.n === want.n && !p.h.sub));
  if (exact) return { lon: exact.lon, lat: exact.lat, exact: exact.h.sub === want.sub, from: [exact.hn] };
  const same = list.find((p) => p.h.n === want.n); // 要 300 號，只有 300之1 號
  if (same) return { lon: same.lon, lat: same.lat, exact: false, from: [same.hn] };
  // 同一側（單號／雙號）優先；同一側沒有才用另一側
  const side = list.filter((p) => p.h.n % 2 === want.n % 2);
  const use = side.length ? side : list;
  const lo = use.filter((p) => p.h.n < want.n).sort((a, b) => b.h.n - a.h.n)[0];
  const hi = use.filter((p) => p.h.n > want.n).sort((a, b) => a.h.n - b.h.n)[0];
  if (lo && hi) {
    const t = (want.n - lo.h.n) / (hi.h.n - lo.h.n);
    return { lon: lo.lon + (hi.lon - lo.lon) * t, lat: lo.lat + (hi.lat - lo.lat) * t, exact: false, from: [lo.hn, hi.hn] };
  }
  const near = lo || hi; // 只有一邊：用最接近的號碼
  return { lon: near.lon, lat: near.lat, exact: false, from: [near.hn] };
}

/** Nominatim 結果是不是在指定的鄉鎮區（羅東鎮的地址不能跑到冬山鄉） */
export function inDistrict(r, dist) {
  if (!dist) return true;
  const a = r.address || {};
  const names = [a.suburb, a.town, a.city, a.village, a.city_district, a.district, a.municipality].filter(Boolean).map(toTai);
  return names.includes(toTai(dist));
}
