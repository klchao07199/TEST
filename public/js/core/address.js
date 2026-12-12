// 台灣地址處理：把「臺中市北區三民路三段129號5樓」拆成 縣市／區／路段／門牌，
// 讓免費的 OpenStreetMap 地址搜尋（Nominatim）用「分欄位查詢」找得到門牌；
// 整串中文直接丟給 Nominatim 常常一筆都找不到（中文沒有空格，它斷不了詞）

const FULL = '０１２３４５６７８９';

/** 全形數字轉半形、去空白、「台」統一成「臺」（OpenStreetMap 的縣市名用「臺」） */
export function normalizeQuery(q) {
  return String(q || '')
    .replace(/[０-９]/g, (c) => String(FULL.indexOf(c)))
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
export function parseTwAddress(q) {
  const s = toTai(normalizeQuery(q)).replace(/\s/g, '').replace(/^\d{3,6}(?=\D)/, ''); // 去郵遞區號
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
