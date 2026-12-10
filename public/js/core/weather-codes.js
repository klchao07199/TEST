// WMO 天氣代碼 → 中文說明與圖示（Open-Meteo 使用）
const TABLE = {
  0: ['晴', '☀️'],
  1: ['大致晴朗', '🌤️'],
  2: ['多雲', '⛅'],
  3: ['陰', '☁️'],
  45: ['霧', '🌫️'],
  48: ['霧淞', '🌫️'],
  51: ['毛毛雨（小）', '🌦️'],
  53: ['毛毛雨', '🌦️'],
  55: ['毛毛雨（大）', '🌧️'],
  56: ['凍毛毛雨', '🌧️'],
  57: ['凍毛毛雨（大）', '🌧️'],
  61: ['小雨', '🌦️'],
  63: ['中雨', '🌧️'],
  65: ['大雨', '🌧️'],
  66: ['凍雨', '🌧️'],
  67: ['凍雨（大）', '🌧️'],
  71: ['小雪', '🌨️'],
  73: ['中雪', '🌨️'],
  75: ['大雪', '❄️'],
  77: ['冰晶', '❄️'],
  80: ['短暫陣雨', '🌦️'],
  81: ['陣雨', '🌧️'],
  82: ['強陣雨', '⛈️'],
  85: ['陣雪', '🌨️'],
  86: ['強陣雪', '❄️'],
  95: ['雷雨', '⛈️'],
  96: ['雷雨伴隨冰雹', '⛈️'],
  99: ['強雷雨伴隨冰雹', '⛈️'],
};

export function describeWeather(code) {
  const [text, icon] = TABLE[code] || ['未知', '❔'];
  return { text, icon };
}

/** 影響行車的天氣提醒 */
export function drivingHint({ code, precipProb, windKmh, visibilityM }) {
  const hints = [];
  if ([45, 48].includes(code) || (visibilityM !== undefined && visibilityM < 1000)) hints.push('能見度低，請開霧燈並拉大車距');
  if (code >= 61 && code <= 67) hints.push('路面濕滑，請減速慢行');
  if (code >= 80 && code <= 82) hints.push('可能有陣雨，留意視線');
  if (code >= 95) hints.push('雷雨天氣，避免山區與易淹水路段');
  if (precipProb >= 70 && !hints.length) hints.push(`降雨機率 ${precipProb}%，建議備妥雨具`);
  if (windKmh >= 50) hints.push('強風，行經橋梁與隧道出口請握穩方向盤');
  return hints;
}
