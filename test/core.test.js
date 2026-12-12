import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRouteIndex, projectOnRoute, pointAtAlong, timeAtAlong, offsetPoint, haversine, parseDirection } from '../public/js/core/geo.js';
import { isAlleyName, analyzeAlleys } from '../public/js/core/alley.js';
import {
  matchVDsToRoute,
  congestionZones,
  SpeedHistory,
  markForming,
  warningState,
  divergenceAlong,
  matchETagSegments,
} from '../public/js/core/traffic.js';
import { tunnelsFromWays, tunnelLaneReport, tunnelCameras } from '../public/js/core/tunnel.js';
import { parseCameraDirection, matchCameras, cameraAlerts, cameraMessage } from '../public/js/core/camera.js';
import { predictSpeed, speedSlope, meetAlong, ZoneTracker, predictedDurations } from '../public/js/core/predict.js';

// 一條往北的直線路線：約 20 km，每 100 m 一點，車速 100 km/h
const start = [121.0, 24.5];
const coords = Array.from({ length: 201 }, (_, i) => offsetPoint(start, 0, i * 100));
const segDur = Array(200).fill(100 / (100 / 3.6));
const route = () => buildRouteIndex(coords, segDur);

const vd = (along, speed, bearing = 0, id = `V${along}`) => {
  const p = pointAtAlong(route(), along);
  return { id, lon: p[0], lat: p[1], cls: 'freeway', road: '國道1號', links: [{ bearing, tol: 50, lanes: [{ lane: 0, speed }, { lane: 1, speed }] }] };
};

test('幾何：投影與沿線時間', () => {
  const idx = route();
  assert.ok(Math.abs(idx.length - 20000) < 5);
  const p = offsetPoint(pointAtAlong(idx, 5000), 90, 20);
  const pr = projectOnRoute(idx, p);
  assert.ok(Math.abs(pr.along - 5000) < 2);
  assert.ok(Math.abs(pr.dist - 20) < 1);
  assert.ok(Math.abs(timeAtAlong(idx, 10000) - 360) < 1);
  assert.ok(Math.abs(haversine(start, offsetPoint(start, 45, 1000)) - 1000) < 1);
  assert.equal(parseDirection('S'), 180);
  assert.equal(parseDirection('東'), null);
});

test('巷弄：路名判斷與首尾接駁例外', () => {
  assert.ok(isAlleyName('仁愛路四段300巷'));
  assert.ok(isAlleyName('民生東路五段36巷8弄'));
  assert.ok(isAlleyName('三十巷'));
  assert.ok(!isAlleyName('中山高速公路'));
  assert.ok(!isAlleyName('台北市巷口街')); // 「巷」不在結尾、前面無數字
  const mk = (names) => ({ legs: [{ steps: names.map((n) => ({ name: n, distance: 100, maneuver: { type: 'turn' } })) }] });
  assert.equal(analyzeAlleys(mk(['忠孝東路', '敦化南路'])).valid, true);
  const access = analyzeAlleys(mk(['光復南路200巷', '忠孝東路', '敦化南路', '安和路一段27巷']));
  assert.equal(access.valid, true);
  assert.equal(access.accessMeters, 200);
  const bad = analyzeAlleys(mk(['忠孝東路', '延吉街100巷', '敦化南路']));
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.violations, ['延吉街100巷']);
});

test('路況：同方向才比對，反向偵測器忽略', () => {
  const m = matchVDsToRoute(route(), [vd(3000, 90, 0), vd(4000, 20, 180)]);
  assert.equal(m.length, 1);
  assert.equal(m[0].speed, 90);
  assert.equal(m[0].key, 'V3000#0');
});

test('路況：壅塞路段合併', () => {
  const m = matchVDsToRoute(route(), [vd(8000, 25), vd(9000, 30), vd(15000, 95)]);
  const z = congestionZones(m);
  assert.equal(z.length, 1);
  assert.equal(z[0].kind, 'jam');
  assert.equal(z[0].minSpeed, 25);
  assert.ok(z[0].start < 8000 && z[0].end > 9000);
});

test('突發壅塞：5 分鐘內車速掉 35% 以上 → forming', () => {
  const h = new SpeedHistory();
  const idx = route();
  let m = matchVDsToRoute(idx, [vd(8000, 95)]);
  markForming(m, h, {}, 1000);
  m = matchVDsToRoute(idx, [vd(8000, 55)]);
  markForming(m, h, {}, 1180);
  assert.equal(m[0].forming, true);
  const z = congestionZones(m);
  assert.equal(z[0].kind, 'forming');
});

test('預警：以分岔交流道時間計算，提前 10 分鐘', () => {
  const idx = route(); // 100 km/h → 每 km 36 秒
  const zone = { start: 18000, end: 19000 };
  // 塞車點 18 km（約 10.8 分鐘後），但分岔點在 9 km（約 5.4 分鐘後）→ 應預警
  const ws = warningState(idx, zone, 0, 9000, { leadSeconds: 600 });
  assert.equal(ws.shouldWarn, true);
  assert.ok(Math.abs(ws.etaDecision - 324) < 2);
  // 沒有分岔點、塞車 10.8 分鐘後 → 尚不預警
  assert.equal(warningState(idx, zone, 0, null, { leadSeconds: 600 }).shouldWarn, false);
});

test('分岔點：替代路線離開原路線的位置', () => {
  const idx = route();
  const alt = [...coords.slice(0, 51), ...Array.from({ length: 10 }, (_, i) => offsetPoint(coords[50], 90, (i + 1) * 200))];
  const d = divergenceAlong(idx, alt, 0);
  assert.ok(Math.abs(d - 5000) < 150, `分岔點 ${d}`);
});

test('ETC 門架：起訖都在路線上且順向才採用', () => {
  const idx = route();
  const seg = (a, b) => ({ id: `${a}-${b}`, from: pointAtAlong(idx, a), to: pointAtAlong(idx, b), speed: 40 });
  const m = matchETagSegments(idx, [seg(2000, 6000), seg(9000, 7000)]);
  assert.equal(m.length, 1);
  assert.ok(Math.abs(m[0].startAlong - 2000) < 2);
});

test('隧道：只取同方向那一孔，並建議較快車道', () => {
  const idx = route();
  const geomFwd = Array.from({ length: 11 }, (_, i) => pointAtAlong(idx, 6000 + i * 200));
  const geomRev = [...geomFwd].reverse().map((p) => offsetPoint(p, 90, 40));
  const t = tunnelsFromWays(idx, [
    { geometry: geomFwd, tags: { name: '雪山隧道', tunnel: 'yes', oneway: 'yes', lanes: '2' } },
    { geometry: geomRev, tags: { name: '雪山隧道', tunnel: 'yes', oneway: 'yes' } },
  ]);
  assert.equal(t.length, 1);
  assert.ok(Math.abs(t[0].start - 6000) < 5 && Math.abs(t[0].end - 8000) < 5);
  const v = { ...vd(7000, 0), links: [{ bearing: 0, tol: 50, lanes: [{ lane: 0, speed: 78 }, { lane: 1, speed: 60 }] }] };
  const rep = tunnelLaneReport(t[0], matchVDsToRoute(idx, [v]));
  assert.equal(rep.recommend.label, '左車道');
  assert.match(rep.advice, /左車道/);
  const close = { ...v, links: [{ bearing: 0, tol: 50, lanes: [{ lane: 0, speed: 70 }, { lane: 1, speed: 68 }] }] };
  assert.equal(tunnelLaneReport(t[0], matchVDsToRoute(idx, [close])).recommend, null);
});

test('測速照相：方向解析、比對、1 km / 500 m 各播報一次', () => {
  assert.equal(parseCameraDirection('南向北'), 0);
  assert.equal(parseCameraDirection('北上'), 0);
  assert.equal(parseCameraDirection('南下'), 180);
  assert.equal(parseCameraDirection('往東'), 90);
  assert.equal(parseCameraDirection('雙向'), null);
  const idx = route();
  const p = pointAtAlong(idx, 5000);
  const cams = matchCameras(idx, [
    { lon: p[0], lat: p[1], limit: 100, dir: 0 },
    { lon: p[0], lat: p[1], limit: 100, dir: 180 }, // 對向
  ]);
  assert.equal(cams.length, 1);
  const ann = new Set();
  assert.equal(cameraAlerts(cams, 3500, ann).length, 0);
  assert.equal(cameraAlerts(cams, 4100, ann).length, 1);
  assert.equal(cameraAlerts(cams, 4200, ann).length, 0);
  const a = cameraAlerts(cams, 4600, ann); // 限速 100（快速道路）：1 公里、500 公尺各一次
  assert.equal(a[0].threshold, 500);
  assert.equal(cameraMessage(cams[0], 250), '前方 250 公尺 測速照相，限速 100');
});

