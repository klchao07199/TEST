// 路線規劃器：取得候選路線 → 剔除巷弄 → 套用即時路況 → 找出最快路線
// 也負責「繞過壅塞」：在壅塞點兩側加中繼點，逼出不同路線。
import { routeRoads } from '../core/roads.js';
import { buildRouteIndex, setDurations, bearingAtAlong, pointAtAlong, offsetPoint, timeAtAlong, haversine, bearing as bearingOf } from '../core/geo.js';
import { analyzeAlleys, limitAlleyAccess } from '../core/alley.js';
import { matchVDsToRoute, congestionZones, markForming, matchIncidents, matchNotices, divergenceAlong, matchETagSegments } from '../core/traffic.js';
import { predictedDurations, speedSlope } from '../core/predict.js';
import { traceMatches } from '../core/trace.js';
import { hovPoints } from '../core/hov.js';
import { highwayMeters, highwayVias, pickHighwayPreferred } from '../core/highway.js';

/** 把 OSRM route 包成含索引的物件 */
export function wrapRoute(route) {
  const coords = route.geometry.coordinates;
  const segDur = (route.legs || []).flatMap((l) => l.annotation?.duration || []);
  const index = buildRouteIndex(coords, segDur.length === coords.length - 1 ? segDur : null);
  // annotation 加總與 route.duration 可能有微小差異，以 route.duration 為準等比例縮放
  if (index.duration > 0 && route.duration > 0) {
    const k = route.duration / index.duration;
    setDurations(index, index.segDur.map((d) => d * k));
  }
  return { raw: route, index, baseSegDur: index.segDur.slice(), baseDuration: index.duration, alley: analyzeAlleys(route), hwMeters: highwayMeters(route) };
}

/**
 * 依路況評估路線（含預測）。
 * ctx: { vds, etag, incidents, history, trace(Map), now(ms) }；currentAlong：目前在此路線上的位置
 *   近段用即時車速、中段加趨勢、遠段混合歷史同時段車速；ETC 門架補足偵測器空白段。
 */
export function evaluate(r, ctx = {}, currentAlong = 0) {
  // 「可以走巷弄」開著：經過巷弄的路線一樣可以採用，跟其他路線比誰最快（巷弄長度仍記著，清單上會標示）
  if (ctx.allowAlleys && r.alley && !r.alley.valid) r.alley = { ...r.alley, valid: true, allowed: true };
  const nowSec = (ctx.now ?? Date.now()) / 1000;
  const matches = matchVDsToRoute(r.index, ctx.vds || []);
  // 個人行車紀錄：只補在沒有即時偵測器的地方（附近 500 m 內有偵測器就不用）
  for (const t of traceMatches(r.index, ctx.trace)) if (!matches.some((m) => Math.abs(m.along - t.along) < 500)) matches.push(t);
  matches.sort((a, b) => a.along - b.along);
  // 車速 0 持續多久（地圖上停住 2 分鐘以上畫深咖啡色）
  if (ctx.stops) {
    ctx.stops.update(matches.filter((m) => m.key), nowSec);
    for (const m of matches) m.stoppedSec = m.key ? ctx.stops.stoppedSec(m.key) : 0;
  }
  if (ctx.history) {
    markForming(matches, ctx.history, {}, nowSec);
    for (const m of matches) m.slope = speedSlope(ctx.history.samples(m.key), nowSec);
  }
  const incidents = matchIncidents(r.index, ctx.incidents || []);
  const etag = matchETagSegments(r.index, ctx.etag || []);
  // 每次都從引擎原始時間開始修正，路況改善時時間也會跟著恢復
  const adjusted = predictedDurations(r.index, r.baseSegDur, matches, { currentAlong, etag });
  setDurations(r.index, adjusted);
  r.etag = etag;
  // 事故路段額外加 5 分鐘懲罰（偵測器車速可能尚未反映）
  const zones = congestionZones(matches, {}, incidents);
  const penalty = zones.filter((z) => z.kind === 'incident').length * 300;
  r.matches = matches;
  r.zones = zones;
  r.notices = matchNotices(r.index, ctx.notices || []); // 只提醒，不影響時間
  // 高乘載：到達管制點時正在管制、而且車上不到 3 人 → 這條路不能走
  r.hov = hovPoints(r, (ctx.now ?? Date.now()) + 0);
  r.hovBlocked = !ctx.hov3 && r.hov.some((h) => h.active && h.along >= currentAlong);
  // 看板/公告提到高乘載：已經內建的常態管制（國5週日、合歡山）不重複提醒，只提醒其他臨時管制（例如連假）
  r.hovNotice = (r.notices || []).some((n) => /高乘載/.test(n.text) && !KNOWN_HOV.test(n.text.normalize('NFKC')));
  r.trafficDuration = r.index.duration + penalty;
  return r;
}

