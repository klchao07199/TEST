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

/**
 * 特殊天氣（要用語音提醒的）：大霧、颱風等級強風、雷雨、豪大雨、路面結冰。
 * 一般叮嚀（夜間、悶熱、小陣風…）不算。回傳要念的短句陣列。
 * 颱風：免費的 Open-Meteo 沒有颱風警報，以風力判斷——平均風 8 級（62 km/h）以上或陣風 10 級（89 km/h）以上。
 */
export function specialWeather(w) {
  const out = [];
  const vis = Number.isFinite(w.visibility) ? w.visibility : null;
  if (w.wind >= 62 || w.gust >= 89) out.push(`颱風等級強風，陣風${Math.max(w.gust || 0, w.wind || 0)}公里`);
  if ([45, 48].includes(w.code) || (vis !== null && vis < 1000)) out.push(vis !== null && vis < 1000 ? `大霧，能見度只有${Math.max(50, Math.round(vis / 50) * 50)}公尺` : '大霧');
  if (w.code >= 95) out.push('雷雨');
  if (w.rain >= 10 || [65, 82].includes(w.code)) out.push('豪大雨');
  if (Number.isFinite(w.temp) && w.temp <= 3) out.push('低溫，路面可能結冰');
  return out;
}

/** 天氣語音：只念溫度、風速、會不會下雨；有特殊天氣才多一句 */
export function weatherSpeech(w) {
  if (!w) return '';
  const prob = Math.max(Number.isFinite(w.precipProb) ? w.precipProb : 0, Number.isFinite(w.soonProb) ? w.soonProb : 0);
  const rain = w.rain > 0 ? '正在下雨' : prob >= 50 ? `可能會下雨，機率${prob}%` : '不會下雨';
  const sp = specialWeather(w);
  return `溫度${w.temp}度，風速${w.wind}公里，${rain}${sp.length ? `。特殊天氣：${sp.join('、')}` : ''}。`;
}