test('預測：近段即時、中段趨勢、遠段混合歷史', () => {
  assert.equal(predictSpeed(80, -0.05, 600, 50), 80);
  const mid = predictSpeed(80, -0.02, 1800, 50); // 斜率 -0.02 km/h/s × 1200 s × 0.6
  assert.ok(Math.abs(mid - (80 - 0.02 * 1200 * 0.6)) < 0.01);
  const far = predictSpeed(80, 0, 5400, 40);
  assert.equal(far, 40);
  const s = speedSlope([{ t: 0, speed: 90 }, { t: 300, speed: 75 }, { t: 600, speed: 60 }], 600);
  assert.ok(Math.abs(s + 0.05) < 1e-9);
});

test('預測：遠段歷史會拉長行車時間，近段不受影響', () => {
  // 慢速路線（10 km/h）：18 km 處要 6480 秒後才到 → 遠段
  const slow = Array(200).fill(36);
  const idx = buildRouteIndex(coords, slow);
  const near = matchVDsToRoute(idx, [vd(500, 10)]);
  near[0].hist = [5];
  const d1 = predictedDurations(idx, slow, near);
  assert.ok(Math.abs(d1.reduce((a, b) => a + b, 0) - 7200) < 1e-6); // 近段用即時 10 km/h，不看歷史
  const far = matchVDsToRoute(idx, [vd(18000, 10)]);
  far[0].hist = [10, 10, 10, 5]; // 第 4 個時段（90~120 分鐘後）歷史上只有 5 km/h
  const d2 = predictedDurations(idx, slow, far);
  assert.ok(d2.reduce((a, b) => a + b, 0) > slow.reduce((a, b) => a + b, 0) + 60);
  assert.ok(far[0].predicted < 10);
});

test('車陣尾巴：往後延伸時提早碰到', () => {
  const idx = route(); // 27.8 m/s
  const meet = meetAlong(idx, 0, 10000, 5); // 車尾每秒往後 5 m
  // 相遇：t = a/27.78 = (10000-a)/5 → a ≈ 8475
  assert.ok(Math.abs(meet - 8475) < 20, `相遇點 ${meet}`);
  assert.equal(meetAlong(idx, 0, 10000, 0), 10000);
  const tr = new ZoneTracker();
  tr.update([{ start: 10000, end: 11000 }], 0);
  const z = [{ start: 9400, end: 11000 }];
  tr.update(z, 120);
  assert.ok(Math.abs(z[0].growthMps - 5) < 0.01);
});

test('隧道 CCTV：只取隧道內、同方向的鏡頭', () => {
  const idx = route();
  const t = { start: 6000, end: 8000 };
  const at = (a, dir, id) => ({ id, lon: pointAtAlong(idx, a)[0], lat: pointAtAlong(idx, a)[1], dir });
  const cams = tunnelCameras(idx, t, [at(7000, 0, 'in'), at(7500, 180, 'opposite'), at(12000, 0, 'far'), at(6500, null, 'nodir')]);
  assert.deepEqual(cams.map((c) => c.id), ['nodir', 'in']);
});

test('隧道備援：由隧道內偵測器推得隧道，無資料時用洞口前偵測器', async () => {
  const { tunnelsFromVDs, mergeTunnelLists } = await import('../public/js/core/tunnel.js');
  const idx = route();
  const mk = (a, loc, l0, l1) => ({ ...vd(a, 0), loc, links: [{ bearing: 0, tol: 50, lanes: [{ lane: 0, speed: l0 }, { lane: 1, speed: l1 }] }] });
  const m = matchVDsToRoute(idx, [mk(5000, 1, 90, 70), mk(8000, 4, 80, 60), mk(9000, 4, 82, 62), mk(15000, 4, 50, 50)]);
  const t = tunnelsFromVDs(m);
  assert.equal(t.length, 2);
  assert.ok(Math.abs(t[0].start - 7700) < 2 && Math.abs(t[0].end - 9300) < 2);
  assert.equal(mergeTunnelLists([{ start: 7600, end: 9500 }], t).length, 2);
  // 隧道內無偵測器 → 用洞口前（5 km 處）偵測器
  const rep = tunnelLaneReport({ start: 5800, end: 6500 }, m);
  assert.equal(rep.basis, '洞口前偵測器');
  assert.equal(rep.recommend.label, '左車道');
});

test('個人行車紀錄：格子鍵值、沿路線比對、不觸發即時警告', async () => {
  const { cellKey, parseCellKey, TraceRecorder, traceMatches } = await import('../public/js/core/trace.js');
  const k = cellKey(121.5, 25.04, 2);
  const p = parseCellKey(k);
  assert.ok(Math.abs(p.lon - 121.5) < 0.002 && p.bearing === 0);
  const rec = new TraceRecorder();
  rec.add(121.5, 25.04, 0, 10);
  rec.add(121.5, 25.04, 0, 20);
  assert.deepEqual(rec.drain().map((x) => [x.k, x.v]), [[k, 15]]);
  const idx = route();
  const at = pointAtAlong(idx, 5000);
  const cells = new Map([[cellKey(at[0], at[1], 0), [8, 8]]]);
  const m = traceMatches(idx, cells);
  assert.ok(m.length >= 1 && m[0].historical);
  assert.equal(congestionZones(m).length, 0); // 歷史常塞不跳即時警告
  const d = predictedDurations(idx, segDur, m);
  assert.ok(d.reduce((a, b) => a + b, 0) > segDur.reduce((a, b) => a + b, 0) + 60); // 但會拉長行車時間
});

test('手機端行車紀錄（Cloudflare 版）：記錄、範圍查詢、存回', async () => {
  const { LocalTraceStore, cellKey } = await import('../public/js/core/trace.js');
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const s = new LocalTraceStore(storage);
  const k = cellKey(120.68, 24.15, 0);
  const t = Date.UTC(2026, 11, 7, 9, 10); // 台北 17:10
  s.addSamples([{ k, v: 20, t }, { k, v: 30, t: t + 60_000 }, { k: 'bad', v: 5, t }]);
  const hist = s.query([120, 24, 121, 25], t);
  assert.deepEqual(hist.get(k), [25, null, null, null, null, null]);
  assert.equal(s.query([121, 24, 122, 25], t).size, 0);
  assert.equal(new LocalTraceStore(storage).size, 1); // 重開 App 仍在
});

test('Cloudflare 後端的 Overpass 查詢與前端一致', async () => {
  const { readFile } = await import('node:fs/promises');
  const { overpassQuery } = await import('../public/js/core/osm.js');
  const src = await readFile(new URL('../public/_worker.js', import.meta.url), 'utf8');
  const fn = new Function(`${src.match(/function overpassQuery[\s\S]*?\n}\n/)[0]}; return overpassQuery;`)();
  assert.equal(fn([120, 23, 121, 24]), overpassQuery([120, 23, 121, 24]));
});

test('路線摘要：列出主要國道、省道', async () => {
  const { routeSummary, roadLabel } = await import('../public/js/core/roads.js');
  assert.equal(roadLabel('1', '中山高速公路'), '國1');
  assert.equal(roadLabel('9; 9丁', '蘇花路二段'), '台9');
  assert.equal(roadLabel('', '文心路'), '文心路');
  const raw = {
    distance: 150000,
    legs: [{ steps: [
      { ref: '', name: '文心路', distance: 2000 },
      { ref: '1', name: '中山高速公路', distance: 73000 },
      { ref: '', name: '匝道', distance: 500 },
      { ref: '3', name: '福爾摩沙高速公路', distance: 64000 },
      { ref: '', name: '基隆路', distance: 4000 },
    ] }],
  };
  assert.equal(routeSummary(raw), '國1 73 km → 國3 64 km → 基隆路 4 km');
});

test('天氣第四項：依情況挑最該注意的事', async () => {
  const { weatherExtra } = await import('../public/js/services/api.js');
  const base = { code: 1, temp: 20, feels: 20, rain: 0, gust: 10, visibility: 20000, isDay: 1, soonProb: 10, soonText: '2 小時內' };
  assert.match(weatherExtra({ ...base, code: 95 }).text, /雷雨/);
  assert.match(weatherExtra({ ...base, visibility: 400 }).text, /起霧/);
  assert.match(weatherExtra({ ...base, gust: 62 }).text, /陣風 62/);
  assert.match(weatherExtra({ ...base, soonProb: 80 }).text, /2 小時內可能下雨/);
  assert.match(weatherExtra({ ...base, isDay: 0 }, 'dest').text, /抵達時天已黑/);
  assert.equal(weatherExtra(base).text, '能見度 10+ km');
  assert.equal(weatherExtra(base).warn, false);
});