/**
 * 排序分數（秒）：含即時路況的抵達時間，加上塞車風險。
 * 只用在比較，畫面上顯示的仍是預估抵達時間；距離不列入。
 */
export function routeScore(r) {
  let risk = 0;
  for (const z of r.zones || []) risk += z.kind === 'jam' ? 120 : z.kind === 'forming' ? 90 : 0;
  return r.trafficDuration + Math.min(risk, 180);
}
export const MAX_ROUTES = 3;
const KNOWN_HOV = /國道?\s*5號?.*週日|合歡|台\s*14\s*甲|翠峰|大禹嶺/;
const byScore = (a, b) => routeScore(a) - routeScore(b);
/** 可以走：不經過巷弄、也沒有碰到高乘載管制 */
const usable = (r) => r.alley.valid && !r.hovBlocked;

/**
 * 走廊探索：在起訖點中段的左右兩側放中繼點（直線距離的 12% 與 25%，3～20 公里），
 * 讓導航引擎找出其他平行道路（例如國1／國3、國道／省道）。短程（< 8 公里）不需要。
 */
export async function corridorCandidates(origin, dest, ctx, deps) {
  const d = haversine(origin, dest);
  if (d < 8000) return [];
  const mid = [(origin[0] + dest[0]) / 2, (origin[1] + dest[1]) / 2];
  const brg = bearingOf(origin, dest);
  const vias = [];
  for (const k of [0.12, 0.25]) {
    const off = Math.min(20000, Math.max(3000, d * k));
    for (const side of [90, -90]) vias.push(offsetPoint(mid, brg + side, off));
  }
  const results = await Promise.allSettled(vias.map((v) => deps.fetchRoutes([origin, v, dest], { alternatives: 0 })));
  const out = [];
  for (const res of results) {
    if (res.status !== 'fulfilled' || !res.value?.[0]) continue;
    const r = evaluate(wrapRoute(res.value[0]), ctx);
    // 中繼點本身落在小巷裡、繞回頭的路線，時間自然比較慢，排序時會被淘汰
    r.corridor = true;
    out.push(r);
  }
  return out;
}

// 去除重複路線：走的道路順序相同、距離相差 2 公里內，就算同一條（只是中繼點不同、差幾十公尺）
const routeKey = (r) =>
  `${r.alley.valid ? 1 : 0}:${routeRoads(r.raw, { minKm: 3 }).map((p) => p.label).join('>')}:${Math.round(r.raw.distance / 2000)}`;

/**
 * 主要路線。導航引擎回「找不到路」（起點或終點被對到不相連的小路、停車場、施工封閉段）時，
 * 把終點、起點往四周挪約 150 公尺再試，先成功的用；全部不行才回報找不到路
 */
export async function mainRoutes(origin, dest, deps) {
  try {
    return await deps.fetchRoutes([origin, dest], { alternatives: 3 });
  } catch (e) {
    if (!e.final) throw e;
    const d = 0.0015;
    const around = (p) => [[d, 0], [-d, 0], [0, d], [0, -d]].map(([x, y]) => [p[0] + x, p[1] + y]);
    const tries = [around(dest).map((q) => [origin, q]), around(origin).map((q) => [q, dest])];
    for (const set of tries) {
      try {
        const r = await Promise.any(set.map((pts) => deps.fetchRoutes(pts, { alternatives: 3 })));
        r.nudged = true;
        return r;
      } catch {
        /* 下一組 */
      }
    }
    throw e;
  }
}

/**
 * 取得並排序候選路線。
 * deps: { fetchRoutes(points, opt) }
 * 回傳 { routes: [...含 valid / trafficDuration], best }
 */
