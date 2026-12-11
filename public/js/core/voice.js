// 語音播報頻率：高速公路／快速道路車速快，要提早多次提醒；
// 市區轉彎多、測速照相多，每件事只講一次、而且要講在需要的時候，避免一路講不停

/** 這一步是不是高速公路、快速道路（國道、台61～台88 快速公路、匝道） */
export function isHighwayStep(step) {
  if (!step) return false;
  const t = `${step.name || ''} ${step.ref || ''}`;
  if (/國道|高速公路|快速公路|快速道路|交流道|系統|匝道|高架|國\s*\d/.test(t)) return true;
  // 快速公路編號：台61～台88（OSM 的 ref 可能只寫數字）
  return /(?:^|[;\s台])(6[1-8]|7[2-8]|8[2-8])(?:[;\s線甲乙]|$)/.test(String(step.ref || ''));
}

/** 不用講的步驟：只是路名改變、直直往前開（畫面上仍會顯示） */
export function isSilentStep(step) {
  const m = step?.maneuver || {};
  if (m.type === 'depart' || m.type === 'notification') return true;
  if (m.type === 'new name') return true;
  if (m.type === 'continue' && (!m.modifier || m.modifier === 'straight')) return true;
  return false;
}

/** 轉彎提醒距離（公尺）：高速公路 1 公里、300 公尺、到了；市區只在 150 公尺前講一次 */
export function turnThresholds(highway) {
  return highway ? [1000, 300, 60] : [150];
}

/** 測速提醒距離：快速道路兩次；市區只在 250 公尺前講一次 */
export function cameraDistances(c, highway) {
  if ((c.limit || 0) >= 80 || highway) return [1000, 500];
  return [250];
}

/**
 * 超速提醒：快速道路超過就提醒；市區超過 5 公里以上才提醒（避免在速限附近一直叫）。
 * 重複提醒間隔：快速道路 8 秒、市區 15 秒
 */
export function overSpeedRule(highway) {
  return highway ? { margin: 0, repeatMs: 8000 } : { margin: 5, repeatMs: 15000 };
}