test('路線排序：只看抵達時間（距離不考慮），時間差不多時避開塞車', async () => {
  const { planRoutes, routeScore } = await import('../public/js/services/planner.js');
  const line = (pts, n = 50) => {
    const out = [];
    for (let k = 0; k < pts.length - 1; k++)
      for (let i = 0; i < n; i++) {
        const t = i / n;
        out.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]);
      }
    out.push(pts[pts.length - 1]);
    return out;
  };
  const mk = (pts, ref, duration) => {
    const c = line(pts);
    const idx = buildRouteIndex(c, null);
    return { distance: idx.length, duration, geometry: { coordinates: c }, legs: [{ steps: [{ name: ref, ref, distance: idx.length, maneuver: { type: 'depart' } }] }] };
  };
  const o = [121.0, 24.5];
  const d = [121.0, 24.8]; // 約 33 km
  const deps = {
    async fetchRoutes(points) {
      // 直線（較短）但慢；繞走另一條國道（較長）但快
      if (points.length === 2) return [mk([o, d], '國道1號', 2400)];
      return [mk([o, [121.15, 24.65], d], '國道3號', 1800)];
    },
  };
  const { routes, best } = await planRoutes(o, d, { now: Date.now() }, deps);
  assert.ok(routes.length >= 2);
  assert.ok(best.raw.distance > routes.find((r) => r !== best).raw.distance, '較長但較快的路線勝出');
  assert.equal(best.raw.duration, 1800);
  // 塞車風險：快 1 分鐘但前方塞車 → 改推薦沒塞車那條；快 5 分鐘以上則仍選快的
  const clean = { trafficDuration: 1860, zones: [] };
  const jam1 = { trafficDuration: 1800, zones: [{ kind: 'jam' }] };
  const jam5 = { trafficDuration: 1500, zones: [{ kind: 'jam' }] };
  assert.ok(routeScore(clean) < routeScore(jam1));
  assert.ok(routeScore(jam5) < routeScore(clean));
});

test('占有率高且車速開始下降 → 車流密集、快塞了', () => {
  const idx = route();
  const p = pointAtAlong(idx, 8000);
  const v = { id: 'D', lon: p[0], lat: p[1], cls: 'freeway', road: '國道1號', links: [{ bearing: 0, tol: 50, lanes: [{ lane: 0, speed: 70, occ: 32 }, { lane: 1, speed: 66, occ: 30 }] }] };
  const m = matchVDsToRoute(idx, [v]);
  markForming(m, new SpeedHistory(), {}, 1000);
  assert.equal(m[0].forming, true);
  assert.equal(m[0].dense, true);
  const z = congestionZones(m);
  assert.equal(z[0].kind, 'forming');
  assert.equal(z[0].dense, true);
  // 占有率低、車速正常 → 不算
  v.links[0].lanes = [{ lane: 0, speed: 95, occ: 10 }];
  const m2 = matchVDsToRoute(idx, [v]);
  markForming(m2, new SpeedHistory(), {}, 1000);
  assert.ok(!m2[0].forming);
});

test('公路局公告與看板：只留影響行車的內容、投影到路線上且同方向', async () => {
  const { normalizeVCMS, normalizeCMS, directionFromText } = await import('../public/js/core/normalize.js');
  const { matchNotices } = await import('../public/js/core/traffic.js');
  const idx = route(); // 往北
  const at = (a) => pointAtAlong(idx, a);
  const vcms = {
    VCMSes: [
      { VCMSID: 1, PositionLon: at(3000)[0], PositionLat: at(3000)[1], Title: '台3線北上10K封閉外車道進行邊坡工程', VCMSCategory: 5, Description: '' },
      { VCMSID: 2, PositionLon: at(4000)[0], PositionLat: at(4000)[1], Title: '台3線南下12K施工封閉內車道', VCMSCategory: 5, Description: '' },
      { VCMSID: 3, PositionLon: at(5000)[0], PositionLat: at(5000)[1], Title: '石虎出沒路段', VCMSCategory: 1, Description: '請小心駕駛' },
      { VCMSID: 4, PositionLon: at(6000)[0], PositionLat: at(6000)[1], Title: '某景點', VCMSCategory: 2, Description: '施工' },
    ],
  };
  const ev = normalizeVCMS(vcms);
  assert.deepEqual(ev.map((x) => x.id), ['VCMS:1', 'VCMS:2']);
  assert.equal(ev[0].type, 'closure');
  assert.equal(directionFromText('台9線雙向'), null);
  const signs = normalizeCMS(
    { CMSs: [{ CMSID: 'A', PositionLon: at(9000)[0], PositionLat: at(9000)[1], RoadName: '台9線', RoadDirection: 'N' }, { CMSID: 'B', PositionLon: at(9500)[0], PositionLat: at(9500)[1], RoadDirection: 'N' }] },
    { CMSLives: [{ CMSID: 'A', Status: 0, Messages: [{ Text: '前方事故　回堵2公里' }] }, { CMSID: 'B', Status: 0, Messages: [{ Text: '行車請保持車距' }] }] },
  );
  assert.equal(signs.length, 1);
  assert.equal(signs[0].type, 'jam');
  const on = matchNotices(idx, [...ev, ...signs, { ...signs[0], id: 'dup' }]);
  // 南下那則方向相反不算；重複看板文字只留一則
  assert.deepEqual(on.map((x) => x.text), ['台3線北上10K封閉外車道進行邊坡工程', '前方事故 回堵2公里']);
});

test('汽車車速：外側只有大車在跑的車道不代表汽車車速', async () => {
  const { avgLaneSpeed } = await import('../public/js/core/traffic.js');
  const { normalizeETag } = await import('../public/js/core/normalize.js');
  // 內側汽車 100、外側只有聯結車 60 → 汽車車速 100（舊算法會得 80）
  assert.equal(avgLaneSpeed([{ speed: 100, cars: 10, heavy: 0 }, { speed: 60, cars: 0, heavy: 5 }]), 100);
  // 依汽車輛數加權
  assert.equal(avgLaneSpeed([{ speed: 100, cars: 3 }, { speed: 80, cars: 1 }]), 95);
  // 沒有車種資料 → 各車道平均
  assert.equal(avgLaneSpeed([{ speed: 100 }, { speed: 60 }]), 80);
  // ETC：只有大貨車資料的路段不採用
  const g = { ETags: [{ ETagGantryID: 'A', PositionLon: 121, PositionLat: 24 }, { ETagGantryID: 'B', PositionLon: 121, PositionLat: 24.1 }] };
  const live = (flows) => ({ ETagPairLives: [{ ETagPairID: 'A-B', Flows: flows }] });
  assert.equal(normalizeETag(g, null, live([{ VehicleType: 41, SpaceMeanSpeed: 70, VehicleCount: 3 }])).length, 0);
  assert.equal(normalizeETag(g, null, live([{ VehicleType: 41, SpaceMeanSpeed: 70, VehicleCount: 3 }, { VehicleType: 31, SpaceMeanSpeed: 95, VehicleCount: 9 }]))[0].speed, 95);
});

