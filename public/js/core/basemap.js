// 地圖底圖：只用免費、免金鑰、手機直接向來源讀取的圖（App 不另外存、不轉發）。
// 國土測繪中心「臺灣通用電子地圖」(EMAP)、「正射影像」(PHOTO2)，加上 OpenStreetMap。
// 深色地圖 = 國土測繪中心地圖在手機上用 CSS 反轉顏色（CARTO 深色版自 2026 起要金鑰，不用）。

const NLSC = (layer) => `https://wmts.nlsc.gov.tw/wmts/${layer}/default/GoogleMapsCompatible/{z}/{y}/{x}`;
const NLSC_ATTR = '&copy; 內政部國土測繪中心';

export const BASEMAPS = {
  emap: { label: '台灣電子地圖', url: NLSC('EMAP'), attribution: NLSC_ATTR, maxNativeZoom: 19 },
  dark: { label: '深色（夜間）', url: NLSC('EMAP'), attribution: NLSC_ATTR, maxNativeZoom: 19, className: 'tiles-dark' },
  photo: { label: '衛星照片', url: NLSC('PHOTO2'), attribution: NLSC_ATTR, maxNativeZoom: 19 },
  osm: { label: 'OpenStreetMap', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '&copy; OpenStreetMap', maxNativeZoom: 19 },
};

// 使用者可選的項目（auto = 白天台灣電子地圖、天黑自動換深色）
export const BASEMAP_CHOICES = [
  ['auto', '自動（白天一般、晚上深色）'],
  ['emap', '台灣電子地圖'],
  ['dark', '深色（夜間）'],
  ['photo', '衛星照片'],
  ['osm', 'OpenStreetMap'],
];

const rad = Math.PI / 180;

// 日出日落（NOAA 簡化公式，誤差約 1～2 分鐘）。回傳當天 UTC 的毫秒時間；極區沒有日出日落回傳 null。
export function sunTimes(lat, lon, date = new Date()) {
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const n = (day - Date.UTC(2000, 0, 1, 12)) / 864e5 + 0.5; // 當天正午附近的儒略日偏移
  const M = (357.5291 + 0.98560028 * n) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lam = (M + C + 180 + 102.9372) % 360;
  const decl = Math.asin(Math.sin(lam * rad) * Math.sin(23.44 * rad));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
  if (cosH < -1 || cosH > 1) return null;
  const H = Math.acos(cosH) / rad;
  const eqt = -1.9148 * Math.sin(M * rad) - 0.02 * Math.sin(2 * M * rad) + 2.4657 * Math.sin(2 * lam * rad); // 均時差（度）
  const noon = 12 - lon / 15 - eqt / 15; // UTC 小時
  return { rise: day + (noon - H / 15) * 36e5, set: day + (noon + H / 15) * 36e5 };
}

// 天黑了沒（日落後到日出前）。沒有位置時用台灣中部。
export function isNight(date = new Date(), lat = 23.7, lon = 120.9) {
  const t = sunTimes(lat, lon, date);
  if (!t) return false;
  const now = date.getTime();
  return now < t.rise || now > t.set;
}

// 使用者選項 + 是否天黑 → 實際要顯示的底圖
export function resolveBasemap(choice, night) {
  if (choice === 'auto' || !BASEMAPS[choice]) return night ? 'dark' : 'emap';
  return choice;
}
