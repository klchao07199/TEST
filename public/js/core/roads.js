// 路線摘要：列出主要經過的國道、省道（例如「國1 73 km → 國3 64 km」），讓使用者選路線。
/** OSRM 的 ref／name → 簡短道路名稱 */
export function roadLabel(ref, name) {
  const r = String(ref || '').split(';')[0].trim();
  const n = String(name || '').trim();
  if (/高速公路|國道/.test(n) || /^國/.test(r)) {
    const num = r.replace(/^國道?/, '').replace(/號$/, '') || (n.match(/國道\s*(\d+\S?)號?/) || [])[1];
    return num ? `國${num}` : n;
  }
  // 純數字代號：1–99 是省道（台3），100 以上是縣道（縣106乙）
  const m = r.match(/^(台|縣)?(\d+)([甲乙丙丁戊己庚]?)(線)?$/);
  if (m) {
    const kind = m[1] || (Number(m[2]) >= 100 ? '縣' : '台');
    return `${kind}${m[2]}${m[3]}`;
  }
  if (r) return r; // 縣道、鄉道代號（如 花21）
  return n;
}

/**
 * 依序合併相同道路的距離，只留長度 ≥ minKm 或佔全程 ≥ minShare 的道路。
 * 回傳 [{ label, km }]（依經過順序）
 */
export function routeRoads(raw, { minKm = 3, minShare = 0.08, max = 5 } = {}) {
  const total = raw?.distance || 0;
  const parts = [];
  for (const leg of raw?.legs || []) {
    for (const s of leg.steps || []) {
      const label = roadLabel(s.ref, s.name);
      if (!label) continue;
      const last = parts[parts.length - 1];
      if (last && last.label === label) last.m += s.distance;
      else {
        const prev = parts.find((p) => p.label === label);
        if (prev) prev.m += s.distance; // 同一條路中間夾別的路：併回第一次出現的位置
        else parts.push({ label, m: s.distance });
      }
    }
  }
  const big = parts.filter((p) => p.m >= minKm * 1000 || (total && p.m / total >= minShare));
  // 太多時只留最長的幾條，但保持原本順序
  const keep = new Set([...big].sort((a, b) => b.m - a.m).slice(0, max));
  return big.filter((p) => keep.has(p)).map((p) => ({ label: p.label, km: Math.round(p.m / 1000) }));
}

export const routeSummary = (raw, opt) =>
  routeRoads(raw, opt)
    .map((p) => `${p.label} ${p.km} km`)
    .join(' → ');