test('高乘載：國5北上週日 15–20 時從宜蘭上國道不能走，會改走台9／台2；3 人以上可走', async () => {
  const { hovPoints, HOV_RULES, taipeiParts } = await import('../public/js/core/hov.js');
  const { planRoutes } = await import('../public/js/services/planner.js');
  // 2026-12-13 是星期日；台灣 15:30 = UTC 07:30
  const sun1530 = Date.UTC(2026, 11, 13, 7, 30);
  assert.equal(taipeiParts(sun1530).dow, 0);
  assert.equal(HOV_RULES[0].active(sun1530), true);
  assert.equal(HOV_RULES[0].active(Date.UTC(2026, 11, 13, 12, 30)), false); // 20:30
  assert.equal(HOV_RULES[0].active(Date.UTC(2026, 11, 12, 7, 30)), false); // 週六
  // 合歡山：週六 07:00 管制、09:00 不管制；花季週六 09:00 管制
  assert.equal(HOV_RULES[1].active(Date.UTC(2026, 11, 11, 23, 0)), true); // 週六 07:00（UTC 週五 23:00）
  assert.equal(HOV_RULES[1].active(Date.UTC(2026, 11, 12, 1, 0)), false); // 週六 09:00
  assert.equal(HOV_RULES[1].active(Date.UTC(2027, 4, 15, 1, 0)), true); // 2027-05-15 週六 09:00 花季

  const pts = (a, b, n = 20) => Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  const yilan = [121.753, 24.757];
  const taipei = [121.517, 25.0478];
  const ramp = [121.779, 24.777];
  const mkRoute = (steps, dur) => {
    const coords = steps.flatMap((s) => s.c);
    let dist = 0;
    const st = steps.map((s) => {
      const d = buildRouteIndex(s.c, null).length;
      dist += d;
      return { name: s.name, ref: s.ref || '', distance: d, maneuver: { type: s.type || 'turn', location: s.c[0] } };
    });
    return { distance: dist, duration: dur, geometry: { coordinates: coords }, legs: [{ steps: st }] };
  };
  const viaN5 = mkRoute(
    [
      { name: '大福路', ref: '192', c: pts(yilan, ramp) },
      { name: '宜蘭交流道', type: 'on ramp', c: pts(ramp, [121.779, 24.784], 2) },
      { name: '蔣渭水高速公路', ref: '5', type: 'merge', c: pts([121.779, 24.784], [121.651, 25.005]) },
      { name: '北深路', ref: '106', c: pts([121.651, 25.005], taipei) },
    ],
    3400,
  );
  const viaT9 = mkRoute(
    [
      { name: '北宜路', ref: '9', c: pts(yilan, [121.723, 24.905]) },
      { name: '坪林交流道', type: 'on ramp', c: pts([121.713, 24.942], [121.711, 24.945], 2) },
      { name: '蔣渭水高速公路', ref: '5', type: 'merge', c: pts([121.711, 24.945], [121.651, 25.005]) },
      { name: '北深路', ref: '106', c: pts([121.651, 25.005], taipei) },
    ],
    4900,
  );
  const r0 = { raw: viaN5, index: buildRouteIndex(viaN5.geometry.coordinates, null) };
  const hp = hovPoints(r0, sun1530);
  assert.equal(hp.length, 1);
  assert.equal(hp[0].active, true);
  assert.equal(hovPoints({ raw: viaT9, index: buildRouteIndex(viaT9.geometry.coordinates, null) }, sun1530).length, 0, '坪林上國5不管制');

  const deps = { fetchRoutes: async (p) => (p.length === 2 ? [viaN5] : [viaT9]) };
  const a = await planRoutes(yilan, taipei, { now: sun1530 }, deps);
  assert.equal(a.best.raw, viaT9, '管制時段改走台9');
  assert.ok(a.routes.some((r) => r.hovBlocked), '被擋的國5路線仍列出說明');
  const b = await planRoutes(yilan, taipei, { now: sun1530, hov3: true }, deps);
  assert.equal(b.best.raw, viaN5, '3 人以上照走國5');
  const c = await planRoutes(yilan, taipei, { now: Date.UTC(2026, 11, 13, 1, 0) }, deps); // 週日 09:00
  assert.equal(c.best.raw, viaN5, '非管制時段照走國5');
});

test('路線清單最多 3 條', async () => {
  const { planRoutes, MAX_ROUTES } = await import('../public/js/services/planner.js');
  assert.equal(MAX_ROUTES, 3);
  const o = [121.0, 24.5];
  const d = [121.0, 24.8];
  let n = 0;
  const deps = {
    async fetchRoutes(points) {
      // 每次都給一條不同道路、不同時間的路線
      const out = [];
      for (let k = 0; k < 3; k++) {
        n++;
        const mid = [121.0 + n * 0.02, 24.65];
        const c = [o, mid, d];
        const idx = buildRouteIndex(c, null);
        out.push({ distance: idx.length, duration: 2000 + n * 30, geometry: { coordinates: c }, legs: [{ steps: [{ name: `路${n}`, ref: `${n}`, distance: idx.length, maneuver: { type: 'depart' } }] }] });
      }
      return out;
    },
  };
  const { routes } = await planRoutes(o, d, { now: Date.now() }, deps);
  assert.ok(n > 3);
  assert.equal(routes.length, 3);
  for (let i = 1; i < routes.length; i++) assert.ok(routes[i].trafficDuration >= routes[i - 1].trafficDuration, '由快到慢');
});

test('道路代號：省道念台3線、縣道念縣129線', async () => {
  const { roadLabel } = await import('../public/js/core/roads.js');
  const { roadName } = await import('../public/js/core/instructions.js');
  assert.equal(roadLabel('3', '豐勢路二段'), '台3');
  assert.equal(roadLabel('106乙', '文山路三段'), '縣106乙');
  assert.equal(roadLabel('191甲', ''), '縣191甲');
  assert.equal(roadLabel('14甲', ''), '台14甲');
  assert.equal(roadName({ name: '豐勢路二段', ref: '3' }), '豐勢路二段（台3線）');
  assert.equal(roadName({ name: '蔣渭水高速公路', ref: '5' }), '蔣渭水高速公路（國5）');
  assert.equal(roadName({ name: '', ref: '129' }), '縣129線');
});

test('測速（參考南極星）：警政署資料、種類、提醒距離、超速、區間測速平均車速', async () => {
  const { parseCSV, normalizeCameraRecords } = await import('../public/js/core/speedcams.js');
  const { alertDistances, cameraKind, isOver, updateAverageZone, parseCameraDirection: pd } = await import('../public/js/core/camera.js');
  const csv = `CityName,RegionName,Address,DeptNm,BranchNm,Longitude,Latitude,direct,limit
設置縣市,設置市區鄉鎮,設置地址,管轄警局,管轄分局,經度,緯度,拍攝方向,速限
基隆市,七堵區,台62線快速道路1.7K至0.7K(瑪陵隧道東往西)區間測速,基隆市警察局,七堵分局,121.7,25.1,東往西,70
澎湖縣,馬公市,馬公市中華路與六合路岔路口(兼闖紅燈),澎湖縣警察局,馬公分局,119.5,23.5,西南向東北,50
新北市,新店區,台9線19K至23.1K（雙向）,新北市警察局,新店分局,121.5,24.9,東西雙向(區間測速),40`;
  const c = normalizeCameraRecords(parseCSV(csv));
  assert.equal(c.length, 3);
  assert.deepEqual([c[0].kind, c[0].length, c[0].limit, c[0].dir], ['average', 1000, 70, 270]);
  assert.deepEqual([c[1].kind, c[1].red, c[1].dir], ['fixed', true, 45]);
  assert.deepEqual([c[2].kind, c[2].length, c[2].dir], ['average', 4100, null]);
  assert.equal(cameraKind(c[1]), '測速兼闖紅燈');
  assert.deepEqual(alertDistances({ limit: 100 }), [1000, 500]);
  assert.deepEqual(alertDistances({ limit: 50 }), [500, 200]);
  assert.equal(pd('東西向'), null);
  assert.equal(isOver(62, 60), true);
  assert.equal(isOver(60, 60), false);
  // 區間測速：1 公里、限速 70；通過起點後 30 秒走了 700 m → 平均 84 km/h
  const st = {};
  const cams = [{ kind: 'average', along: 1000, limit: 70, length: 1000 }];
  assert.equal(updateAverageZone(st, cams, 900, 0).zone, null);
  assert.equal(updateAverageZone(st, cams, 1010, 0).event, 'enter');
  const mid = updateAverageZone(st, cams, 1710, 30_000).zone;
  assert.ok(Math.abs(mid.avg - 84) < 1.5, `avg ${mid.avg}`);
  assert.equal(Math.round(mid.remaining), 290);
  assert.equal(updateAverageZone(st, cams, 2010, 45_000).event, 'exit');
  assert.equal(updateAverageZone(st, cams, 2050, 46_000).zone, null, '同一區間不重複進入');
});

test('台灣地址拆解（給 Nominatim 分欄位查門牌）', async () => {
  const { parseTwAddress, labelFromNominatim } = await import('../public/js/core/address.js');
  assert.deepEqual(parseTwAddress('台中市北區三民路三段129號'), { road: '三民路三段', county: '臺中市', dist: '北區', no: '129' });
  assert.deepEqual(parseTwAddress('高雄市前鎮區中華五路789號'), { road: '中華五路', county: '高雄市', dist: '前鎮區', no: '789' });
  assert.deepEqual(parseTwAddress('新北市板橋區縣民大道二段7號5樓'), { road: '縣民大道二段', county: '新北市', dist: '板橋區', no: '7' });
  assert.deepEqual(parseTwAddress('臺北市信義區市府路１號'), { road: '市府路', county: '臺北市', dist: '信義區', no: '1' });
  assert.deepEqual(parseTwAddress('404台中市北區三民路三段129之3號'), { road: '三民路三段', county: '臺中市', dist: '北區', no: '129' });
  assert.deepEqual(parseTwAddress('台中市西屯區文華路100巷5號'), { road: '文華路', county: '臺中市', dist: '西屯區', lane: '100', no: '5' });
  assert.equal(parseTwAddress('中友百貨'), null, '店名不是地址');
  assert.equal(parseTwAddress('台北101'), null);
  const lbl = labelFromNominatim({ name: '', address: { house_number: '129', road: '三民路三段', suburb: '北區', city: '臺中市' } });
  assert.equal(lbl.name, '臺中市北區三民路三段129號');
});

