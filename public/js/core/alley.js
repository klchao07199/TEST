// 巷弄判斷：規劃路線時不得使用巷、弄
// 例外：起點或終點本身位於巷弄內時，首尾「接駁段」無法避免，允許但會標示。

const ALLEY_RE = /([0-9０-９一二三四五六七八九十百千]+\s*(巷|弄))|(巷|弄)$/;

export function isAlleyName(name) {
  if (!name) return false;
  return ALLEY_RE.test(String(name).trim());
}

/** 攤平 OSRM route 的所有 steps */
export function flattenSteps(route) {
  return (route.legs || []).flatMap((leg) => leg.steps || []);
}

/**
 * 分析路線是否使用巷弄。
 * @returns {{valid:boolean, alleyMeters:number, accessMeters:number, violations:string[]}}
 */
export function analyzeAlleys(route) {
  const steps = flattenSteps(route).filter((s) => (s.distance ?? 0) > 0 || s.maneuver?.type !== 'arrive');
  const flags = steps.map((s) => isAlleyName(s.name));
  let first = flags.indexOf(false);
  let last = flags.lastIndexOf(false);
  if (first === -1) {
    // 全程都在巷弄（極短距離）：視為接駁
    const m = steps.reduce((t, s) => t + (s.distance || 0), 0);
    return { valid: true, alleyMeters: 0, accessMeters: m, violations: [] };
  }
  let alleyMeters = 0;
  let accessMeters = 0;
  const violations = new Set();
  steps.forEach((s, i) => {
    if (!flags[i]) return;
    if (i < first || i > last) accessMeters += s.distance || 0;
    else {
      alleyMeters += s.distance || 0;
      violations.add(s.name);
    }
  });
  return { valid: alleyMeters === 0, alleyMeters, accessMeters, violations: [...violations] };
}
