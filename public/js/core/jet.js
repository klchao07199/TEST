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
export const PIVOT_L = [35.5, 52];
export const PIVOT_R = [64.5, 52];

// 機翼在「完全沒後掠」時的形狀（以樞軸為原點、朝左伸出）；畫的時候再旋轉成實際後掠角
const WING_L = 'M5 -5 L-33.8 -1.5 L-33.8 5 L5 16 Z';
const WING_R = 'M-5 -5 L33.8 -1.5 L33.8 5 L-5 16 Z';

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
    <!-- 全動式水平尾翼（翼展約 10 m） -->
    <path d="M41 79 L26 89.5 L26.5 93.5 L42 90 Z" fill="url(#jw)"/>
    <path d="M59 79 L74 89.5 L73.5 93.5 L58 90 Z" fill="url(#jw)"/>
    <!-- 可變後掠翼（跟著車速轉；翼展 20° 時約 19.5 m、68° 時約 11.7 m） -->
    <g class="wing wl" style="transform:${wingTransform('L', sweep)}"><path d="${WING_L}" fill="url(#jw)"/><circle cx="-32.8" cy="1.8" r="1" fill="#ef4444" stroke="none"/></g>
    <g class="wing wr" style="transform:${wingTransform('R', sweep)}"><path d="${WING_R}" fill="url(#jw)"/><circle cx="32.8" cy="1.8" r="1" fill="#22c55e" stroke="none"/></g>
    <!-- 發動機艙（兩具外側總寬約 4.9 m） -->
    <path d="M38.2 36 L43.5 33 L44 92 L38.6 92 Z" fill="url(#jb)"/>
    <path d="M61.8 36 L56.5 33 L56 92 L61.4 92 Z" fill="url(#jb)"/>
    <!-- 機身與翼套：翼套從座艙後方（距機鼻約 5.6 m）開始，外角寬約 7.5 m、在距機鼻約 9.5 m 處 -->
    <path d="M45 30 L32 49 L33.5 54 L42 56 L42.5 86 L57.5 86 L58 56 L66.5 54 L68 49 L55 30 Z" fill="url(#jb)"/>
    <!-- 雙垂直尾翼（外傾，在發動機艙上方） -->
    <path d="M40.5 66 L38.6 88 L40.8 88 L42.2 68 Z" fill="#69727c"/>
    <path d="M59.5 66 L61.4 88 L59.2 88 L57.8 68 Z" fill="#69727c"/>
    <!-- 尾噴管、尾椎 -->
    <rect x="38.4" y="91" width="5.6" height="4.5" rx="1" fill="#3a3f45"/>
    <rect x="56" y="91" width="5.6" height="4.5" rx="1" fill="#3a3f45"/>
    <path d="M45 86 L55 86 L53.5 94 L46.5 94 Z" fill="#8e979f"/>
    <!-- 前機身、雷達罩（座艙前緣距機鼻約 2.8 m） -->
    <path d="M46.3 13.5 L53.7 13.5 L55.2 31 L44.8 31 Z" fill="url(#jb)"/>
    <path d="M50 3 C52.2 6 53.4 9.8 53.7 14 L46.3 14 C46.6 9.8 47.8 6 50 3 Z" fill="#d3d8dd"/>
  </g>
  <path d="M50 .8 L50 3.4" stroke="#5a626b" stroke-width=".7"/>
  <!-- 雙人串列座艙罩 -->
  <path d="M50 16 C52.3 18 53 21.5 52.8 29.5 L47.2 29.5 C47 21.5 47.7 18 50 16 Z" fill="url(#jg)" stroke="#2a3038" stroke-width=".6"/>
  <path d="M47.3 23 L52.7 23" stroke="#9aa3ab" stroke-width=".7"/>
  <path d="M48.6 18.1 C49.2 17.5 49.8 17.2 50.3 17.3 L48.4 21.5" stroke="#d3dee8" stroke-width=".5" fill="none" opacity=".8"/>
  <g stroke="#6f7882" stroke-width=".45" fill="none"><path d="M50 31 L50 86 M42.2 56 L57.8 56 M42.5 70 L57.5 70"/></g>
</svg>`;
}