test('規劃時間預算：慢的候選路線不等，主要路線照常回傳', async () => {
  const { planRoutes } = await import('../public/js/services/planner.js');
  const o = [120.6, 24.1];
  const d = [120.9, 24.5]; // 約 50 km，會做走廊探索
  let calls = 0;
  const deps = {
    async fetchRoutes(points) {
      calls++;
      const c = points;
      const idx = buildRouteIndex(c, null);
      const route = { distance: idx.length, duration: 3000, geometry: { coordinates: c }, legs: [{ steps: [{ name: '台1線', ref: '1', distance: idx.length, maneuver: { type: 'depart' } }] }] };
      if (points.length > 2) await new Promise((r) => setTimeout(r, 3000)); // 走廊候選很慢
      return [route];
    },
  };
  const t = Date.now();
  const { routes, best } = await planRoutes(o, d, { now: Date.now() }, deps, { budgetMs: 300 });
  assert.ok(Date.now() - t < 1500, `應在預算內回傳，實際 ${Date.now() - t} ms`);
  assert.ok(best && routes.length >= 1);
  assert.ok(calls > 1, '走廊候選有送出');
});

test('語音頻率：市區少講、高速公路照常提醒', async () => {
  const v = await import('../public/js/core/voice.js');
  assert.equal(v.isHighwayStep({ name: '中山高速公路', ref: '國道1號' }), true);
  assert.equal(v.isHighwayStep({ name: '西濱快速公路', ref: '台61線' }), true);
  assert.equal(v.isHighwayStep({ name: '', ref: '74' }), true);
  assert.equal(v.isHighwayStep({ name: '臺灣大道二段', ref: '台12' }), false);
  assert.equal(v.isHighwayStep({ name: '五權路', ref: '' }), false);
  assert.equal(v.isSilentStep({ maneuver: { type: 'new name' } }), true, '路名改變不講');
  assert.equal(v.isSilentStep({ maneuver: { type: 'continue', modifier: 'straight' } }), true);
  assert.equal(v.isSilentStep({ maneuver: { type: 'turn', modifier: 'left' } }), false);
  assert.deepEqual(v.turnThresholds(false), [150], '市區每個轉彎只講一次');
  assert.deepEqual(v.turnThresholds(true), [1000, 300, 60]);
  assert.deepEqual(v.cameraDistances({ limit: 50 }, false), [250]);
  assert.deepEqual(v.cameraDistances({ limit: 100 }, true), [1000, 500]);
  const { cameraAlerts } = await import('../public/js/core/camera.js');
  const ann = new Set();
  const cams = [{ along: 1000, limit: 50 }];
  assert.equal(cameraAlerts(cams, 600, ann, (c) => v.cameraDistances(c, false)).length, 0, '400 m 外不講');
  assert.equal(cameraAlerts(cams, 760, ann, (c) => v.cameraDistances(c, false)).length, 1);
  assert.equal(cameraAlerts(cams, 900, ann, (c) => v.cameraDistances(c, false)).length, 0, '只講一次');
});

test('語音輸入目的地：去掉「導航到」等開頭', async () => {
  const { destFromSpeech } = await import('../public/js/core/address.js');
  assert.equal(destFromSpeech('導航到台北101'), '台北101');
  assert.equal(destFromSpeech('我要去逢甲夜市。'), '逢甲夜市');
  assert.equal(destFromSpeech('帶我去中友百貨'), '中友百貨');
  assert.equal(destFromSpeech('請導航到台中市北區三民路三段129號'), '台中市北區三民路三段129號');
  assert.equal(destFromSpeech('回家'), '家');
  assert.equal(destFromSpeech('日月潭'), '日月潭');
});

test('路況顏色：<20 咖啡、20～39 紅、40～59 橘、60+ 綠，依車速分段', async () => {
  const { speedClass, speedSegments } = await import('../public/js/core/traffic.js');
  assert.equal(speedClass(0), 'stop');
  assert.equal(speedClass(19), 'stop');
  assert.equal(speedClass(20), 'jam');
  assert.equal(speedClass(39), 'jam');
  assert.equal(speedClass(40), 'slow');
  assert.equal(speedClass(59), 'slow');
  assert.equal(speedClass(60), 'free');
  assert.equal(speedClass(NaN), null);
  const segs = speedSegments(
    [{ along: 5000, speed: 5 }, { along: 6000, speed: 8 }, { along: 9000, speed: 30 }],
    [{ startAlong: 0, endAlong: 12000, speed: 70 }],
    12000,
  );
  // ETC 整段 70（綠），VD 在 5～6 km 回報幾乎停止（咖啡），9 km 處 30（紅）
  assert.deepEqual(segs.map((s) => s.cls), ['free', 'stop', 'free', 'jam', 'free']);
  assert.equal(segs[1].start, 4000);
  assert.equal(segs[1].end, 7000);
  assert.equal(segs[1].speed, 5);
});

test('車速 0 持續 2 分鐘以上：深咖啡色；沒車經過不算停住', async () => {
  const { avgLaneSpeed, StopTracker, speedClass, speedSegments } = await import('../public/js/core/traffic.js');
  // 車道都 0、占有率高 → 車子停在偵測器上
  assert.equal(avgLaneSpeed([{ speed: 0, occ: 80 }, { speed: 0, occ: 60 }]), 0);
  // 車道都 0、占有率 0 → 沒車經過，不是塞車
  assert.equal(avgLaneSpeed([{ speed: 0, occ: 0 }, { speed: 0, occ: 0 }]), null);
  const st = new StopTracker();
  const t0 = Date.parse('2026-12-11T08:00:00+08:00') / 1000;
  const at = (sec) => new Date((t0 + sec) * 1000).toISOString();
  st.update([{ key: 'A#0', speed: 0, time: at(0) }], t0);
  st.update([{ key: 'A#0', speed: 0, time: at(60) }], t0 + 60);
  assert.equal(st.stoppedSec('A#0'), 60);
  assert.equal(speedClass(0, st.stoppedSec('A#0')), 'stop', '停 1 分鐘：咖啡色');
  st.update([{ key: 'A#0', speed: 0, time: at(120) }], t0 + 120);
  assert.equal(speedClass(0, st.stoppedSec('A#0')), 'halt', '停 2 分鐘：深咖啡色');
  st.update([{ key: 'A#0', speed: 12, time: at(180) }], t0 + 180);
  assert.equal(st.stoppedSec('A#0'), 0, '動了就重新計時');
  const segs = speedSegments([{ along: 3000, speed: 0, stoppedSec: 150 }], [], 10000);
  assert.equal(segs[0].cls, 'halt');
});

test('多個目的地：依序經過停靠點，路線包含所有點', async () => {
  const { planWithStops } = await import('../public/js/services/planner.js');
  const o = [120.68, 24.15];
  const s1 = [120.70, 24.20];
  const d = [120.72, 24.25];
  let asked = null;
  const deps = {
    async fetchRoutes(points) {
      asked = points;
      const idx = buildRouteIndex(points, null);
      return [{ distance: idx.length, duration: 1200, geometry: { coordinates: points }, legs: points.slice(1).map(() => ({ steps: [{ name: '台3線', ref: '3', distance: idx.length / 2, maneuver: { type: 'depart' } }] })) }];
    },
  };
  const r = await planWithStops(o, [s1], d, { now: Date.now() }, deps);
  assert.deepEqual(asked, [o, s1, d], '依序：起點 → 第 1 個目的地 → 最後目的地');
  assert.equal(r.stops, 1);
  assert.ok(r.alley.valid);
});

