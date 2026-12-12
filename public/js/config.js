// 可調整設定。外部服務端點可改成自架伺服器。
// 這一版的版本號：必須跟 sw.js 的 VERSION 一樣（測試會檢查）
export const APP_VERSION = 'f14-v79';

export const CONFIG = {
  osrmUrl: 'https://router.project-osrm.org', // 路徑規劃（OSRM）
  osrmBackupUrl: 'https://routing.openstreetmap.de/routed-car', // 路徑規劃備援（FOSSGIS，免費、OSRM 同格式）
  nominatimUrl: 'https://nominatim.openstreetmap.org', // 地址搜尋（門牌）
  photonUrl: 'https://photon.komoot.io/api/', // 地標、店名搜尋（免金鑰）
  overpassUrl: 'https://overpass-api.de/api/interpreter', // 隧道（OSM）
  weatherUrl: 'https://api.open-meteo.com/v1/forecast', // 天氣（免金鑰）
  vdApi: 'api/vd', // 本專案 server.js 提供的 TDX 即時車流代理

  warnLeadSeconds: 600, // 提早 10 分鐘預警塞車
  minSavingSeconds: 120, // 替代路線至少省 2 分鐘才建議改道
  trafficRefreshMs: 60_000, // 路況每 60 秒更新
  weatherRefreshMs: 600_000, // 天氣每 10 分鐘更新
  offRouteMeters: 60, // 偏離路線判定
  tunnelAdviceMeters: [2000, 500], // 進隧道前 2 km、500 m 播報車道建議
  lane0IsLeft: true, // TDX LaneID 0 = 內側（左）車道
  tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
};
