// 模擬路況（沒有 TDX 金鑰時使用，畫面會明確標示「模擬」）
// 沿路線每 1.5 km 放一個虛擬 VD；在路線中段製造一段「突發壅塞」，
// 該段車速會隨時間急降，用來展示提前預警與改道。
import { pointAtAlong, bearingAtAlong } from '../core/geo.js';

let t0 = Date.now();
/** 重設模擬時鐘（開始導航時呼叫，讓壅塞從頭開始形成） */
export function resetDemoClock(now = Date.now()) {
  t0 = now;
}

export function makeDemoVDs(index, tunnels = [], { jamAt = 0.55, jamLen = 6000, now = Date.now() } = {}) {
  const vds = [];
  const L = index.length;
  const jamStart = L * jamAt;
  const minutes = (now - t0) / 60000;
  // 壅塞在模擬開始後 0~3 分鐘內由 90 降到 15 km/h
  const jamSpeed = Math.max(15, 90 - minutes * 25);
  let k = 0;
  const alongs = [];
  for (let a = 800; a < L - 300; a += 1500) {
    const p = pointAtAlong(index, a);
    const brg = bearingAtAlong(index, a);
    const inTunnel = tunnels.some((t) => a >= t.start - 300 && a <= t.end + 300);
    const inJam = L > 6000 && a >= jamStart && a <= jamStart + jamLen;
    const base = inJam ? jamSpeed : 80 + ((k * 37) % 15);
    const lanes = inTunnel
      ? [
          { lane: 0, speed: Math.round(base * 0.95), occ: 12 },
          { lane: 1, speed: Math.round(base * 0.72), occ: 25 },
        ]
      : [
          { lane: 0, speed: Math.round(base + 4), occ: 10 },
          { lane: 1, speed: Math.round(base), occ: 12 },
          { lane: 2, speed: Math.round(base - 6), occ: 15 },
        ];
    vds.push({ id: `DEMO-${k}`, lon: p[0], lat: p[1], cls: 'freeway', road: '模擬路段', time: new Date(now).toISOString(), links: [{ bearing: brg, tol: 50, lanes }] });
    alongs.push(a);
    k++;
  }
  // 確保每個隧道內至少有一個偵測器
  for (const t of tunnels) {
    const a = (t.start + t.end) / 2;
    if (alongs.some((x) => x >= t.start && x <= t.end)) continue;
    const p = pointAtAlong(index, a);
    vds.push({
      id: `DEMO-T-${t.id}`,
      lon: p[0],
      lat: p[1],
      cls: 'freeway',
      road: t.name,
      time: new Date(now).toISOString(),
      links: [{ bearing: bearingAtAlong(index, a), tol: 50, lanes: [{ lane: 0, speed: 76, occ: 12 }, { lane: 1, speed: 58, occ: 25 }] }],
    });
  }
  return vds;
}