test('天氣語音：只念溫度、風速、下雨；特殊天氣才多講', async () => {
  const { weatherSpeech } = await import('../public/js/core/weather-codes.js');
  const nice = weatherSpeech({ temp: 28, wind: 12, gust: 20, rain: 0, precipProb: 10, soonProb: 20, code: 1, visibility: 20000, isDay: 0, feels: 36 });
  assert.equal(nice, '溫度28度，風速12公里，不會下雨。');
  assert.match(weatherSpeech({ temp: 25, wind: 8, rain: 0, precipProb: 30, soonProb: 70, code: 3 }), /可能會下雨，機率70%/);
  assert.match(weatherSpeech({ temp: 25, wind: 8, rain: 1.2, code: 61 }), /正在下雨。$/);
  assert.match(weatherSpeech({ temp: 18, wind: 5, rain: 0, code: 45, visibility: 300 }), /特殊天氣：大霧，能見度只有300公尺/);
  assert.match(weatherSpeech({ temp: 26, wind: 70, gust: 110, rain: 25, code: 65 }), /特殊天氣：颱風等級強風，陣風110公里、豪大雨/);
  for (const t of [nice]) assert.doesNotMatch(t, /注意|小心|平安|夜間|體感/);
});

test('巷弄：目的地在巷子裡要能導航，繞塞車鑽巷子不行', async () => {
  const { limitAlleyAccess } = await import('../public/js/core/alley.js');
  const st = (name, distance = 100) => ({ name, distance, maneuver: { type: 'turn' } });
  const mk = (...legs) => ({ legs: legs.map((names) => ({ steps: names.map((n) => (typeof n === 'string' ? st(n) : n)) })) });
  // 巷子裡沒有路名的小段，不能讓進巷子那段被誤判成違規
  const inLane = analyzeAlleys(mk(['中山路', '中山路100巷', '', '中山路100巷5弄']));
  assert.equal(inLane.valid, true);
  assert.equal(inLane.accessMeters, 200);
  // 中途目的地在巷子裡：進出那個巷子也算接駁
  const viaLane = analyzeAlleys(mk(['中山路', '民生路20巷'], ['民生路20巷', '民生路', '五權路']));
  assert.equal(viaLane.valid, true);
  // 兩條大路之間鑽巷子：一樣違規
  assert.equal(analyzeAlleys(mk(['中山路', '', '延吉街100巷', '敦化南路'])).valid, false);
  // 目的地在巷子裡，但有一條提早鑽巷子繞塞車（多走 600 m 巷弄）→ 不可走
  const direct = { alley: analyzeAlleys(mk(['五權路', '中山路', '中山路100巷'])) };
  const sneaky = { alley: analyzeAlleys(mk(['五權路', '五權路8巷', st('公園路3巷', 500), '中山路100巷'])) };
  assert.equal(sneaky.alley.valid, true, '單看自己，結尾的巷弄都算接駁');
  limitAlleyAccess([direct, sneaky]);
  assert.equal(direct.alley.valid, true);
  assert.equal(sneaky.alley.valid, false);
  assert.ok(sneaky.alley.violations.includes('進出巷弄時多繞巷子'));
});

test('巷弄：目的地在巷子裡又沒有完全不經巷弄的路，仍要規劃出路線', async () => {
  const st = (name, distance = 500) => ({ name, distance, maneuver: { type: 'turn' }, intersections: [] });
  const fake = (names) => ({
    distance: 2000, duration: 300, weight: 300,
    geometry: { type: 'LineString', coordinates: [[120.68, 24.14], [120.685, 24.145], [120.69, 24.15]] },
    legs: [{ steps: names.map((n) => st(n)), distance: 2000, duration: 300 }],
  });
  const deps = { fetchRoutes: async (pts) => (pts.length === 2 ? [fake(['五權路', '民權路10巷', '中山路', '中山路100巷'])] : []) };
  const { planRoutes } = await import('../public/js/services/planner.js');
  const { best } = await planRoutes([120.68, 24.14], [120.69, 24.15], { now: Date.now() }, deps, { budgetMs: 500 });
  assert.ok(best, '有路線可以導航');
  assert.equal(best.alley.forced, true);
});

test('國道優先：里程計算、經過點、挑路線', async () => {
  const { highwayMeters, highwayVias, pickHighwayPreferred } = await import('../public/js/core/highway.js');
  const raw = { legs: [{ steps: [{ name: '五權路', distance: 2000 }, { name: '', ref: '國1', distance: 30000 }, { name: '台中交流道', distance: 800 }, { name: '', ref: '74', distance: 5000 }] }] };
  assert.equal(highwayMeters(raw), 35800);
  // 台中 → 台北方向（往北）：只挑方向相同、在中段的國道偵測器
  const o = [120.68, 24.15], d = [121.52, 25.05];
  const vds = [
    { id: 'a', lon: 121.1, lat: 24.6, cls: 'freeway', road: '國道1號', links: [{ bearing: 20 }] },
    { id: 'b', lon: 121.1, lat: 24.62, cls: 'freeway', road: '國道1號', links: [{ bearing: 200 }] }, // 對向
    { id: 'c', lon: 121.0, lat: 24.55, cls: 'freeway', road: '國道3號', links: [{ bearing: 35 }] },
    { id: 'e', lon: 120.7, lat: 24.16, cls: 'freeway', road: '國道1號', links: [{ bearing: 20 }] }, // 太靠近起點
    { id: 'f', lon: 121.05, lat: 24.6, cls: 'city', road: '中正路', links: [{ bearing: 20 }] }, // 不是國道
  ];
  const v = highwayVias(o, d, vds);
  assert.equal(v.length, 2);
  assert.deepEqual(v.map((x) => x.road).sort(), ['國道1號', '國道3號']);
  assert.deepEqual(highwayVias(o, [120.70, 24.16], vds), [], '短程不找');
  // 挑路線：快 1 小時（市區 0 km）vs 慢 10 分鐘（國道 80 km）→ 選國道；慢 40 分鐘 → 太慢不選
  const mk = (t, hw, dist) => ({ trafficDuration: t, hwMeters: hw, raw: { distance: dist } });
  const fast = mk(3600, 0, 70000), hw = mk(4200, 80000, 85000), slow = mk(6000, 120000, 125000);
  assert.equal(pickHighwayPreferred([fast, hw, slow]), hw, '少走 65 km 平面道路、多 10 分鐘 → 選國道');
  assert.equal(pickHighwayPreferred([fast]), null, '沒有國道路線 → 照最快');
});

test('國道優先：國道里程只多一點點，不值得多花時間', async () => {
  const { pickHighwayPreferred } = await import('../public/js/core/highway.js');
  const mk = (t, hw, dist) => ({ trafficDuration: t, hwMeters: hw, raw: { distance: dist } });
  const fast = mk(2580, 35300, 41000), longer = mk(3240, 48200, 51000); // 台南→高雄：平面少 0.7 km、多 11 分鐘 → 不換
  assert.equal(pickHighwayPreferred([fast, longer]), fast);
  const zl = mk(2160, 32900, 36000), zl2 = mk(2760, 40500, 43000); // 中壢→新竹：平面反而更多 → 不換
  assert.equal(pickHighwayPreferred([zl, zl2]), zl);
  const city = mk(1920, 11400, 28700), ring = mk(2100, 33700, 36000); // 北屯→彰化：平面少 15 km、多 3 分鐘 → 換
  assert.equal(pickHighwayPreferred([city, ring]), ring);
});

test('版本號：App 與 sw.js 一致（自動更新靠這個比對）', async () => {
  const { readFileSync } = await import('node:fs');
  const { APP_VERSION } = await import('../public/js/config.js');
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.equal(sw.match(/VERSION\s*=\s*'([^']+)'/)[1], APP_VERSION);
});

test('加油站、停車場：解析、附近、沿途', async () => {
  const { parseFuel, parseParking, nearby, alongRoute } = await import('../public/js/core/poi.js');
  const fuel = parseFuel({ brands: ['中油', '台塑'], items: [
    [120.680, 24.150, '中油五權站', '台中市', 0, 0, '00:00-24:00', 1 | 2 | 4 | 8 | 16],
    [120.700, 24.150, '台塑某站', '', 1, 0, '', 0],
    [121.500, 25.000, '台北站', '', 0, 0, '07:00-21:00', 2],
  ] });
  assert.deepEqual(fuel[0].tags, ['24小時', '92', '95', '98', '柴油', '自助']);
  assert.equal(fuel[1].brand, '台塑');
  const near = nearby(fuel, [120.684, 24.149], { radius: 5000 });
  assert.deepEqual(near.map((x) => x.name), ['中油五權站', '台塑某站'], '依距離排序、遠的不列');
  const park = parseParking({ items: [[120.68, 24.15, '', '', 120, '收費', '地下', 0]] });
  assert.equal(park[0].name, '地下停車場');
  assert.deepEqual(park[0].tags, ['約 120 格', '收費', '地下']);
  // 沿途：往東的路線，前方 300 m 內的才列，後面的不列
  const index = buildRouteIndex([[120.670, 24.150], [120.690, 24.150], [120.710, 24.150]]);
  const ahead = alongRoute(fuel, index, 1500, { maxOff: 300 });
  assert.deepEqual(ahead.map((x) => x.name), ['台塑某站'], '中油五權站已經開過了');
});

