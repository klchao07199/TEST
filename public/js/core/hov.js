// 高乘載管制：小客車未滿 3 人（含駕駛）在管制時段不得進入。
// 規則依高速公路局、公路局公告（若官方調整，改這裡的時段即可）：
//   國5：每週日 15–20 時，蘇澳、羅東、宜蘭、頭城交流道「北向入口」管制（坪林以北不管制）
//   台14甲 合歡山 翠峰(18K)–大禹嶺(41.5K)：週六、日 0–8 時；花季（4/11–6/14）週六、日改 6–11 時
// 其他臨時管制（例如連續假期）：公告或路邊看板提到「高乘載」時提醒。
import { timeAtAlong } from './geo.js';
import { roadLabel } from './roads.js';

/** 台灣時間的星期（0=日）、時、分、月、日 */
export function taipeiParts(ms) {
  const d = new Date(ms + 8 * 3600_000);
  return { dow: d.getUTCDay(), h: d.getUTCHours(), m: d.getUTCMinutes(), month: d.getUTCMonth() + 1, date: d.getUTCDate() };
}
const hm = (p) => p.h + p.m / 60;

export const HOV_RULES = [
  {
    id: 'N5',
    name: '國5北上高乘載（週日 15–20 時）',
    short: '國5北上高乘載',
    active(ms) {
      const p = taipeiParts(ms);
      return p.dow === 0 && hm(p) >= 15 && hm(p) < 20;
    },
    // 替代：走台9北宜公路到坪林再上國5；或走台2濱海公路
    bypass: [
      [
        [121.772227, 24.828203], // 礁溪 台9
        [121.723178, 24.904659], // 北宜路八段（坪林前）
      ],
      [
        [121.8605, 24.8968], // 台2 濱海路二段
        [121.923425, 25.008413], // 台2 福隆
      ],
    ],
  },
  {
    id: 'T14A',
    name: '台14甲合歡山高乘載（翠峰–大禹嶺，週六日）',
    short: '合歡山高乘載',
    active(ms) {
      const p = taipeiParts(ms);
      if (p.dow !== 0 && p.dow !== 6) return false;
      const md = p.month * 100 + p.date;
      const flower = md >= 411 && md <= 614;
      return flower ? hm(p) >= 6 && hm(p) < 11 : hm(p) < 8;
    },
    bypass: [], // 沒有替代道路，只能提醒
  },
];

const RAMP_N5 = /(蘇澳|羅東|宜蘭|頭城)交流道/;
const isN5 = (s) => /蔣渭水高速公路/.test(s.name || '') || roadLabel(s.ref, s.name) === '國5';

/**
 * 找出路線經過的高乘載管制點與「你到達那裡的時間」。
 * r: wrapRoute 的結果（raw = OSRM route、index = 路線索引）
 * 回傳 [{ rule, along, at(ms), active }]
 */
export function hovPoints(r, departMs) {
  const steps = (r.raw?.legs || []).flatMap((l) => l.steps || []);
  const out = [];
  const total = steps.reduce((a, s) => a + (s.distance || 0), 0) || 1;
  const k = (r.index?.length || total) / total; // 步驟距離 → 路線索引距離
  const timeAt = (along) => departMs + (r.index ? timeAtAlong(r.index, Math.min(along, r.index.length)) : 0) * 1000;

  // 國5：在宜蘭（頭城以南）上國5，而且往北開
  let along = 0;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const loc = s.maneuver?.location || [0, 0];
    const prev = steps[i - 1];
    const enters = isN5(s) && !(prev && isN5(prev));
    if (enters && loc[1] < 24.87 && loc[0] > 121.7) {
      const next = steps.slice(i + 1).find((x) => !isN5(x)) || steps[i + 1];
      const nloc = next?.maneuver?.location;
      const viaRamp = prev && RAMP_N5.test(prev.name || '');
      if ((nloc && nloc[1] > loc[1] + 0.01) || (viaRamp && !nloc)) {
        const rule = HOV_RULES[0];
        const a = along * k;
        const at = timeAt(a);
        out.push({ rule, along: a, at, active: rule.active(at) });
        break;
      }
    }
    along += s.distance || 0;
  }

  // 台14甲 翠峰–大禹嶺
  if (steps.some((s) => roadLabel(s.ref, s.name) === '台14甲') && r.index) {
    const c = r.index.coords;
    for (let i = 0; i < c.length; i++) {
      const [x, y] = c[i];
      if (x >= 121.18 && x <= 121.33 && y >= 24.1 && y <= 24.19) {
        const rule = HOV_RULES[1];
        const a = r.index.cum[i];
        const at = timeAt(a);
        out.push({ rule, along: a, at, active: rule.active(at) });
        break;
      }
    }
  }
  return out;
}

/** 時間格式 15:20 */
export const hhmm = (ms) => {
  const p = taipeiParts(ms);
  return `${String(p.h).padStart(2, '0')}:${String(p.m).padStart(2, '0')}`;
};