export async function planRoutes(origin, dest, ctx, deps, { vias = [], budgetMs = Infinity } = {}) {
  // 時間預算：一般路線、走廊、指定經過點同時查；之後的「繞塞車」候選超過預算就不等了。
  // 不走巷弄、避開高乘載這兩條規則一定要遵守，所以那兩種補救查詢多給 3 秒
  const deadline = Date.now() + budgetMs;
  const within = (p, extra = 0) => {
    const left = deadline + extra - Date.now();
    if (!Number.isFinite(left)) return p;
    return Promise.race([p, new Promise((r) => setTimeout(() => r([]), Math.max(0, left)))]);
  };
  const corridorP = within(corridorCandidates(origin, dest, ctx, deps).catch(() => []));
  // 國道／快速道路優先：另外用沿途國道偵測器當經過點，逼出走國道的路線
  const hwP = ctx.preferHighway
    ? within(
        Promise.allSettled(highwayVias(origin, dest, [...(ctx.vds || []), ...(ctx.hwPoints || [])]).map((v) => deps.fetchRoutes([origin, ...v.ps, dest], { alternatives: 0, bearings: [null, ...(v.brgs || v.ps.map(() => null)), null] }))).then((res) =>
          res.filter((x) => x.status === 'fulfilled' && x.value?.[0]).map((x) => Object.assign(evaluate(wrapRoute(x.value[0]), ctx), { hwCand: true })),
        ),
        3000,
      )
    : Promise.resolve([]);
  // 使用者指定的經過點（例如要走某條國道或替代道路）：另外算一條，跟一般路線並列比較
  const viaP = vias.length
    ? deps
        .fetchRoutes([origin, ...vias, dest], { alternatives: 0 })
        .then((v) => (v?.[0] ? [Object.assign(evaluate(wrapRoute(v[0]), ctx), { via: true })] : []))
        .catch(() => []) // 經過點無法到達：只顯示一般路線
    : Promise.resolve([]);
  const raw = await mainRoutes(origin, dest, deps);
  let routes = raw.map(wrapRoute);
  routes.forEach((r) => evaluate(r, ctx));
  routes.push(...(await viaP));
  // 最快的路線因為經過巷弄被排除（或全部都經過巷弄）→ 在巷弄周圍加中繼點，逼路線改走大路
  const bestValid = routes.filter((r) => r.alley.valid).sort(byScore)[0];
  const fastestBad = routes.filter((r) => !r.alley.valid).sort(byScore)[0];
  const alleyP =
    fastestBad && (!bestValid || fastestBad.trafficDuration < bestValid.trafficDuration - 60)
      ? within(alleyAvoidCandidates(fastestBad, origin, dest, ctx, deps).catch(() => []), bestValid ? 0 : 3000)
      : Promise.resolve([]);
  // 多找幾條走廊（例如另一條國道、平行的省道），全部用「含即時路況的抵達時間」比
  const [alleyC, corridorC, hwC] = await Promise.all([alleyP, corridorP, hwP]);
  routes.push(...alleyC, ...corridorC, ...hwC);
  // 最快的路線碰到高乘載管制 → 改走官方建議的替代道路（例如國5改走台9北宜、台2濱海）
  const blocked = routes.filter((r) => r.alley.valid && r.hovBlocked).sort(byScore)[0];
  const okNow = routes.filter(usable).sort(byScore)[0];
  if (blocked && (!okNow || routeScore(blocked) < routeScore(okNow))) {
    const vias = [...new Set(blocked.hov.filter((h) => h.active).flatMap((h) => h.rule.bypass))];
    const res = await within(
      Promise.allSettled(vias.map((v) => deps.fetchRoutes([origin, ...v, dest], { alternatives: 0 }).then((value) => ({ value, vias: v })))),
      3000,
    );
    for (const x0 of res) {
      const x = x0.status === 'fulfilled' ? { status: 'fulfilled', value: x0.value.value, vias: x0.value.vias } : x0;
      if (x.status !== 'fulfilled' || !x.value?.[0]) continue;
      const r = evaluate(wrapRoute(x.value[0]), ctx);
      r.hovBypass = true;
      routes.push(r);
      // 替代道路中途經過巷弄 → 一樣加中繼點逼它走大路
      if (!r.alley.valid) {
        for (const c of await within(alleyAvoidCandidatesVia(r, origin, dest, ctx, deps, x.vias).catch(() => []), 3000)) {
          c.hovBypass = true;
          routes.push(c);
        }
      }
    }
  }
  // 目前最快的兩條若有塞車，再試著繞過塞車路段
  const top = routes.filter(usable).sort(byScore).slice(0, 2);
  const detours = await within(Promise.all(top.filter((r) => r.zones.length).map((r) => detourCandidates(r, origin, dest, ctx, deps).catch(() => []))));
  for (const d of detours) routes.push(...d);
  // 目的地（或起點）在巷子裡：只能走必要的那段巷弄，不能提早鑽巷子繞塞車
  if (!ctx.allowAlleys) limitAlleyAccess(routes);
  const seen = new Map();
  routes = routes.filter((r) => {
    const k = routeKey(r);
    const old = seen.get(k);
    if (old) {
      if (r.via) old.via = true; // 指定經過點剛好跟既有路線相同
      return false;
    }
    seen.set(k, r);
    return true;
  });
  // 規則：不走巷弄；其中「最快抵達」排第一，距離完全不列入考慮；
  // 時間差不多（3 分鐘內）時，選沒有塞車的那條（塞車常會越來越嚴重）
  routes.sort((a, b) => Number(b.alley.valid) - Number(a.alley.valid) || Number(a.hovBlocked) - Number(b.hovBlocked) || byScore(a, b));
  // 清單：經過巷弄的只留比最快可走路線還快的 1 條，說明為什麼沒選它
  // 比最快的慢超過一半的路線沒有參考價值，不列出（你指定的經過點例外）
  // 全部都碰到高乘載（例如合歡山沒有替代道路）→ 仍列出，但會標示提醒
  // 國道／快速道路優先：在不比最快慢太多（30%、最多 15 分鐘）的路線中，選國道里程最長的排第一
  if (ctx.preferHighway) {
    const hw = pickHighwayPreferred(routes.filter(usable), routeScore);
    if (hw) {
      hw.hwPreferred = true;
      routes = [hw, ...routes.filter((r) => r !== hw)];
    }
  }
  const anyUsable = routes.some(usable);
  const okAll = routes.filter((r) => (anyUsable ? usable(r) : r.alley.valid));
  const fastestOk = Math.min(...okAll.map((r) => r.trafficDuration));
  const okList = okAll.filter((r) => r.via || r.hwPreferred || r.trafficDuration <= fastestOk * 1.5);
  const bestT = okList.length ? routeScore(okList[0]) : Infinity;
  const badOne = routes.find((r) => !okList.includes(r) && !okAll.includes(r) && routeScore(r) < bestT);
  // 最多只放最好的 3 條；說明用的巷弄路線只在好路線不到 3 條時才補上
  // 起點或目的地在巷子裡、又找不到完全不經其他巷弄的路：仍要能導航 → 選經過巷弄最少的那條，並標示提醒
  // （只在「完全沒有可走路線」時才用；一般情況絕不為了繞塞車走巷弄）
  if (!okAll.length) {
    const forced = routes
      .filter((r) => r.alley.accessMeters > 0 && !r.alley.detour)
      .sort((a, b) => a.alley.alleyMeters - b.alley.alleyMeters || byScore(a, b))[0];
    if (forced) {
      forced.alley = { ...forced.alley, valid: true, forced: true };
      okList.push(forced);
    }
  }
  routes = [...okList, ...(badOne && !okList.includes(badOne) && okList.length < MAX_ROUTES ? [badOne] : [])];
  // 你指定經過點的那條一定保留
  const via = routes.find((r) => r.via);
  routes = routes.slice(0, MAX_ROUTES);
  if (via && !routes.includes(via)) routes[MAX_ROUTES - 1] = via;
  // 一律不走巷弄：找不到就回傳 null，不導航
  return { routes, best: routes.find(usable) || routes.find((r) => r.alley.valid) || null, nudged: !!raw.nudged };
}