import { sunTimes, isNight, resolveBasemap, BASEMAPS } from '../public/js/core/basemap.js';
test('底圖：台中 12/11 日出約 6:30、日落約 17:10，晚上自動換深色', () => {
  const d = new Date('2026-12-11T04:00:00Z'); // 台灣中午
  const t = sunTimes(24.14, 120.68, d);
  const tw = (ms) => { const x = new Date(ms + 8 * 36e5); return x.getUTCHours() * 60 + x.getUTCMinutes(); };
  assert.ok(Math.abs(tw(t.rise) - (6 * 60 + 30)) <= 12, `日出 ${tw(t.rise)}`);
  assert.ok(Math.abs(tw(t.set) - (17 * 60 + 10)) <= 12, `日落 ${tw(t.set)}`);
  assert.equal(isNight(new Date('2026-12-11T04:00:00Z'), 24.14, 120.68), false); // 12:00
  assert.equal(isNight(new Date('2026-12-11T11:00:00Z'), 24.14, 120.68), true); // 19:00
  assert.equal(isNight(new Date('2026-12-10T21:00:00Z'), 24.14, 120.68), true); // 05:00
  assert.equal(resolveBasemap('auto', false), 'emap');
  assert.equal(resolveBasemap('auto', true), 'dark');
  assert.equal(resolveBasemap('photo', true), 'photo');
  assert.equal(resolveBasemap('亂打', false), 'emap');
  for (const b of Object.values(BASEMAPS)) assert.ok(!/key|token/i.test(b.url), '不能用要金鑰的地圖');
});

test('巷弄：開「可以走巷弄」時，經過巷弄比較快就選巷弄；關掉維持不走巷弄', async () => {
  const { planRoutes } = await import('../public/js/services/planner.js');
  const o = [121.0, 24.5], d = [121.0, 24.52], mid = [121.01, 24.51];
  const mk = (names, duration) => {
    const c = [o, mid, d];
    return { distance: 2500, duration, geometry: { coordinates: c }, legs: [{ steps: names.map((n, i) => ({ name: n, ref: '', distance: 800, maneuver: { type: i ? 'turn' : 'depart', location: c[Math.min(i, 2)] } })) }] };
  };
  const deps = {
    async fetchRoutes(points) {
      if (points.length !== 2) return [];
      return [mk(['中山路', '延吉街100巷', '敦化南路'], 300), mk(['中山路', '民生路', '敦化南路'], 600)];
    },
  };
  const on = await planRoutes(o, d, { now: Date.now(), allowAlleys: true }, deps);
  assert.equal(on.best.raw.duration, 300, '巷弄快 5 分鐘 → 走巷弄');
  assert.equal(on.best.alley.allowed, true);
  assert.equal(on.best.alley.alleyMeters, 800, '巷弄長度仍記著');
  const off = await planRoutes(o, d, { now: Date.now() }, deps);
  assert.equal(off.best.raw.duration, 600, '關掉 → 不走巷弄');
});

test('Google 地圖連結：地點、路線規劃（真實分享連結格式）', async () => {
  const { findGoogleMapsUrl, parseGoogleMapsUrl, sharedTitle, isGoogleShortUrl } = await import('../public/js/core/gmaps.js');
  // iPhone 分享出來的文字：店名＋短網址
  const shared = 'Nonbiri Coffee Shop\nhttps://maps.app.goo.gl/i7AkrGPieYNHVXbn6';
  assert.deepEqual(findGoogleMapsUrl(shared), { url: 'https://maps.app.goo.gl/i7AkrGPieYNHVXbn6', short: true });
  assert.equal(sharedTitle(shared), 'Nonbiri Coffee Shop');
  assert.ok(isGoogleShortUrl('https://maps.app.goo.gl/abc'));
  assert.ok(!isGoogleShortUrl('https://evil.example/maps.app.goo.gl/'));
  assert.equal(findGoogleMapsUrl('隨便打的字 https://example.com/x'), null);
  // 短網址跳轉後的地點網址：用圖釘座標 !3d!4d，不用畫面中心 @
  const a = parseGoogleMapsUrl('https://www.google.com.tw/maps/place/Always+Day+One+Cafe/@25.081314,121.5427652,17z/data=!3m1!4b1!4m6!3m5!1s0x3442ad25ac559483:0xe45d470a92170d67!8m2!3d25.081314!4d121.5453401!16s%2Fg%2F11sqvq3k1h?q=always+day+one&entry=tts');
  assert.equal(a.kind, 'place');
  assert.equal(a.points[0].name, 'Always Day One Cafe');
  assert.deepEqual(a.points[0].p, [121.5453401, 25.081314]);
  // 路線規劃（地名＋data 座標）：第一個是起點不用，目的地用 data 裡的座標
  const d = parseGoogleMapsUrl('https://www.google.com/maps/dir/%E5%8F%B0%E4%B8%AD%E8%BB%8A%E7%AB%99/%E9%80%A2%E7%94%B2%E5%A4%A7%E5%AD%B8/@24.16,120.66,13z/data=!4m14!4m13!1m5!1m1!1s0x1:0x2!2m2!1d120.6853!2d24.1373!1m5!1m1!1s0x3:0x4!2m2!1d120.6467!2d24.1789!3e0');
  assert.equal(d.kind, 'dir');
  assert.equal(d.points.length, 1);
  assert.equal(d.points[0].name, '逢甲大學');
  assert.deepEqual(d.points[0].p, [120.6467, 24.1789]);
  // 起點是「我的位置」（沒有 data 座標）＋經過點＋目的地
  const d2 = parseGoogleMapsUrl('https://www.google.com/maps/dir//%E4%B8%AD%E5%8F%8B%E7%99%BE%E8%B2%A8/%E5%BD%B0%E5%8C%96%E8%BB%8A%E7%AB%99/data=!4m13!4m12!1m0!1m5!1m1!1s0x5:0x6!2m2!1d120.685!2d24.152!1m5!1m1!1s0x7:0x8!2m2!1d120.538!2d24.081!3e0');
  assert.deepEqual(d2.points.map((x) => x.name), ['中友百貨', '彰化車站']);
  assert.deepEqual(d2.points[1].p, [120.538, 24.081]);
  // 官方 api=1 格式（含經過點、座標與地址混用）
  const d3 = parseGoogleMapsUrl('https://www.google.com/maps/dir/?api=1&origin=37.10128333%2C-111.873205&destination=36.876343%2C-111.5028016&waypoints=36.93792667%2C-111.49687667%7C1501+Coppermine+Rd%2C+Page%2C+AZ+86040&travelmode=driving');
  assert.equal(d3.points.length, 3);
  assert.deepEqual(d3.points[0].p, [-111.49687667, 36.93792667]);
  assert.equal(d3.points[1].name, '1501 Coppermine Rd, Page, AZ 86040');
  assert.equal(d3.points[1].p, null);
  assert.deepEqual(d3.points[2].p, [-111.5028016, 36.876343]);
  // 只有搜尋文字（沒有座標）：交給 F14 查地名
  const s = parseGoogleMapsUrl('https://maps.google.com/?q=%E5%8F%B0%E4%B8%AD%E5%B8%82%E6%94%BF%E5%BA%9C');
  assert.deepEqual(s.points[0], { name: '台中市政府', p: null });
  assert.deepEqual(parseGoogleMapsUrl('https://maps.google.com/?q=24.16,120.64').points[0].p, [120.64, 24.16]);
});


test('F-14 游標：機翼隨車速收放＋比例符合真機（翼展 19.5／11.7 m）', async () => {
  const { sweepForSpeed, wingTransform, jetSVG, PIVOT_L } = await import('../public/js/core/jet.js');
  assert.equal(sweepForSpeed(30), 20);
  assert.equal(sweepForSpeed(75), 32);
  assert.equal(sweepForSpeed(100), 44, '100 剛好收一半');
  assert.equal(sweepForSpeed(101), 68);
  assert.equal(sweepForSpeed(undefined), 20);
  assert.equal(wingTransform('R', 68), 'translate(64.5px, 52px) rotate(68deg)');
  assert.ok(jetSVG().includes('class="wing wl"'));
  // 比例：機鼻 y=3 到尾噴口 y=95.5 = 19.1 m
  const perM = 92.5 / 19.1;
  const span = (sw) => { const a = (sw * Math.PI) / 180; const tip = Math.min(...[[-33.8, -1.5], [-33.8, 5]].map(([x, y]) => PIVOT_L[0] + x * Math.cos(a) + y * Math.sin(a))); return ((50 - tip) * 2) / perM; };
  assert.ok(Math.abs(span(20) - 19.54) < 0.6, `張開翼展 ${span(20).toFixed(1)} m`);
  assert.ok(Math.abs(span(68) - 11.65) < 0.6, `收到底翼展 ${span(68).toFixed(1)} m`);
});

