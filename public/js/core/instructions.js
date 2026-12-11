// OSRM 轉向指示 → 中文
import { roadLabel } from './roads.js';
const MOD = {
  left: '左轉',
  right: '右轉',
  'slight left': '靠左',
  'slight right': '靠右',
  'sharp left': '大幅左轉',
  'sharp right': '大幅右轉',
  straight: '直行',
  uturn: '迴轉',
};
const SIDE = { left: '左', 'slight left': '左', 'sharp left': '左', right: '右', 'slight right': '右', 'sharp right': '右' };

export function roadName(step) {
  const n = step.name || '';
  const ref = step.ref ? step.ref.split(';')[0] : '';
  // 道路代號念成「台3線」「縣129線」「國1」，不要只有數字
  let label = ref ? roadLabel(ref, n) : '';
  if (/^[台縣]\d/.test(label)) label += '線';
  if (n && label && !n.includes(label) && label !== n) return `${n}（${label}）`;
  return n || label || '';
}

export function instruction(step) {
  const m = step.maneuver || {};
  const mod = m.modifier;
  const name = roadName(step);
  const to = name ? `進入${name}` : '';
  const dest = step.destinations ? `往${step.destinations.split(':').pop().trim()}` : '';
  switch (m.type) {
    case 'depart':
      return `出發${name ? `，沿${name}行駛` : ''}`;
    case 'arrive':
      return '抵達目的地';
    case 'turn':
    case 'end of road':
      return `${m.type === 'end of road' ? '路底' : ''}${MOD[mod] || '轉彎'}${to ? '，' + to : ''}`;
    case 'new name':
      return `繼續直行${to ? '，' + to : ''}`;
    case 'continue':
      return `${mod && mod !== 'straight' ? MOD[mod] : '繼續直行'}${to ? '，' + to : ''}`;
    case 'merge':
      return `${SIDE[mod] ? `靠${SIDE[mod]}` : ''}匯入${name || '主線'}`;
    case 'on ramp':
      return `${SIDE[mod] ? `靠${SIDE[mod]}` : ''}駛入匝道${dest ? '，' + dest : to ? '，' + to : ''}`;
    case 'off ramp':
      return `${SIDE[mod] ? `靠${SIDE[mod]}` : ''}由出口下交流道${dest ? '，' + dest : to ? '，' + to : ''}`;
    case 'fork':
      return `岔路${SIDE[mod] ? `靠${SIDE[mod]}` : ''}${dest ? '，' + dest : to ? '，' + to : ''}`;
    case 'roundabout':
    case 'rotary':
      return `進入圓環，於第 ${m.exit || 1} 個出口離開${to ? '，' + to : ''}`;
    case 'exit roundabout':
    case 'exit rotary':
      return `離開圓環${to ? '，' + to : ''}`;
    default:
      return `${MOD[mod] || '繼續行駛'}${to ? '，' + to : ''}`;
  }
}

export function fmtDist(m) {
  if (m >= 1000) return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} 公里`;
  return `${Math.max(10, Math.round(m / 10) * 10)} 公尺`;
}

export function fmtDur(s) {
  s = Math.max(0, Math.round(s / 60));
  if (s < 60) return `${s} 分`;
  return `${Math.floor(s / 60)} 小時 ${s % 60} 分`;
}

export function fmtClock(d) {
  return d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' });
}