/**
 * 繞開巷弄：在第一段違規巷弄周圍 8 個方向放中繼點（先試 0.4 / 1 km，都不行再試 2 km），
 * 回傳所有候選（是否仍經過巷弄由 alley.valid 判斷）。
 */
export async function alleyAvoidCandidates(route, origin, dest, ctx, deps) {
  return alleyAvoidCandidatesVia(route, origin, dest, ctx, deps, []);
}

/** 同上，但保留原本指定的中繼點（例如高乘載替代道路），巷弄繞行點插在正確的順序位置 */
export async function alleyAvoidCandidatesVia(route, origin, dest, ctx, deps, fixedVias = []) {
  if (!route) return [];
  const steps = (route.raw.legs || []).flatMap((l) => l.steps || []);
  const bad = steps.find((s) => route.alley.violations.includes(s.name));
  if (!bad) return [];
  const p = bad.maneuver.location;
  const brg = bad.maneuver.bearing_before ?? 0;
  const out = [];
  for (const dists of [[400, 1000], [2000]]) {
    const vias = [];
    for (const d of dists) for (let a = 0; a < 360; a += 45) vias.push(offsetPoint(p, brg + a, d));
    const withFixed = (v) => {
      // 依離起點的直線距離排序，讓巷弄繞行點落在對的位置
      const pts = [...fixedVias, v].sort((a, b) => haversine(origin, a) - haversine(origin, b));
      return [origin, ...pts, dest];
    };
    const results = await Promise.allSettled(vias.map((v) => deps.fetchRoutes(withFixed(v), { alternatives: 0 })));
    for (const res of results) {
      if (res.status !== 'fulfilled' || !res.value?.[0]) continue;
      const r = evaluate(wrapRoute(res.value[0]), ctx);
      r.detour = true;
      out.push(r);
    }
    if (out.some((r) => r.alley.valid)) break;
  }
  return out;
}

