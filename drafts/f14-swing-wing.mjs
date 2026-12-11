// 導航游標：F-14 可變後掠翼戰鬥機（原創繪製，俯視、機頭朝上＝行進方向）。
// 機翼後掠角跟著車速變：時速 50 以下全張開（20°）、50～100 之間逐漸後收、100 剛好收一半（44°）、超過 100 收到最大（68°）。

export const SWEEP_MIN = 20; // F-14 最小後掠角（低速、翅膀全張開）
export const SWEEP_MAX = 68; // F-14 最大後掠角（高速）
export const SWEEP_HALF = SWEEP_MIN + (SWEEP_MAX - SWEEP_MIN) / 2; // 44°：收一半

/** 車速（km/h）→ 機翼後掠角（度） */
export function sweepForSpeed(kmh) {
  if (!Number.isFinite(kmh) || kmh <= 50) return SWEEP_MIN;
  if (kmh <= 100) return SWEEP_MIN + ((kmh - 50) / 50) * (SWEEP_HALF - SWEEP_MIN);
  return SWEEP_MAX;
}

// 機翼樞軸（在翼套裡）
export const PIVOT_L = [31, 51];
export const PIVOT_R = [69, 51];

// 機翼在「完全沒後掠」時的形狀（以樞軸為原點、朝左伸出）；畫的時候再旋轉成實際後掠角
const WING_L = 'M5 -5 L-36 -1.5 L-36 5 L5 17 Z';
const WING_R = 'M-5 -5 L36 -1.5 L36 5 L-5 17 Z';

/** 左翼往後收 = 逆時針轉（SVG 的負角度），右翼相反 */
export const wingTransform = (side, sweep) => {
  const [x, y] = side === 'L' ? PIVOT_L : PIVOT_R;
  return `translate(${x}px, ${y}px) rotate(${side === 'L' ? -sweep : sweep}deg)`;
};

export function jetSVG(sweep = SWEEP_MIN, size = 64) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -2 110 104" width="${size}" height="${size}" class="jet">
  <defs>
    <linearGradient id="jb" x1="0" x2="1"><stop offset="0" stop-color="#7f8892"/><stop offset=".5" stop-color="#c0c7ce"/><stop offset="1" stop-color="#7f8892"/></linearGradient>
    <linearGradient id="jw" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#bcc3ca"/><stop offset="1" stop-color="#959ea7"/></linearGradient>
    <linearGradient id="jg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#6d8aa3"/><stop offset=".4" stop-color="#22303c"/><stop offset="1" stop-color="#0c1218"/></linearGradient>
  </defs>
  <g stroke="#4a525b" stroke-width=".7" stroke-linejoin="round">
    <!-- 全動式水平尾翼 -->
    <path d="M40 78 L20 88.5 L20.5 93 L41 89.5 Z" fill="url(#jw)"/>
    <path d="M60 78 L80 88.5 L79.5 93 L59 89.5 Z" fill="url(#jw)"/>
    <!-- 可變後掠翼（跟著車速轉） -->
    <g class="wing wl" style="transform:${wingTransform('L', sweep)}"><path d="${WING_L}" fill="url(#jw)"/><circle cx="-35" cy="1.8" r="1" fill="#ef4444" stroke="none"/></g>
    <g class="wing wr" style="transform:${wingTransform('R', sweep)}"><path d="${WING_R}" fill="url(#jw)"/><circle cx="35" cy="1.8" r="1" fill="#22c55e" stroke="none"/></g>
    <!-- 發動機艙 -->
    <path d="M34.5 40 L41 38 L42 92 L35 92 Z" fill="url(#jb)"/>
    <path d="M65.5 40 L59 38 L58 92 L65 92 Z" fill="url(#jb)"/>
    <!-- 機身中段與翼套（固定，機翼收進這裡） -->
    <path d="M45.5 24 L27 50 L28.5 55 L40 56 L41 84 L59 84 L60 56 L71.5 55 L73 50 L54.5 24 Z" fill="url(#jb)"/>
    <!-- 雙垂直尾翼（外傾） -->
    <path d="M37.5 66 L34.8 88 L37.2 88 L39.5 68 Z" fill="#69727c"/>
    <path d="M62.5 66 L65.2 88 L62.8 88 L60.5 68 Z" fill="#69727c"/>
    <!-- 尾噴管、尾椎 -->
    <rect x="35.4" y="91" width="6.2" height="4.5" rx="1" fill="#3a3f45"/>
    <rect x="58.4" y="91" width="6.2" height="4.5" rx="1" fill="#3a3f45"/>
    <path d="M44 84 L56 84 L54 93 L46 93 Z" fill="#8e979f"/>
    <!-- 前機身、雷達罩 -->
    <path d="M46.2 12 L53.8 12 L55.4 28 L44.6 28 Z" fill="url(#jb)"/>
    <path d="M50 3 C52.3 5.8 53.5 9 53.8 12.5 L46.2 12.5 C46.5 9 47.7 5.8 50 3 Z" fill="#d3d8dd"/>
  </g>
  <path d="M50 .8 L50 3.4" stroke="#5a626b" stroke-width=".7"/>
  <!-- 雙人串列座艙罩 -->
  <path d="M50 13.5 C52.3 15.5 53 19 52.8 27 L47.2 27 C47 19 47.7 15.5 50 13.5 Z" fill="url(#jg)" stroke="#2a3038" stroke-width=".6"/>
  <path d="M47.3 20.5 L52.7 20.5" stroke="#9aa3ab" stroke-width=".7"/>
  <path d="M48.6 15.6 C49.2 15 49.8 14.7 50.3 14.8 L48.4 19" stroke="#d3dee8" stroke-width=".5" fill="none" opacity=".8"/>
  <g stroke="#6f7882" stroke-width=".45" fill="none"><path d="M50 28 L50 84 M41 56 L59 56 M42.5 68 L57.5 68 M34 40 L40.5 40 M66 40 L59.5 40"/></g>
</svg>`;
}