test('地址：開頭的郵遞區號要去掉', async () => {
  const { normalizeQuery, parseTwAddress } = await import('../public/js/core/address.js');
  assert.equal(normalizeQuery('970花蓮縣花蓮市中山路100號'), '花蓮縣花蓮市中山路100號');
  assert.equal(normalizeQuery('10491 台北市中山區南京東路二段1號'), '台北市中山區南京東路二段1號');
  assert.equal(normalizeQuery('970-01花蓮縣花蓮市中正路'), '花蓮縣花蓮市中正路');
  assert.equal(normalizeQuery('101大樓'), '101大樓', '數字開頭的地標名稱不能被吃掉（只有 3 碼以上且後面接中文才算）');
  assert.equal(parseTwAddress(normalizeQuery('970花蓮縣花蓮市中山路100號')).no, '100');
});

test('地址：Google 地址含郵遞區號、村里、鄰也能拆對', async () => {
  const { normalizeQuery, parseTwAddress } = await import('../public/js/core/address.js');
  assert.deepEqual(parseTwAddress(normalizeQuery('970花蓮縣花蓮市主農里中正路110巷28號國光民宿')), { road: '中正路', county: '花蓮縣', dist: '花蓮市', lane: '110', no: '28' });
  assert.equal(parseTwAddress('台中市西屯區福安里5鄰福科路100號').road, '福科路');
  assert.equal(parseTwAddress('屏東縣里港鄉中山路1號').dist, '里港鄉', '「里港鄉」不是村里');
});

test('門牌推算：同側內插、精確命中、只有一邊', async () => {
  const { locateHouse, houseNo, addrQuery, validAddrPart, inDistrict } = await import('../public/js/core/address.js');
  assert.deepEqual(houseNo('123之1號'), { n: 123, sub: '1' });
  assert.deepEqual(houseNo('45-2'), { n: 45, sub: '2' });
  const pts = [
    { hn: '100', lon: 120.0, lat: 24.0 },
    { hn: '120', lon: 120.002, lat: 24.0 },
    { hn: '101', lon: 120.0, lat: 24.001 },
    { hn: '121', lon: 120.002, lat: 24.001 },
    { hn: '130之1', lon: 120.01, lat: 24.0 },
  ];
  const a = locateHouse(pts, '110'); // 雙號：100～120 中間
  assert.equal(a.exact, false);
  assert.ok(Math.abs(a.lon - 120.001) < 1e-9 && a.lat === 24.0);
  assert.deepEqual(a.from, ['100', '120']);
  const b = locateHouse(pts, '111'); // 單號那一側
  assert.ok(Math.abs(b.lat - 24.001) < 1e-9);
  assert.equal(locateHouse(pts, '120').exact, true);
  assert.equal(locateHouse(pts, '130').from[0], '130之1');
  assert.deepEqual(locateHouse(pts, '90').from, ['100']);
  assert.equal(locateHouse([], '1'), null);
  assert.ok(validAddrPart('羅東鎮') && validAddrPart('中正路110巷'));
  assert.ok(!validAddrPart('中正路"];out;') && !validAddrPart(''));
  assert.match(addrQuery('宜蘭縣', '羅東鎮', '中正路'), /area\["name"="羅東鎮"\]\["admin_level"="7"\]/);
  assert.ok(inDistrict({ address: { town: '羅東鎮' } }, '羅東鎮'));
  assert.ok(!inDistrict({ address: { town: '冬山鄉' } }, '羅東鎮'));
  assert.ok(inDistrict({ address: { suburb: '臺中市' } }, null));
});

test('_worker.js 與 server.js 的 addrQuery 和前端相同', async () => {
  const { addrQuery } = await import('../public/js/core/address.js');
  for (const f of ['../public/_worker.js', '../server.js']) {
    const src = await (await import('node:fs/promises')).readFile(new URL(f, import.meta.url), 'utf8');
    const fn = new Function(`${src.match(/function addrQuery[\s\S]*?\n}\n/)[0]}; return addrQuery;`)();
    assert.equal(fn('宜蘭縣', '羅東鎮', '中正路'), addrQuery('宜蘭縣', '羅東鎮', '中正路'));
    assert.equal(fn('臺中市', null, '崇德路三段'), addrQuery('臺中市', null, '崇德路三段'));
  }
});

test('縣市簡寫：彰化旭光路190號', async () => {
  const { parseTwAddress } = await import('../public/js/core/address.js');
  assert.deepEqual(parseTwAddress('彰化旭光路190號'), { county: '彰化縣', road: '旭光路', no: '190' });
  assert.deepEqual(parseTwAddress('台中公益路二段51號'), { county: '臺中市', road: '公益路二段', no: '51' });
  assert.equal(parseTwAddress('彰化市旭光路190號').dist, '彰化市');
  assert.equal(parseTwAddress('彰化縣彰化市旭光路190號').county, '彰化縣');
  assert.equal(parseTwAddress('旭光路190號').road, '旭光路');
});

test('_worker.js 與 server.js 的 /api/route 只接受路線查詢格式', async () => {
  const fs = await import('node:fs/promises');
  const pats = [];
  for (const f of ['../public/_worker.js', '../server.js']) {
    const src = await fs.readFile(new URL(f, import.meta.url), 'utf8');
    pats.push(src.match(/const ROUTE_PATH = (\/.*\/);/)[1]);
  }
  assert.equal(pats[0], pats[1]);
  const re = new Function(`return ${pats[0]}`)();
  const ok = '/route/v1/driving/121.601100,23.993000;121.610000,23.980000?overview=full&geometries=geojson&steps=true&annotations=duration,distance&alternatives=3';
  assert.ok(re.test(ok));
  assert.ok(re.test('/route/v1/driving/120.1,24.1;120.2,24.2;120.3,24.3?overview=full&alternatives=false&bearings=;90,45;'));
  assert.ok(!re.test('/table/v1/driving/120.1,24.1;120.2,24.2'));
  assert.ok(!re.test('/route/v1/driving/120.1,24.1;120.2,24.2?x=<script>'));
  assert.ok(!re.test('//evil.com/route/v1/driving/1,2;3,4?a=b'));
});

test('中文門牌數字：110巷二八號、一百一十巷二十八號、之一', async () => {
  const { cnNum, parseTwAddress } = await import('../public/js/core/address.js');
  assert.equal(cnNum('二八'), '28');
  assert.equal(cnNum('二十八'), '28');
  assert.equal(cnNum('一百一十'), '110');
  assert.equal(cnNum('一一〇'), '110');
  assert.equal(cnNum('十五'), '15');
  assert.equal(cnNum('三百零五'), '305');
  assert.deepEqual(parseTwAddress('花蓮市中正路110巷二八號'), { road: '中正路', dist: '花蓮市', lane: '110', no: '28' });
  assert.deepEqual(parseTwAddress('花蓮縣花蓮市中正路一百一十巷二十八號'), { road: '中正路', county: '花蓮縣', dist: '花蓮市', lane: '110', no: '28' });
  assert.equal(parseTwAddress('臺中市北區三民路三段一二九號').road, '三民路三段'); // 「三段」不動
  assert.equal(parseTwAddress('高雄市七賢三路20號').road, '七賢三路');
});

test('找不到路（NoRoute）時把終點挪到旁邊再試', async () => {
  const { mainRoutes } = await import('../public/js/services/planner.js');
  const dest = [121.5973, 23.9696];
  const calls = [];
  const deps = {
    fetchRoutes: async (pts) => {
      calls.push(pts);
      if (pts[1] === dest) throw Object.assign(new Error('找不到路'), { final: true });
      if (pts[1][0] > dest[0]) return [{ ok: 1 }];
      throw Object.assign(new Error('找不到路'), { final: true });
    },
  };
  const r = await mainRoutes([120.5, 24.0], dest, deps);
  assert.equal(r.nudged, true);
  assert.equal(r[0].ok, 1);
  // 連線錯誤（不是找不到路）不亂挪，直接回報
  await assert.rejects(mainRoutes([120.5, 24.0], dest, { fetchRoutes: async () => { throw new Error('沒有回應'); } }), /沒有回應/);
});
