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
 * 分析路線是否使用巷弄（每一段路 leg 分開看：起點、中途目的地、終點各自的進出巷弄都算「接駁」）。
 *  - 接駁：一段路開頭（離開巷子）、結尾（進入目的地所在巷子）的巷弄，允許，記在 accessMeters。
 *  - 違規：兩條大路之間鑽巷弄（例如為了繞塞車），記在 alleyMeters，valid=false。
 *  - 沒有路名的小段（巷子裡常見）不算大路，也不算巷弄，不會讓接駁段被誤判成違規。
 * @returns {{valid:boolean, alleyMeters:number, accessMeters:number, violations:string[]}}
 */
export function analyzeAlleys(route) {
  let alleyMeters = 0;
  let accessMeters = 0;
  const violations = new Set();
  for (const leg of route.legs || []) {
    const steps = (leg.steps || []).filter((s) => (s.distance ?? 0) > 0 || s.maneuver?.type !== 'arrive');
    const alley = steps.map((s) => isAlleyName(s.name));
    // 大路：有路名（或道路編號）而且不是巷弄
    const main = steps.map((s, i) => !alley[i] && !!(String(s.name || '').trim() || String(s.ref || '').trim()));
    const first = main.indexOf(true);
    const last = main.lastIndexOf(true);
    steps.forEach((s, i) => {
      if (!alley[i]) return;
      if (first === -1 || i < first || i > last) accessMeters += s.distance || 0;
      else {
        alleyMeters += s.distance || 0;
        violations.add(s.name);
      }
    });
  }
  return { valid: alleyMeters === 0, alleyMeters, accessMeters, violations: [...violations] };
}

/** 進出巷弄的距離比「必要的」多出這麼多（公尺）→ 視為用巷弄繞路（例如繞塞車），不允許 */
export const ACCESS_SLACK_M = 200;

/**
 * 起點或目的地在巷子裡時，進出巷弄的部分只能是「必要的」：
 * 跟所有候選路線中最短的接駁距離比，多走超過 ACCESS_SLACK_M 就是拿巷弄當捷徑（繞塞車），標成不可走。
 */
export function limitAlleyAccess(routes) {
  // 只跟「本身沒有中途鑽巷弄」的路線比，避免唯一能走的路被擋掉
  const min = Math.min(...routes.filter((r) => r.alley.valid).map((r) => r.alley.accessMeters));
  if (!Number.isFinite(min)) return;
  for (const r of routes) {
    if (r.alley.valid && r.alley.accessMeters > min + ACCESS_SLACK_M) {
      r.alley = { ...r.alley, valid: false, detour: true, violations: [...r.alley.violations, '進出巷弄時多繞巷子'] };
    }
  }
}