/** 在每個壅塞路段兩側 1.5 / 3 km 處加中繼點，取得繞道路線 */
export async function detourCandidates(route, origin, dest, ctx, deps, fromAlong = 0) {
  const zones = (route.zones || []).filter((z) => z.end > fromAlong).slice(0, 2);
  const out = [];
  for (const z of zones) {
    const mid = (z.start + z.end) / 2;
    const p = pointAtAlong(route.index, mid);
    const brg = bearingAtAlong(route.index, mid);
    const vias = [];
    for (const d of [1500, 3000]) for (const side of [90, -90]) vias.push(offsetPoint(p, brg + side, d));
    const results = await Promise.allSettled(vias.map((v) => deps.fetchRoutes([origin, v, dest], { alternatives: 0 })));
    for (const res of results) {
      if (res.status !== 'fulfilled' || !res.value?.[0]) continue;
      const r = evaluate(wrapRoute(res.value[0]), ctx);
      r.detour = true;
      out.push(r);
    }
  }
  return out;
}

/**
 * 導航中改道：從目前位置重新規劃，與「目前路線剩餘時間」比較。
 * 回傳 { alt, saving, decisionAlong } 或 null
 */
export async function findDiversion(current, position, currentAlong, dest, ctx, deps, minSaving = 120) {
  const { routes } = await planRoutes(position, dest, ctx, deps);
  const remaining = current.index.duration - timeAtAlong(current.index, currentAlong);
  let best = null;
  for (const r of routes) {
    if (!usable(r)) continue;
    const decision = divergenceAlong(current.index, r.index.coords, currentAlong);
    // 與目前路線幾乎完全相同（分岔點在終點附近）→ 不是替代路線
    if (current.index.length - decision < 300) continue;
    const saving = remaining - r.trafficDuration;
    if (saving >= minSaving && (!best || saving > best.saving)) best = { alt: r, saving, decisionAlong: decision };
  }
  return best;
}


/**
 * 多個目的地：依序經過 stops（中途要停的目的地），最後到 dest。
 * 一樣遵守「不走巷弄」：經過巷弄就在巷弄周圍加中繼點重找，保留原本的停靠順序。
 * 回傳最好的一條（找不到不經巷弄的，就回傳原本那條，由呼叫端提醒）
 */
export async function planWithStops(origin, stops, dest, ctx, deps) {
  if (!stops.length) {
    const { best } = await planRoutes(origin, dest, ctx, deps);
    return best;
  }
  const raw = await deps.fetchRoutes([origin, ...stops, dest], { alternatives: 0 });
  if (!raw?.[0]) return null;
  const r = evaluate(wrapRoute(raw[0]), ctx);
  r.stops = stops.length;
  if (r.alley.valid) return r;
  const cands = (await alleyAvoidCandidatesVia(r, origin, dest, ctx, deps, stops).catch(() => [])).filter((c) => c.alley.valid);
  const best = cands.sort(byScore)[0];
  if (best) best.stops = stops.length;
  return best || r;
}
