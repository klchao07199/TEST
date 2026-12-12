// F14 交通疏通導航 — 主程式
/* global L */
import { speedSegments, SPEED_COLORS, StopTracker } from './core/traffic.js';
import { destFromSpeech, normalizeQuery } from './core/address.js';
import { isHighwayStep, isSilentStep, turnThresholds, cameraDistances, overSpeedRule } from './core/voice.js';
import { CONFIG, APP_VERSION } from './config.js';
import { weatherSpeech, specialWeather } from './core/weather-codes.js';
import { pickHighwayPreferred, hwPointsFromData } from './core/highway.js';
import { parseFuel, parseParking, nearby, alongRoute } from './core/poi.js';
import { BASEMAPS, BASEMAP_CHOICES, isNight, resolveBasemap } from './core/basemap.js';
import { findGoogleMapsUrl, parseGoogleMapsUrl, sharedTitle } from './core/gmaps.js';
import { jetSVG, sweepForSpeed, wingTransform, SWEEP_MIN } from './core/jet.js';
import { projectOnRoute, bboxOf, timeAtAlong, segAt, pointAtAlong, haversine, bearingAtAlong } from './core/geo.js';
import { SpeedHistory, warningState, DEFAULTS as TRAFFIC } from './core/traffic.js';
import { tunnelsFromWays, tunnelsFromOsrm, tunnelsFromVDs, mergeTunnelLists, tunnelLaneReport, tunnelCameras } from './core/tunnel.js';
import { matchCameras, cameraAlerts, cameraMessage, cameraKind, isOver, updateAverageZone } from './core/camera.js';
import { instruction, fmtDist, fmtDur, fmtClock } from './core/instructions.js';
import { routeSummary } from './core/roads.js';
import { hhmm } from './core/hov.js';
import { ZoneTracker, meetAlong } from './core/predict.js';
import { TraceRecorder } from './core/trace.js';
import * as api from './services/api.js';
import { planRoutes, planWithStops, evaluate, findDiversion, routeScore } from './services/planner.js';
import { makeDemoVDs, resetDemoClock } from './services/demo.js';

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? esc(u) : '');

// ---------------------------------------------------------------- 狀態
const S = {
  stops: [], // 導航中新增的目的地（依序先到這些，最後到 dest）
  pos: null, // [lon, lat]
  heading: null,
  speedKmh: null,
  origin: null, // 使用者指定起點（null = 目前位置）
  dest: null,
  destName: '',
  routes: [],
  active: null,
  live: false, // 是否取得國道即時資料（否則使用模擬路況）
  ctx: { vds: [], etag: [], incidents: [], notices: [], hov3: localStorage.getItem('f14-hov3') === '1', preferHighway: localStorage.getItem('f14-hwpref') === '1', history: new SpeedHistory(), stops: new StopTracker(), trace: new Map(), now: Date.now() },
  recorder: new TraceRecorder(), // 個人行車紀錄
  cctv: [],
  osm: { tunnels: [], cameras: [] },
  govCams: [],
  nav: null, // 導航中狀態
  muted: false,
  vias: [], // 使用者指定的經過點
  demoAnchor: null, // 模擬路況的 VD 位置依附的路線
};

// ---------------------------------------------------------------- 地圖
// 地圖方向：導航時預設「車頭朝上」（地圖跟著行進方向轉，像車用導航機）；
// 點左上角指北針可切換成「北方朝上」。沒在導航時一律北方朝上。手指不能轉地圖（避免誤觸）
const map = L.map('map', {
  zoomControl: false,
  rotate: true,
  rotateControl: false,
  touchRotate: false,
  shiftKeyRotate: false,
  pitchDrag: false,
}).setView([25.04, 121.55], 12);
// 底圖：🗺️ 按鈕切換，選擇存在這支手機（f14-basemap）。「自動」白天台灣電子地圖、日落後換深色
let baseChoice = localStorage.getItem('f14-basemap') || 'auto';
let baseKey = null;
let baseLayer = null;
function applyBasemap() {
  const p = S.pos || S.origin;
  const key = resolveBasemap(baseChoice, isNight(new Date(), p ? p[1] : 23.7, p ? p[0] : 120.9));
  if (key === baseKey) return;
  const b = BASEMAPS[key];
  const next = L.tileLayer(b.url, { maxZoom: 20, maxNativeZoom: b.maxNativeZoom, attribution: b.attribution, className: b.className || '' });
  // 手機網路不穩時圖磚偶爾載不到（地圖出現灰色方塊）→ 1.5 秒後自動重抓一次
  next.on('tileerror', ({ tile }) => {
    if (tile.dataset.retry) return;
    tile.dataset.retry = '1';
    const src = tile.src;
    setTimeout(() => (tile.src = src + (src.includes('?') ? '&' : '?') + 'r=1'), 1500);
  });
  next.addTo(map);
  if (baseLayer) {
    // 新圖載完才拿掉舊圖，切換時不會閃白
    const old = baseLayer;
    next.once('load', () => map.removeLayer(old));
    setTimeout(() => map.hasLayer(old) && map.removeLayer(old), 4000);
  }
  baseLayer = next;
  baseKey = key;
  document.body.classList.toggle('map-dark', key === 'dark');
}
const layers = {
  routes: L.layerGroup().addTo(map),
  overlay: L.layerGroup().addTo(map),
  cams: L.layerGroup().addTo(map),
};
const DOT_ICON = L.divIcon({ className: '', html: '<div class="me-icon"></div>', iconSize: [22, 22] });
// 導航游標（設定裡選，存 f14-cursor）：saab = 三角翼戰鬥機（預設）；f14 = F-14 可變後掠翼，機翼跟著車速收放
const NAV_ICONS = {
  saab: L.divIcon({ className: '', html: '<div class="me-nav"><img src="img/f14-jet.svg" width="60" height="60" alt="" draggable="false" /></div>', iconSize: [60, 60] }),
  f14: L.divIcon({ className: '', html: `<div class="me-nav f14">${jetSVG(SWEEP_MIN, 64)}</div>`, iconSize: [64, 64] }),
};
let cursorKind = localStorage.getItem('f14-cursor') === 'f14' ? 'f14' : 'saab';
const navIcon = () => NAV_ICONS[cursorKind];
const meMarker = L.marker([0, 0], { icon: DOT_ICON, zIndexOffset: 1000, interactive: false });
let northUp = localStorage.getItem('f14-northup') === '1';
let meHeading = null; // 行進方向（度，0 = 北）
/** 箭頭轉向行進方向；車頭朝上時同時轉地圖，箭頭就固定朝上 */
function setMeHeading(deg) {
  if (!Number.isFinite(deg)) return;
  meHeading = deg;
  if (S.nav && !northUp) {
    const want = -deg;
    const diff = ((want - map.getBearing() + 540) % 360) - 180;
    if (Math.abs(diff) >= 3) map.setBearing(want); // 小抖動不轉，免得畫面晃
  }
  drawMeArrow();
}
/** F-14 游標：機翼後掠角跟著車速（50 以下全張開、100 收一半、超過 100 收到最大） */
let jetSweep = null;
function setJetSweep(kmh) {
  const el = meMarker.getElement();
  const l = el?.querySelector('.jet .wl');
  const r = el?.querySelector('.jet .wr');
  if (!l || !r) return;
  const sw = Math.round(sweepForSpeed(kmh));
  if (sw === jetSweep) return;
  jetSweep = sw;
  l.style.transform = wingTransform('L', sw);
  r.style.transform = wingTransform('R', sw);
}
function drawMeArrow() {
  const el = meMarker.getElement()?.querySelector('.me-nav');
  if (el && Number.isFinite(meHeading)) el.style.transform = `rotate(${Math.round(meHeading + map.getBearing())}deg)`;
}
/** 指北針跟著地圖轉，紅色指針永遠指向真正的北方 */
function drawCompass() {
  const svg = document.querySelector('#compass svg');
  if (svg) svg.style.transform = `rotate(${map.getBearing()}deg)`;
  const lbl = $('compassLbl');
  if (lbl) lbl.textContent = northUp ? '北方朝上' : '車頭朝上';
}
map.on('rotate', () => {
  drawCompass();
  drawMeArrow();
});
let destMarker = null;
const ll = (p) => [p[1], p[0]];

// ---------------------------------------------------------------- 小工具
function toast(msg, ms = 3000) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

const speech = { last: new Map() };
/**
 * extra：轉彎、測速以外的語音（超速、施工、塞車、隧道、重新規劃…）。
 * 市區導航時這些只顯示文字、不出聲；高速公路照常播報
 */
function speak(text, { key, minGapMs = 0, urgent = false, extra = false } = {}) {
  if (extra && S.nav && !highwayAt(S.nav.along)) return;
  if (key) {
    const t = speech.last.get(key) || 0;
    if (Date.now() - t < minGapMs) return;
    speech.last.set(key, Date.now());
  }
  if (S.muted || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-TW';
  u.rate = 1.05;
  const v = speechSynthesis.getVoices().find((x) => /zh[-_]TW/i.test(x.lang));
  if (v) u.voice = v;
  if (urgent) speechSynthesis.cancel();
  applyAudioSession();
  speechSynthesis.speak(u);
}

// ---------------------------------------------------------------- 背景音樂（Apple Music、Spotify…）
// iPhone 的「音訊模式」：transient-solo = 導航語音用，播報時暫停其他 App 的音樂，說完讓音樂自動恢復。
// 部分 iOS 版本這個模式有問題（可能沒聲音），所以做成開關：關掉就回到系統預設
let musicResume = localStorage.getItem('f14-music-resume') !== '0';
function applyAudioSession() {
  try {
    if (!navigator.audioSession) return;
    const want = musicResume ? 'transient-solo' : 'auto';
    if (navigator.audioSession.type !== want) navigator.audioSession.type = want;
  } catch {
    /* 不支援就用系統預設 */
  }
}

/** iPhone 規定：語音必須在使用者按按鈕的當下先啟動過一次，之後才能自動播報 */
// 提示音（超速警告用）：iPhone 也要在按按鈕當下先建立
let audioCtx = null;
function beep(times = 2) {
  if (S.muted || !audioCtx) return;
  try {
    applyAudioSession();
    audioCtx.resume?.();
    // 嗶完就暫停音訊通道：通道一直開著，其他 App 的音樂會停住、不會自己恢復
    clearTimeout(beep.idle);
    beep.idle = setTimeout(() => audioCtx?.suspend?.().catch(() => {}), times * 220 + 600);
    for (let i = 0; i < times; i++) {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'square';
      o.frequency.value = 1400;
      g.gain.value = 0.15;
      o.connect(g).connect(audioCtx.destination);
      const t = audioCtx.currentTime + i * 0.22;
      o.start(t);
      o.stop(t + 0.12);
    }
  } catch {
    /* 不支援就只用語音 */
  }
}

function unlockSpeech() {
  if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
    try {
      applyAudioSession();
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      audioCtx.suspend?.().catch(() => {}); // 先建立（iPhone 規定要在按按鈕當下），不用時保持暫停，不打斷音樂
    } catch {
      audioCtx = null;
    }
  }
  if (speech.unlocked || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
  speech.unlocked = true;
}
addEventListener('touchend', unlockSpeech, { once: true });
addEventListener('click', unlockSpeech, { once: true });

/** 導航中保持螢幕不鎖定（iOS 16.4 以上支援；切到背景後系統會釋放，回來要重新要求） */
async function keepAwake() {
  if (!S.nav || S.nav.wakeLock) return;
  try {
    S.nav.wakeLock = await navigator.wakeLock.request('screen');
    S.nav.wakeLock.addEventListener?.('release', () => S.nav && (S.nav.wakeLock = null));
  } catch {
    if (!S.awakeWarned) {
      S.awakeWarned = true;
      toast('此手機無法自動保持螢幕開啟：請到「設定 > 螢幕顯示與亮度 > 自動鎖定」設為「永不」，導航結束後再改回來', 9000);
    }
  }
}

const clock = () => (S.nav?.sim ? S.nav.sim.clock() : Date.now());
const here = () => S.origin || S.pos;

// ---------------------------------------------------------------- 定位
let geoWatchId = null;
let lastFixAt = 0; // 最後一次收到 GPS 位置的時間
let geoRestarts = 0;
let lowAccWarned = false;
function onGeoFix(p) {
  lastFixAt = Date.now();
  geoRestarts = 0;
  const pos = [p.coords.longitude, p.coords.latitude];
  const first = !S.pos;
  S.pos = pos;
  if (Number.isFinite(p.coords.heading)) S.heading = p.coords.heading;
  if (Number.isFinite(p.coords.speed)) S.speedKmh = p.coords.speed * 3.6;
  // iPhone 關掉「精確位置」時誤差好幾公里、很久才更新一次 → 游標看起來不會動
  if (S.nav && !lowAccWarned && p.coords.accuracy > 1000) {
    lowAccWarned = true;
    toast(`定位誤差約 ${(p.coords.accuracy / 1000).toFixed(1)} 公里，游標會不太動：請到 iPhone「設定 > 隱私權與安全性 > 定位服務 > Safari 網站」打開「精確位置」`, 10000);
  }
  if (first) {
    map.setView(ll(pos), 14);
    refreshWeather();
    updateButtons();
  }
  if (S.pendingNav && !S.nav && S.active?.alley.valid) {
    S.pendingNav = false;
    updateButtons();
    startNav(false);
    return;
  }
  if (!S.nav?.sim) {
    meMarker.setLatLng(ll(pos)).addTo(map);
    if (S.nav) onPosition(pos, S.speedKmh);
  }
}
/** 開始（或重新開始）追蹤 GPS。iPhone 鎖屏、切 App 回來後，舊的追蹤常常不再回報位置，要重新註冊 */
function startGeolocation() {
  if (!('geolocation' in navigator)) {
    $('wxHere').querySelector('.val').textContent = '此裝置不支援定位';
    return;
  }
  if (geoWatchId !== null) navigator.geolocation.clearWatch(geoWatchId);
  geoWatchId = navigator.geolocation.watchPosition(
    onGeoFix,
    (e) => {
      if (S.pos) return; // 已經有位置：交給下面的看門狗重新接上，不蓋掉天氣欄
      $('wxHere').querySelector('.val').textContent = `無法定位（${e.message}），可在「起點」輸入地點`;
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 },
  );
}
/**
 * 導航中的 GPS 看門狗：3 秒沒有新位置 → 主動要一次位置；8 秒還沒有 → 重新註冊追蹤。
 * （iPhone 鎖屏、切 App 回來後舊的追蹤常常不再回報，飛機游標就會停在原地）
 */
let geoAsking = false;
function geoWatchdog() {
  if (!S.nav || S.nav.sim || document.hidden || !('geolocation' in navigator)) return;
  const silent = Date.now() - lastFixAt;
  if (silent < 3000) return;
  if (silent >= 8000) {
    geoRestarts++;
    startGeolocation();
    if (geoRestarts === 3) toast('GPS 訊號中斷，正在重新定位…（地下道、室內停車場收不到是正常的）', 6000);
  }
  if (geoAsking) return;
  geoAsking = true;
  navigator.geolocation.getCurrentPosition(
    (p) => { geoAsking = false; onGeoFix(p); },
    () => { geoAsking = false; },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 },
  );
}
setInterval(geoWatchdog, 2000);

// ---------------------------------------------------------------- 天氣
/** 天氣：前三項固定（溫度、降雨、風速），第四項依各地情況顯示最該注意的事 */
function wxHTML(w) {
  if (!w) return '—';
  const rain = w.rain > 0 ? `<b>下雨</b> ${w.rain} mm` : '無雨';
  const prob = Number.isFinite(w.precipProb) ? ` 機率${w.precipProb}%` : '';
  // 第四項：只有特殊天氣（大霧、颱風等級強風、雷雨、豪大雨、結冰）才顯示，平常不佔位置
  const sp = specialWeather(w);
  const extra = sp.length ? `<span class="wxi warn">⚠️ ${esc(sp.join('、'))}</span>` : '';
  return `${w.icon} ${w.text}　<b>${w.temp}°C</b><span class="wxi">☔ ${rain}${prob}</span><span class="wxi">💨 風 ${w.wind} km/h</span>${extra}`;
}

async function refreshWeather() {
  const p = here();
  if (p) {
    try {
      const w = await api.fetchWeather(p);
      $('wxHere').querySelector('.val').innerHTML = wxHTML(w.now);
      S.wxHere = w.now;
    } catch {
      $('wxHere').querySelector('.val').textContent = '天氣暫時無法取得，30 秒後重試';
      clearTimeout(refreshWeather.retry);
      refreshWeather.retry = setTimeout(refreshWeather, 30_000);
    }
  }
  if (S.dest) {
    const r = S.active;
    const remaining = r ? r.index.duration - (S.nav ? timeAtAlong(r.index, S.nav.along) : 0) : 0;
    const arrive = new Date(clock() + remaining * 1000);
    try {
      const w = await api.fetchWeather(S.dest, arrive);
      const at = w.at || w.now;
      $('wxDest').querySelector('.lbl').textContent = r ? '目的地（抵達時）' : '目的地（目前）';
      $('wxDest').querySelector('.val').innerHTML = wxHTML(at);
      // 抵達時間放在天氣資訊下面
      const arr = $('wxDest').querySelector('.arr');
      arr.hidden = !r;
      if (r) arr.textContent = `🕗 ${fmtClock(arrive)} 抵達`;
      S.wxDest = at;
      S.wxDestArrive = r ? arrive : null;
      drawNavWx();
    } catch {
      $('wxDest').querySelector('.val').textContent = '天氣暫時無法取得';
    }
  }
}
setInterval(refreshWeather, CONFIG.weatherRefreshMs);

/** 導航畫面上方：目的地抵達時的溫度、降雨、風力 */
function drawNavWx() {
  const box = $('navWx');
  const w = S.wxDest;
  box.hidden = !S.nav || !w;
  if (box.hidden) return;
  // 下雨時顯示雨量；沒下雨時顯示降雨機率（兩個都放會超出螢幕寬度）
  const rain = w.rain > 0 ? `<b>${w.rain}</b>mm` : '<b>無雨</b>';
  const prob = !(w.rain > 0) && Number.isFinite(w.precipProb) ? ` ${w.precipProb}%` : '';
  box.innerHTML = `<span class="lbl">目的地<br>抵達時</span><span class="wv">🌡️ <b>${w.temp}°C</b></span><span class="wv rain">☔ ${rain}${prob}</span><span class="wv">💨 <b>${w.wind}</b>km/h</span>`;
}
/** 開始導航時念一次天氣（出發地＋目的地抵達時） */
async function announceWeather() {
  const n = S.nav;
  if (!n || n.wxSpoken) return;
  n.wxSpoken = true;
  await refreshWeather().catch(() => {});
  if (S.nav !== n) return;
  const parts = [];
  if (S.wxHere) parts.push(`目前位置，${weatherSpeech(S.wxHere)}`);
  const t = S.wxDestArrive;
  const clockSay = t ? `${new Date(t.getTime() + 8 * 3600_000).getUTCHours()}點${String(new Date(t.getTime() + 8 * 3600_000).getUTCMinutes()).padStart(2, '0')}分` : '';
  if (S.wxDest) parts.push(`目的地${t ? `${clockSay}抵達時` : ''}，${weatherSpeech(S.wxDest)}`);
  if (parts.length) speak(parts.join(''));
}

// ---------------------------------------------------------------- 搜尋目的地
async function search(inputId, onPick) {
  const q = $(inputId).value.trim();
  if (!q) return;
  const ul = $('results');
  ul.innerHTML = '<li>搜尋中…</li>';
  ul.hidden = false;
  try {
    const res = await api.geocode(q, S.pos);
    ul.innerHTML = '';
    if (!res.length) ul.innerHTML = '<li class="muted">找不到這個地點</li>';
    for (const r of res) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="gname">${r.approx ? '⚠️ ' : ''}${esc(r.name)}</span>${r.detail ? `<small class="gdetail">${esc(r.detail)}</small>` : ''}`;
      li.onclick = () => {
        ul.hidden = true;
        onPick([r.lon, r.lat], r.name);
        if (r.approx) toast('門牌查不到，先帶到這條路；可按「📍 選點」拖地圖微調到正確位置', 6000);
      };
      ul.appendChild(li);
    }
  } catch (e) {
    const busy = /429|629|50[23]|fetch|abort|network|load failed|failed to fetch/i.test(e.message);
    ul.innerHTML = `<li class="muted">${busy ? '地址搜尋服務暫時連不上（網路不穩或服務忙碌），請過幾秒再按一次搜尋' : `搜尋失敗：${esc(e.message)}`}</li>`;
  }
  // 找不到或不是想要的：一律提供地圖選點
  if (inputId === 'dest') {
    const li = document.createElement('li');
    li.innerHTML = '<b>📍 找不到？改用地圖選點</b>';
    li.onclick = () => {
      ul.hidden = true;
      startPick();
    };
    ul.appendChild(li);
  }
}

// ---------------------------------------------------------------- 地圖選點（手指拖動地圖，中央圖釘對準目的地）
let pickTimer = null;
function startPick() {
  if (S.nav) return;
  document.body.classList.add('picking');
  $('pickPin').hidden = false;
  $('pickBar').hidden = false;
  $('results').hidden = true;
  const c = S.dest || here();
  if (c) map.setView(ll(c), Math.max(map.getZoom(), 16));
  updatePickAddr();
  map.on('moveend', updatePickAddr);
}
function endPick() {
  document.body.classList.remove('picking');
  $('pickPin').hidden = true;
  $('pickBar').hidden = true;
  map.off('moveend', updatePickAddr);
}
/** 圖釘尖端的座標（圖釘畫在畫面正中央的上方，尖端在正中央） */
function pickPoint() {
  const c = map.getCenter();
  return [c.lng, c.lat];
}
function updatePickAddr() {
  const p = pickPoint();
  $('pickAddr').textContent = `${p[1].toFixed(5)}, ${p[0].toFixed(5)}　查詢地址中…`;
  clearTimeout(pickTimer);
  // 停下來 0.8 秒才查地址（地址服務每秒限 1 次）
  pickTimer = setTimeout(async () => {
    const name = await api.reverseGeocode(p);
    const q = pickPoint();
    if (q[0] !== p[0] || q[1] !== p[1]) return; // 已經又移動了
    $('pickAddr').textContent = name || `${p[1].toFixed(5)}, ${p[0].toFixed(5)}（查不到地址，仍可使用）`;
    $('pickAddr').dataset.name = name || '';
  }, 800);
}
$('pickBtn').onclick = startPick;
$('pickCancel').onclick = endPick;
$('pickOk').onclick = () => {
  const p = pickPoint();
  const name = $('pickAddr').dataset.name || `地圖選點 ${p[1].toFixed(5)},${p[0].toFixed(5)}`;
  endPick();
  setDest(p, name);
  toast('已設定目的地，按「規劃路線」開始', 3000);
};

function setDest(p, name) {
  S.dest = p;
  S.vias = [];
  S.viaMust = false;
  S.stops = [];
  drawStopMarkers();
  renderVias();
  showDestName(name);
  // 只有座標（地圖選點、輸入座標）：背景查出地址，顯示地址比較看得懂
  if (isCoordName(name)) {
    api
      .reverseGeocode(p)
      .then((a) => {
        if (a && S.dest === p) showDestName(a);
      })
      .catch(() => {});
  }
  if (destMarker) destMarker.remove();
  // 小視窗打開時自動移動地圖，不要被上方欄位、下方路線面板擋住
  destMarker = L.marker(ll(p))
    .addTo(map)
    .bindPopup(destPopup, popupPad());
  updateButtons();
  updateDestSave();
  refreshWeather();
  prefetchFor(p);
}

function showDestName(name) {
  S.destName = name;
  $('dest').value = name;
  // 目的地名稱顯示在目的地天氣下面
  const dn = $('wxDest').querySelector('.dname');
  dn.textContent = `📍 ${name}`;
  dn.hidden = !name;
}

function setOrigin(p, name) {
  S.origin = p;
  $('origin').value = name;
  meMarker.setLatLng(ll(p)).addTo(map);
  map.setView(ll(p), 13);
  updateButtons();
  refreshWeather();
}

// ---------------------------------------------------------------- 常用目的地（存在手機上）
const PLACES_KEY = 'f14-places';
function loadPlaces() {
  try {
    const v = JSON.parse(localStorage.getItem(PLACES_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && Number.isFinite(x.lon) && Number.isFinite(x.lat) && x.name) : [];
  } catch {
    return [];
  }
}
function savePlaces(list) {
  localStorage.setItem(PLACES_KEY, JSON.stringify(list));
}
const samePlace = (a, p) => Math.abs(a.lon - p[0]) < 1e-4 && Math.abs(a.lat - p[1]) < 1e-4;

/** 目的地圖釘的小視窗：地名 ＋「⭐ 儲存」按鈕（已存過就顯示「已儲存」） */
function destPopup() {
  const div = document.createElement('div');
  div.className = 'dest-pop';
  const saved = S.dest && loadPlaces().find((x) => samePlace(x, S.dest));
  div.innerHTML = `<div class="dn">${esc(S.destName || '目的地')}</div>`;
  const btn = document.createElement('button');
  btn.className = 'btn' + (saved ? '' : ' primary');
  btn.textContent = saved ? `⭐ 已儲存為「${saved.name}」` : '⭐ 儲存這個目的地';
  btn.disabled = !!saved;
  btn.onclick = (e) => {
    L.DomEvent.stop(e); // 不要讓這一下點擊穿透到地圖（會跳出「經過這裡／設為目的地」）
    saveCurrentDest({ showList: false }).then((ok) => {
      if (ok) setTimeout(() => destMarker?.getPopup()?.update(), 0); // 重畫小視窗，按鈕變成「已儲存」
    });
  };
  div.appendChild(btn);
  L.DomEvent.disableClickPropagation(div);
  return div;
}

const isCoordName = (t) => !t || /^(地圖選點|座標)\s*-?\d/.test(t);

async function saveCurrentDest({ showList = true } = {}) {
  if (!S.dest) return toast('請先選好目的地'), false;
  const dest = S.dest;
  const list = loadPlaces();
  if (list.some((x) => samePlace(x, dest))) return toast('這個目的地已經存過了'), false;
  // 地圖選的點只有座標：先查出地址，存起來才看得懂
  let addr = S.destName || '';
  if (isCoordName(addr)) {
    toast('查詢這個地點的地址…', 2000);
    const a = await api.reverseGeocode(dest).catch(() => null);
    if (a) addr = a;
  }
  const name = (prompt('幫這個目的地取個名字（例如：家、公司）', addr || '') || '').trim();
  if (!name) return false;
  if (S.dest === dest && addr && isCoordName(S.destName)) showDestName(addr);
  const cur = loadPlaces();
  cur.push({ name, lon: dest[0], lat: dest[1], addr });
  savePlaces(cur);
  toast(`已儲存「${name}」`);
  updateDestSave();
  if (showList) showPlaces();
  return true;
}

/** 目的地天氣卡片裡的「⭐ 儲存」按鈕：存過就顯示「已儲存為…」 */
function updateDestSave() {
  const b = $('destSave');
  if (!b) return;
  const saved = S.dest && loadPlaces().find((x) => samePlace(x, S.dest));
  b.hidden = !S.dest || !!S.nav;
  b.disabled = !!saved;
  b.textContent = saved ? (saved.name.length <= 6 ? `⭐ 已儲存「${saved.name}」` : '⭐ 已儲存') : '⭐ 儲存這個地址';
  b.classList.toggle('primary', !saved);
}
$('destSave').onclick = () => saveCurrentDest({ showList: false });

/** 以前存的地圖選點只有座標：在背景補上地址（一次查一個，查到就存回去） */
let fillingAddr = false;
async function fillPlaceAddresses() {
  if (fillingAddr) return;
  fillingAddr = true;
  try {
    for (const x of loadPlaces()) {
      if (!isCoordName(x.addr) || x.addrTried) continue;
      const a = await api.reverseGeocode([x.lon, x.lat]).catch(() => null);
      const cur = loadPlaces();
      const y = cur.find((z) => z.lon === x.lon && z.lat === x.lat);
      if (!y) continue;
      y.addrTried = true;
      if (a) {
        y.addr = a;
        if (isCoordName(y.name)) y.name = a; // 名字也是座標的，直接換成地址
      }
      savePlaces(cur);
      if (!$('results').hidden && $('results').querySelector('.place')) showPlaces(true);
      await new Promise((r) => setTimeout(r, 1100)); // 地址查詢服務每秒最多 1 次
    }
  } finally {
    fillingAddr = false;
  }
}

function showPlaces(noFill = false) {
  const ul = $('results');
  const list = loadPlaces();
  ul.innerHTML = '';
  if (S.dest && !list.some((x) => samePlace(x, S.dest))) {
    const li = document.createElement('li');
    li.innerHTML = `<b>＋ 儲存目前的目的地</b>　<span class="muted">${esc(S.destName || '')}</span>`;
    li.onclick = () => saveCurrentDest();
    ul.appendChild(li);
  }
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '還沒有常用目的地。先搜尋或用地圖選好目的地，再按 ⭐ 儲存。';
    ul.appendChild(li);
  }
  list.forEach((x, i) => {
    const li = document.createElement('li');
    li.className = 'place';
    li.innerHTML = `<span class="pn">⭐ ${esc(x.name)}${x.addr && x.addr !== x.name ? `<span class="muted"> ${esc(x.addr)}</span>` : ''}</span><button class="pdel" title="刪除">✕</button>`;
    li.onclick = () => {
      ul.hidden = true;
      setDest([x.lon, x.lat], x.name);
      map.setView(ll([x.lon, x.lat]), Math.max(map.getZoom(), 14));
    };
    li.querySelector('.pdel').onclick = (e) => {
      e.stopPropagation();
      if (!confirm(`刪除「${x.name}」？`)) return;
      const cur = loadPlaces();
      cur.splice(i, 1);
      savePlaces(cur);
      updateDestSave();
      showPlaces(true);
    };
    ul.appendChild(li);
  });
  ul.hidden = false;
  if (!noFill) fillPlaceAddresses();
}
$('favBtn').onclick = () => {
  if (S.nav) return;
  const ul = $('results');
  if (!ul.hidden && ul.querySelector('.place, b')) ul.hidden = true;
  else showPlaces();
};
// 目的地欄位空白時點一下，直接列出常用目的地
$('dest').addEventListener('focus', () => {
  if (!S.nav && !$('dest').value.trim() && loadPlaces().length) showPlaces();
});

// ---------------------------------------------------------------- 貼上 Google 地圖
// Google 地圖 App →「分享」→「複製」→ 在目的地欄位長按「貼上」：自動設好目的地（路線規劃的經過點也帶進來）並規劃
let gmapsBusy = false;
async function importGoogleMaps(text) {
  const found = findGoogleMapsUrl(text);
  if (!found || gmapsBusy) return false;
  gmapsBusy = true;
  const title = sharedTitle(text);
  try {
    toast('讀取 Google 地圖連結…', 4000);
    const url = found.short ? await api.resolveGoogleShort(found.url) : found.url;
    const parsed = parseGoogleMapsUrl(url);
    if (!parsed) throw new Error('看不懂這個連結');
    // 只有一個地名、沒有座標（例如 ?q=台中市政府）：同名地點可能很多，列出搜尋結果讓你點，不自己猜
    if (parsed.points.length === 1 && !parsed.points[0].p) {
      $('dest').value = normalizeQuery(parsed.points[0].name); // 去掉開頭郵遞區號
      toast('這個 Google 連結只有地名，請從清單點選正確的地點', 5000);
      search('dest', setDest);
      return true;
    }
    // 沒有座標的地點（只有地名或地址）：用 F14 自己的地名搜尋找
    const pts = [];
    for (const x of parsed.points.slice(-(MAX_DESTS + 1))) {
      if (x.p) {
        pts.push(x);
        continue;
      }
      const r = (await api.geocode(x.name, S.pos).catch(() => []))[0];
      if (!r) throw new Error(`找不到「${x.name}」`);
      pts.push({ name: x.name || r.name, p: [r.lon, r.lat] });
    }
    const last = pts[pts.length - 1];
    const name = parsed.kind === 'place' && title && /^Google 地圖地點/.test(last.name) ? title : last.name;
    $('results').hidden = true;
    setDest(last.p, name);
    S.vias = pts.slice(0, -1).map((x) => x.p);
    S.viaMust = S.vias.length > 0;
    renderVias();
    map.setView(ll(last.p), Math.max(map.getZoom(), 15));
    toast(S.vias.length ? `已帶入 Google 地圖路線：經過 ${S.vias.length} 個地點，到 ${name}（從你現在的位置出發）` : `已設定目的地：${name}`, 6000);
    if (here()) plan();
  } catch (e) {
    // 連結讀不到：改用分享文字裡的店名查
    if (title) {
      $('dest').value = title;
      toast(`Google 連結讀不到（${e.message}），改用名稱「${title}」搜尋`, 6000);
      search('dest', setDest);
    } else {
      $('dest').value = '';
      toast(`Google 連結讀不到：${e.message}`, 6000);
    }
  } finally {
    gmapsBusy = false;
  }
  return true;
}
const searchDest = async () => (await importGoogleMaps($('dest').value)) || search('dest', setDest);
$('searchBtn').onclick = searchDest;
$('dest').addEventListener('paste', (e) => {
  const t = e.clipboardData?.getData('text') || '';
  if (!findGoogleMapsUrl(t)) return;
  e.preventDefault();
  $('dest').value = sharedTitle(t) || 'Google 地圖連結';
  $('dest').blur();
  importGoogleMaps(t);
});

// ---------------------------------------------------------------- 語音輸入目的地
// 有內建語音辨識（Safari）就直接聽；沒有的話（部分主畫面 App 模式）改用鍵盤上的麥克風聽寫
const Recog = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null;
function stopListening() {
  $('listening').hidden = true;
  try {
    recog?.abort();
  } catch {
    /* 已停止 */
  }
  recog = null;
}
$('listenStop').onclick = stopListening;
/** 聽一句話，回傳文字（已去掉「導航到」等開頭）；沒聽到回傳空字串 */
function listenOnce(prompt = '請說出目的地…') {
  return new Promise((resolve) => {
    speechSynthesis?.cancel();
    recog = new Recog();
    recog.lang = 'zh-TW';
    recog.interimResults = true;
    recog.maxAlternatives = 1;
    recog.continuous = false;
    let finalText = '';
    let failed = false;
    $('listenText').textContent = prompt;
    $('listening').hidden = false;
    recog.onresult = (e) => {
      const txt = [...e.results].map((r) => r[0].transcript).join('');
      $('listenText').textContent = txt;
      if (e.results[e.results.length - 1].isFinal) finalText = txt;
    };
    recog.onerror = (e) => {
      failed = true;
      const msg = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? '沒有麥克風權限：請到「設定 > Safari > 麥克風」允許' : e.error === 'no-speech' ? '沒有聽到聲音，請再按一次 🎤' : `語音辨識失敗（${e.error}）`;
      toast(msg, 6000);
      stopListening();
      resolve('');
    };
    recog.onend = () => {
      if (failed) return;
      const heard = finalText || $('listenText').textContent;
      stopListening();
      resolve(destFromSpeech(heard === prompt ? '' : heard));
    };
    try {
      recog.start();
    } catch (e) {
      toast(`無法開始語音辨識：${e.message}`, 5000);
      stopListening();
      resolve('');
    }
  });
}

$('micBtn').onclick = async () => {
  if (S.nav) return;
  if (!Recog) {
    $('dest').value = '';
    $('dest').focus();
    toast('請按鍵盤左下角（或空白鍵旁）的 🎤 麥克風，說出目的地，說完按「搜尋」', 7000);
    return;
  }
  const q = await listenOnce();
  if (!q) return;
  $('dest').value = q;
  await search('dest', setDest);
  // 只有一個結果就直接設為目的地
  const items = [...$('results').querySelectorAll('li')].filter((li) => li.querySelector('.gname'));
  if (items.length === 1) items[0].click();
};

// ---------------------------------------------------------------- 導航中新增目的地（最多 3 個）
// 「先去這裡」= 中途停靠，到了再繼續往原目的地；「最後再去」= 原目的地之後的下一個目的地
const MAX_DESTS = 3;
let stopLayer = L.layerGroup().addTo(map);
function drawStopMarkers() {
  stopLayer.clearLayers();
  S.stops.forEach((st, i) => {
    L.marker(ll(st.p), { icon: L.divIcon({ className: 'stop-icon', html: `<b>${i + 1}</b>`, iconSize: [28, 28] }) })
      .bindTooltip(`第 ${i + 1} 個目的地：${esc(st.name)}`)
      .addTo(stopLayer);
  });
}
function openStopPick() {
  if (!S.nav) return;
  if (S.stops.length >= MAX_DESTS - 1) {
    toast(`目的地最多 ${MAX_DESTS} 個，已經滿了`, 4000);
    speak(`目的地最多${MAX_DESTS}個，已經滿了`);
    return;
  }
  $('stopQ').value = '';
  $('stopResults').innerHTML = '';
  $('stopPick').hidden = false;
}
function closeStopPick() {
  $('stopPick').hidden = true;
}
async function searchStops(q) {
  const ul = $('stopResults');
  q = (q || '').trim();
  if (!q) return;
  $('stopQ').value = q;
  ul.innerHTML = '<li class="muted">搜尋中…</li>';
  try {
    const res = await api.geocode(q, S.pos || pointAtAlong(S.active.index, S.nav.along));
    ul.innerHTML = res.length ? '' : '<li class="muted">找不到這個地點，請換個說法</li>';
    for (const r of res.slice(0, 5)) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="gname">${r.approx ? '⚠️ ' : ''}${esc(r.name)}</span>${r.detail ? `<small class="gdetail">${esc(r.detail)}</small>` : ''}
        <span class="sp-acts"><button class="btn primary" data-m="first">先去這裡</button><button class="btn" data-m="last">最後再去</button></span>`;
      li.querySelectorAll('button').forEach((b) => (b.onclick = () => addStop([r.lon, r.lat], r.name, b.dataset.m)));
      ul.appendChild(li);
    }
  } catch (e) {
    ul.innerHTML = '<li class="muted">搜尋服務暫時忙碌或連不上，請過幾秒再試一次</li>';
  }
}
async function addStop(p, name, mode) {
  closeStopPick();
  if (!S.nav) return;
  if (mode === 'first') S.stops.unshift({ p, name });
  else {
    S.stops.push({ p: S.dest, name: S.destName || '原目的地' });
    S.dest = p;
    showDestName(name);
    if (destMarker) destMarker.setLatLng(ll(p));
  }
  drawStopMarkers();
  const total = S.stops.length + 1;
  toast(`已加入目的地（共 ${total} 個），重新規劃路線…`, 4000);
  speak(mode === 'first' ? `先去${name}，再前往原目的地。重新規劃路線` : `已加入第${total}個目的地，重新規劃路線`);
  await replanStops();
  refreshWeather();
}
/** 從目前位置依序經過所有目的地重新規劃 */
async function replanStops() {
  const n = S.nav;
  if (!n) return;
  const from = n.sim ? pointAtAlong(S.active.index, n.along) : S.pos || pointAtAlong(S.active.index, n.along);
  n.rerouting = true;
  try {
    const stops = S.stops.map((x) => x.p);
    const r = await planWithStops(from, stops, S.dest, S.ctx, deps);
    if (!r || !S.nav) return;
    if (!r.alley.valid) toast('注意：找不到完全不經過巷弄的路線', 6000);
    activate(decorate(r));
    S.nav.sim?.jumpTo(0);
    // 新的目的地可能在原本範圍外：補抓隧道、測速資料
    const feat = prefetchFeatures(bboxOf([from, ...stops, S.dest], 0.08));
    const again = () => S.active === r && (decorate(r), drawRoutes());
    feat.fast.then(again);
    feat.all.then(again);
  } catch (e) {
    toast(`重新規劃失敗：${zhError(e)}`, 5000);
  } finally {
    if (S.nav) S.nav.rerouting = false;
  }
}
$('miniMic').onclick = async () => {
  if (!S.nav) return;
  openStopPick();
  if ($('stopPick').hidden) return;
  if (!Recog) {
    $('stopQ').focus();
    toast('請按鍵盤上的 🎤 麥克風說出地點，再按「搜尋」', 6000);
    return;
  }
  const q = await listenOnce('請說出要加入的目的地…');
  if (q) searchStops(q);
};
$('stopSearch').onclick = () => searchStops($('stopQ').value);
$('stopQ').addEventListener('keydown', (e) => e.key === 'Enter' && searchStops($('stopQ').value));
$('stopCancel').onclick = closeStopPick;

$('dest').addEventListener('keydown', (e) => e.key === 'Enter' && searchDest());
$('origin').addEventListener('keydown', (e) => e.key === 'Enter' && search('origin', setOrigin));
$('origin').addEventListener('input', () => {
  if (!$('origin').value.trim()) {
    S.origin = null;
    updateButtons();
  }
});
map.on('popupopen', () => document.body.classList.add('popup-open'));
map.on('popupclose', () => document.body.classList.remove('popup-open'));
/** 地圖小視窗打開時自動移動地圖，不要被上方欄位、下方路線面板（橫放時是左側欄）擋住 */
function popupPad() {
  const land = document.body.classList.contains('land');
  const sheet = $('sheet');
  const sheetH = land || getComputedStyle(sheet).display === 'none' ? 0 : sheet.getBoundingClientRect().height;
  return {
    autoPan: true,
    autoPanPaddingTopLeft: L.point(land ? $('top').getBoundingClientRect().right + 10 : 10, land ? 10 : $('top').getBoundingClientRect().bottom + 10),
    autoPanPaddingBottomRight: L.point(10, sheetH + 10),
  };
}
map.on('click', (e) => {
  if (S.nav || document.body.classList.contains('picking')) return;
  const p = [e.latlng.lng, e.latlng.lat];
  const name = `地圖選點 ${e.latlng.lat.toFixed(5)},${e.latlng.lng.toFixed(5)}`;
  if (!S.dest) return setDest(p, name);
  // 已有目的地：讓使用者選「改目的地」或「經過這裡」（指定要走的國道／替代道路）
  const box = document.createElement('div');
  box.className = 'pick';
  const b1 = document.createElement('button');
  b1.textContent = '經過這裡';
  const b2 = document.createElement('button');
  b2.textContent = '設為目的地';
  b2.className = 'alt';
  box.append(b1, b2);
  const pop = L.popup(popupPad()).setLatLng(e.latlng).setContent(box).openOn(map);
  b1.onclick = () => {
    map.closePopup(pop);
    if (S.vias.length >= 3) S.vias.shift();
    S.vias.push(p);
    renderVias();
    plan();
  };
  b2.onclick = () => {
    map.closePopup(pop);
    setDest(p, name);
  };
});

let viaMarkers = [];
function renderVias() {
  viaMarkers.forEach((m) => m.remove());
  viaMarkers = S.vias.map((v, i) => L.circleMarker(ll(v), { radius: 8, color: '#facc15', weight: 3, fillOpacity: 0.6 }).addTo(map).bindTooltip(`經過點 ${i + 1}`));
  const bar = $('viaBar');
  bar.hidden = !S.vias.length;
  bar.innerHTML = S.vias.length
    ? `<span>經過點 ${S.vias.length} 個（黃色圓點）</span><span class="tag" id="viaClear">✕ 清除經過點</span>`
    : '';
  if (S.vias.length)
    $('viaClear').onclick = () => {
      S.vias = [];
      S.viaMust = false;
      renderVias();
      plan();
    };
}

function updateButtons() {
  $('planBtn').disabled = !(here() && S.dest);
  const ok = Boolean(S.active?.alley.valid);
  $('navBtn').disabled = !ok || !S.pos;
  $('simBtn').disabled = !ok;
}

// ---------------------------------------------------------------- 路況資料
function setLive(live, why = '') {
  S.live = live;
  const chip = $('srcChip');
  chip.textContent = live ? `路況：${S.sourceName || '國道'}即時` : `路況：無即時資料${why ? `（${why}）` : ''}`;
  chip.className = `chip ${live ? 'live' : 'demo'}`;
}

async function loadStatus() {
  const st = await api.fetchStatus();
  S.sourceName = (st.source || '').replace(/（.*）/, '');
  if (st.static) return setLive(false, '網頁版無即時路況');
  if (st.offline) return setLive(false, '未連上伺服器');
  // 伺服器剛啟動時可能尚未抓到資料，仍先嘗試即時資料
  setLive(st.live || !st.health?.vd, st.live ? '' : st.health?.vd?.error ? '國道資料取得失敗' : '');
}

/** 依目前路線範圍更新 VD / ETC / 事件；取不到即時資料時改用模擬路況 */
async function refreshTraffic(bbox) {
  S.ctx.now = clock();
  // 個人行車紀錄每 10 分鐘重讀一次（換時段時預測跟著變）
  if (!S.traceAt || Date.now() - S.traceAt > 600_000 || S.traceBox !== bbox.join()) {
    S.traceAt = Date.now();
    S.traceBox = bbox.join();
    S.ctx.trace = await api.fetchTrace(bbox);
  }
  if (S.live) {
    try {
      const [vds, etag, incidents, notices] = await Promise.all([
        api.fetchVDs(bbox),
        api.fetchETag(bbox),
        api.fetchIncidents(bbox),
        api.fetchNotices(bbox),
      ]);
      S.ctx.vds = vds;
      S.ctx.etag = etag;
      S.ctx.incidents = incidents;
      S.ctx.notices = notices;
      return true;
    } catch (e) {
      setLive(false, '國道資料取得失敗');
      toast(`即時路況取得失敗，改用模擬：${e.message}`, 5000);
    }
  }
  // 模擬路況只在「模擬行駛」時出現；實際開車沒有即時資料時不放假塞車
  if (S.demoAnchor && S.nav?.sim) S.ctx.vds = makeDemoVDs(S.demoAnchor.index, S.demoAnchor.tunnels || [], { now: S.ctx.now });
  else S.ctx.vds = [];
  S.ctx.etag = [];
  S.ctx.incidents = [];
  S.ctx.notices = [];
  return false;
}

/** OSM 隧道、測速照相 + 政府測速資料。回傳 { fast, all }：警政署測速與 CCTV 通常很快，OSM 可能很慢，分開通知 */
function loadRouteFeatures(bbox) {
  const showChip = () => {
    const gov = S.govCams;
    const osm = S.osm;
    const n = gov.length + osm.cameras.length;
    $('camChip').textContent = `測速：${gov.length ? `警政署 ${gov.length}` : ''}${gov.length && osm.cameras.length ? ' + ' : ''}${osm.cameras.length ? `OSM ${osm.cameras.length}` : ''}${n ? ' 筆' : '無資料'}`;
  };
  const fast = Promise.all([api.fetchGovCameras(bbox).catch(() => []), api.fetchCCTV(bbox).catch(() => [])]).then(([gov, cctv]) => {
    S.govCams = gov;
    S.cctv = cctv;
    showChip();
  });
  const all = api
    .fetchOsmFeatures(bbox)
    .catch(() => ({ tunnels: [], cameras: [] }))
    .then((osm) => {
      S.osm = osm;
      return fast;
    })
    .then(showChip);
  return { fast, all };
}

function decorate(r) {
  r.tunnels = tunnelsFromWays(r.index, S.osm.tunnels);
  if (!r.tunnels.length) r.tunnels = tunnelsFromOsrm(r.index, r.raw);
  r.tunnels = mergeTunnelLists(r.tunnels, tunnelsFromVDs(r.matches)); // OSM 查不到時，用隧道內偵測器補上
  for (const t of r.tunnels) t.cams = tunnelCameras(r.index, t, S.cctv);
  // 政府資料優先，其次 OSM
  r.cameras = matchCameras(r.index, [...S.govCams, ...S.osm.cameras]);
  return r;
}

// ---------------------------------------------------------------- 規劃
const deps = { fetchRoutes: api.fetchRoutes };

// 選好目的地就先下載路況與隧道資料，按「規劃路線」時大多已經好了（同一範圍 60 秒內共用）
const pre = { traffic: null, feat: null };
function prefetchTraffic(bbox) {
  const k = bbox.join();
  if (!pre.traffic || pre.traffic.k !== k || Date.now() - pre.traffic.t > 60_000) pre.traffic = { k, t: Date.now(), p: refreshTraffic(bbox) };
  return pre.traffic.p;
}
function prefetchFeatures(bbox) {
  const k = bbox.join();
  if (!pre.feat || pre.feat.k !== k) pre.feat = { k, ...loadRouteFeatures(bbox) };
  return pre.feat;
}
function prefetchFor(dest) {
  const from = here();
  if (!from || !dest || S.nav) return;
  const bbox = bboxOf([from, dest], 0.08);
  prefetchTraffic(bbox).catch(() => {});
  prefetchFeatures(bbox);
}

/** 路況比路線晚到：重新計算各路線的抵達時間；最佳路線改變就提醒 */
function lateTraffic(planId) {
  if (S.planId !== planId || S.nav) return;
  S.routes.forEach((r) => evaluate(r, S.ctx));
  const usable = S.routes.filter((r) => r.alley.valid && !r.hovBlocked);
  S.routes.forEach((r) => (r.hwPreferred = false));
  const hw = S.ctx.preferHighway ? pickHighwayPreferred(usable, routeScore) : null;
  if (hw) hw.hwPreferred = true;
  const best = hw || usable.sort((a, b) => routeScore(a) - routeScore(b))[0];
  const before = S.active;
  const keepVia = S.viaMust && before?.via; // Google 帶進來的經過點：不改走不經過它們的路
  if (!keepVia && best && before && best !== before && (hw || routeScore(best) < routeScore(before) - 60)) {
    S.active = best;
    S.routes = [best, ...S.routes.filter((r) => r !== best)];
    toast(hw ? '即時路況已更新，重新選了走國道最多的路線' : '即時路況已更新，改選比較快的路線', 5000);
  }
  drawRoutes();
  renderRoutes();
}

/** 瀏覽器的英文連線錯誤（Fetch is aborted、Load failed…）換成看得懂的中文 */
function zhError(e) {
  const m = String(e?.message || e || '');
  if (/[\u4e00-\u9fff]/.test(m)) return m;
  if (/abort|timeout|timed out/i.test(m)) return '伺服器太久沒有回應（手機網路可能不穩），請再試一次';
  if (/load failed|failed to fetch|network/i.test(m)) return '連不上伺服器（手機網路可能中斷），請再試一次';
  return m;
}

async function plan() {
  const from = here();
  if (!from) return toast('還在定位中，抓不到你的位置：請確認定位已開啟（設定 > 隱私權 > 定位服務），或在「起點」輸入地點', 7000);
  if (!S.dest) return toast('請先設定目的地', 4000);
  $('planBtn').disabled = true;
  $('routeList').innerHTML = '規劃中…（取得路線、即時路況、隧道與測速資料）';
  try {
    const t0 = Date.now();
    const bbox = bboxOf([from, S.dest], 0.08);
    // 隧道、測速資料（OpenStreetMap 有時要等很久）不擋路線規劃：先用導航引擎的隧道資訊，資料到了再補上
    const feat = prefetchFeatures(bbox);
    // 即時路況最多等 6 秒（選目的地時就已開始下載）；晚到的路況到了再更新路線
    const trafficP = prefetchTraffic(bbox);
    const gotLive = await Promise.race([trafficP, new Promise((r) => setTimeout(() => r('late'), Math.max(0, 6000 - (Date.now() - t0))))]);
    if (gotLive === false) {
      S.ctx.vds = []; // 模擬路況等選定路線後再放
      S.demoAnchor = null;
    }
    const { routes, best, nudged } = await planRoutes(from, S.dest, S.ctx, deps, { vias: S.vias, budgetMs: Math.max(2500, 9000 - (Date.now() - t0)) });
    S.routes = routes.map(decorate);
    S.active = best;
    // 從 Google 地圖帶進來的經過點是你要去的地方：一定走經過它們的那條
    const mustVia = S.viaMust && S.vias.length ? S.routes.find((r) => r.via) : null;
    if (mustVia) {
      S.routes = [mustVia, ...S.routes.filter((r) => r !== mustVia)];
      S.active = mustVia;
    }
    const planId = (S.planId = (S.planId || 0) + 1);
    const redecorate = () => {
      if (S.planId !== planId) return; // 已重新規劃
      S.routes.forEach(decorate);
      if (!S.nav) renderRoutes();
    };
    feat.fast.then(redecorate);
    feat.all.then(redecorate);
    if (gotLive === 'late') trafficP.then((ok) => ok && lateTraffic(planId));
    if (!gotLive && best) {
      // 模擬路況：偵測器放在採用的路線上（被排除的巷弄路線不放）
      S.demoAnchor = best;
      resetDemoClock();
      await refreshTraffic(bbox);
      S.routes.forEach((r) => evaluate(r, S.ctx));
    }
    renderRoutes();
    // 最快的路線碰到高乘載管制，已改走其他道路：說明一下
    const avoided = routes.find((r) => r.hovBlocked);
    if (best && avoided && !best.hovBlocked) {
      const h = avoided.hov.find((x) => x.active);
      toast(`已避開${h.rule.short}（你約 ${hhmm(h.at)} 會到管制點）`, 7000);
    } else if (best?.hovBlocked) {
      const h = best.hov.find((x) => x.active);
      const msg = `注意：這條路約 ${hhmm(h.at)} 經過${h.rule.short}管制，車上要 3 人以上才能通行，而且沒有替代道路`;
      toast(msg, 9000);
      speak(msg);
    }
    if (best?.alley.forced) toast('目的地在巷子裡：找不到完全不經其他巷弄的路，已選巷弄最少的路線', 8000);
    if (!best) {
      const msg = '找不到不經過巷弄的路線，請改選附近大馬路上的地點';
      toast(msg, 8000);
      speak(msg);
    }
    if (nudged) toast('目的地（或你的位置）旁邊的路跟其他道路不相連，已改到約 150 公尺內開得到的位置', 8000);
    refreshWeather();
  } catch (e) {
    $('routeList').innerHTML = `<span class="muted">規劃失敗：${zhError(e)}</span>`;
  } finally {
    updateButtons();
    $('planBtn').disabled = false;
  }
}
$('planBtn').onclick = plan;
// 播報時暫停音樂、說完自動恢復（記在手機上）
// 導航游標樣式（記在手機上）；導航中切換馬上換
$('cursorKind').value = cursorKind;
$('cursorKind').onchange = () => {
  cursorKind = $('cursorKind').value === 'f14' ? 'f14' : 'saab';
  localStorage.setItem('f14-cursor', cursorKind);
  if (S.nav) {
    meMarker.setIcon(navIcon());
    jetSweep = null;
    setJetSweep(S.nav.speed);
    drawMeArrow();
  }
  toast(cursorKind === 'f14' ? '導航游標：F-14（時速 50 以下機翼張開、100 收一半、超過 100 收到底）' : '導航游標：三角翼戰鬥機', 5000);
};
$('musicResume').checked = musicResume;
$('musicResume').onchange = () => {
  musicResume = $('musicResume').checked;
  localStorage.setItem('f14-music-resume', musicResume ? '1' : '0');
  applyAudioSession();
  toast(musicResume ? '語音播報時會暫停音樂，說完自動恢復' : '語音改用系統預設方式播放（如果開啟時語音沒聲音，請保持關閉）', 5000);
};

// 內建的國道／快速公路主線點位：不靠即時偵測器也找得到「上國道」的路線（隨 App 一起快取在手機）
fetch('data/hw-points.json')
  .then((r) => (r.ok ? r.json() : null))
  .then((d) => (S.ctx.hwPoints = hwPointsFromData(d)))
  .catch(() => {});

// 國道／快速道路優先（記在手機上）：改了就重新規劃
// 巷弄規則：預設可以走巷弄（使用者 2026-12 改的規則）；關掉就回到「一律不走巷弄」
S.ctx.allowAlleys = localStorage.getItem('f14-alley-ok') !== '0';
$('alleyOk').checked = S.ctx.allowAlleys;
$('alleyOk').onchange = () => {
  S.ctx.allowAlleys = $('alleyOk').checked;
  localStorage.setItem('f14-alley-ok', S.ctx.allowAlleys ? '1' : '0');
  toast(S.ctx.allowAlleys ? '可以走巷弄：巷弄比較快就走巷弄' : '改回一律不走巷弄（起點、目的地在巷子裡除外）', 5000);
  if (S.dest && !S.nav && S.routes.length) plan();
};
$('hwPref').checked = S.ctx.preferHighway;
$('hwPref').onchange = () => {
  S.ctx.preferHighway = $('hwPref').checked;
  localStorage.setItem('f14-hwpref', S.ctx.preferHighway ? '1' : '0');
  toast(S.ctx.preferHighway ? '國道／快速道路優先：只要不比最快路線慢太多（30% 內、最多 15 分鐘），就選走國道最多的' : '改回最快抵達優先', 6000);
  if (S.dest && !S.nav && S.routes.length) plan();
};

// 車上 3 人以上：可以走高乘載管制路段（記在手機上）
$('hov3').checked = S.ctx.hov3;
$('hov3').onchange = () => {
  S.ctx.hov3 = $('hov3').checked;
  localStorage.setItem('f14-hov3', S.ctx.hov3 ? '1' : '0');
  toast(S.ctx.hov3 ? '車上 3 人以上：高乘載管制路段可以走' : '車上未滿 3 人：會避開高乘載管制');
  if (S.dest && !S.nav) plan();
};

function zoneLabel(z) {
  if (z.kind === 'incident') return `事故/施工${z.texts[0] ? '：' + esc(z.texts[0]) : ''}`;
  if (z.kind === 'forming') return z.dense ? `車流密集，快塞了（${z.avgSpeed} km/h）` : `突發壅塞形成中（${z.avgSpeed} km/h 且急降）`;
  return `壅塞 ${z.avgSpeed} km/h`;
}

function renderRoutes() {
  const list = $('routeList');
  list.innerHTML = '';
  if (!S.routes.length) {
    list.textContent = '沒有可用路線';
    return;
  }
  const minT = Math.min(...S.routes.filter((x) => x.alley.valid && !x.hovBlocked).map((x) => x.trafficDuration));
  S.routes.forEach((r, i) => {
    const div = document.createElement('div');
    div.className = `route${r === S.active ? ' sel' : ''}${r.alley.valid ? '' : ' bad'}`;
    const delay = r.trafficDuration - r.baseDuration;
    const tags = [];
    if (r.alley.forced) tags.push(`<span class="tag">⚠️ 目的地在巷子裡，找不到完全不經其他巷弄的路，已選巷弄最少的：${esc(r.alley.violations.slice(0, 2).join('、'))}</span>`);
    else if (r.alley.accessMeters > 0) tags.push(`<span class="tag">起點／目的地在巷子裡：只走進出的那段巷弄</span>`);
    if (!r.alley.valid) tags.push(`<span class="tag red">經過巷弄：${esc(r.alley.violations.slice(0, 2).join('、'))}（不採用）</span>`);
    else if (r.alley.allowed) tags.push(`<span class="tag">經過巷弄 ${fmtDist(r.alley.alleyMeters)}：${esc(r.alley.violations.slice(0, 2).join('、'))}</span>`);
    else tags.push('<span class="tag green">無巷弄</span>');
    if (r.alley.accessMeters > 0) tags.push(`<span class="tag">起訖點巷弄接駁 ${Math.round(r.alley.accessMeters)} m</span>`);
    if (delay > 60) tags.push(`<span class="tag orange">路況延誤 +${fmtDur(delay)}</span>`);
    r.zones.forEach((z) => tags.push(`<span class="tag ${z.kind === 'jam' ? 'red' : z.kind === 'incident' ? 'purple' : 'orange'}">${zoneLabel(z)}</span>`));
    const tcams = r.tunnels.reduce((a, t) => a + (t.cams?.length || 0), 0);
    if (tcams) tags.push(`<span class="tag">隧道 CCTV ${tcams} 支</span>`);
    if (r.tunnels.length) tags.push(`<span class="tag">隧道 ${r.tunnels.length}：${esc(r.tunnels.map((t) => t.name).slice(0, 3).join('、'))}</span>`);
    tags.push(`<span class="tag">測速 ${r.cameras.length}</span>`);
    const nts = r.notices || [];
    if (nts.length) tags.push(`<span class="tag purple" title="${esc(nts.map((x) => x.text).join('\n'))}">⚠ 施工/管制/看板 ${nts.length}：${esc(nts[0].text.slice(0, 18))}${nts.length > 1 ? '…' : ''}</span>`);
    if (r.detour) tags.push('<span class="tag">繞道路線</span>');
    if (r.via) tags.push('<span class="tag orange">經過你指定的點</span>');
    for (const h of r.hov || []) {
      if (h.active && !S.ctx.hov3) tags.push(`<span class="tag red">🚫 ${esc(h.rule.short)}：約 ${hhmm(h.at)} 到管制點，未滿 3 人不能走</span>`);
      else if (h.active) tags.push(`<span class="tag">${esc(h.rule.short)}管制中（你車上 3 人以上，可通行）</span>`);
    }
    if (r.hovBypass) tags.push('<span class="tag green">避開高乘載管制</span>');
    if (r.hwMeters >= 1000) tags.push(`<span class="tag${r.hwPreferred ? ' green' : ''}">國道／快速道路 ${(r.hwMeters / 1000).toFixed(r.hwMeters < 10000 ? 1 : 0)} 公里</span>`);
    if (r.hovNotice) tags.push('<span class="tag orange">看板/公告提到高乘載，請留意</span>');
    const roads = routeSummary(r.raw);
    div.innerHTML = `<span class="t">${fmtDur(r.trafficDuration)}</span>　${fmtDist(r.raw.distance)}${i === 0 && r.via && S.viaMust ? `　★照 Google 路線（經過 ${S.vias.length} 個地點）` : i === 0 && r.alley.valid ? (r.hwPreferred ? `　★國道優先${r.trafficDuration > minT + 59 ? `（多 ${fmtDur(r.trafficDuration - minT)}）` : ''}` : r.trafficDuration <= minT + 1 ? '　★最快' : '　★推薦（避開塞車）') : ''}${r === S.active ? '　✔ 已選' : ''}${roads ? `<div class="roads">${esc(roads)}</div>` : ''}<div class="tags">${tags.join('')}</div>`;
    div.onclick = () => {
      if (!r.alley.valid) return toast('此路線經過巷弄，依設定不採用');
      if (r.hovBlocked && S.routes.some((x) => x.alley.valid && !x.hovBlocked))
        return toast('此路線會在管制時段經過高乘載管制點。車上 3 人以上請先勾選「車上 3 人以上」', 6000);
      S.active = r;
      renderRoutes();
      updateButtons();
      // 點選路線 = 直接開始導航；還沒定位到時先記著，定位好自動開始
      if (!$('navBtn').disabled) return startNav(false);
      S.pendingNav = true;
      toast('還在定位中，定位好會自動開始導航', 4000);
      refreshWeather();
    };
    list.appendChild(div);
  });
  const hint = document.createElement('div');
  hint.className = 'muted';
  hint.textContent = '👆 點一下路線就直接開始導航';
  list.appendChild(hint);
  drawRoutes(true);
}

function sliceCoords(index, a, b) {
  const i = segAt(index, a);
  const j = segAt(index, b);
  return [pointAtAlong(index, a), ...index.coords.slice(i + 1, j + 1), pointAtAlong(index, b)];
}

function drawRoutes(fit = false) {
  layers.routes.clearLayers();
  layers.overlay.clearLayers();
  layers.cams.clearLayers();
  for (const r of S.nav ? [] : S.routes) {
    if (r === S.active) continue;
    L.polyline(r.index.coords.map(ll), { color: r.alley.valid ? '#64748b' : '#ef4444', weight: 5, opacity: 0.7, dashArray: r.alley.valid ? null : '6 8' })
      .on('click', () => r.alley.valid && ((S.active = r), renderRoutes(), updateButtons()))
      .addTo(layers.routes);
  }
  const r = S.active;
  if (!r) return;
  const line = L.polyline(r.index.coords.map(ll), { color: '#3b82f6', weight: 7 }).addTo(layers.routes);
  // 路況顏色：依實測車速，未滿 20 咖啡色、20～39 紅色、40～59 橘色、60 以上綠色；沒有資料的路段維持藍色
  const segLabel = { halt: '完全停住 2 分鐘以上', stop: '幾乎停止', jam: '壅塞', slow: '車多緩慢', free: '順暢' };
  for (const sg of speedSegments(r.matches || [], r.etag || [], r.index.length)) {
    L.polyline(sliceCoords(r.index, sg.start, sg.end).map(ll), { color: SPEED_COLORS[sg.cls], weight: 8, opacity: 0.95 })
      .bindTooltip(`${segLabel[sg.cls]}　車速約 ${sg.speed} km/h`)
      .addTo(layers.overlay);
  }
  // 隧道：黑色細線疊在路況顏色上（還看得到車速顏色的邊）
  for (const t of r.tunnels) L.polyline(sliceCoords(r.index, t.start, t.end).map(ll), { color: '#111827', weight: 4, opacity: 0.9 }).bindTooltip(esc(t.name)).addTo(layers.overlay);
  // 事故、施工：紫色虛線（紅色已經用在車速 20～39）
  for (const z of r.zones.filter((x) => x.kind === 'incident')) {
    L.polyline(sliceCoords(r.index, z.start, Math.min(z.end, r.index.length)).map(ll), { color: '#a855f7', weight: 10, dashArray: '10 8' }).bindTooltip(zoneLabel(z)).addTo(layers.overlay);
  }
  for (const c of r.cameras) {
    L.marker(ll([c.lon, c.lat]), { icon: L.divIcon({ className: 'cam-icon', html: '📷', iconSize: [22, 22] }) })
      .bindTooltip(`測速照相${c.limit ? ' 速限 ' + c.limit : ''}${c.text ? '<br>' + esc(c.text) : ''}`)
      .addTo(layers.cams);
  }
  if (fit) map.fitBounds(line.getBounds(), { paddingTopLeft: [20, 220], paddingBottomRight: [20, 260] });
}

// ---------------------------------------------------------------- 導航
function stepAlongs(r) {
  const out = [];
  let hint;
  const legs = r.raw.legs;
  legs.forEach((leg, li) => {
    for (const s of leg.steps) {
      const pr = projectOnRoute(r.index, s.maneuver.location, hint);
      hint = { seg: pr.seg, back: 2, fwd: 5000 };
      const o = { step: s, along: pr.along, text: instruction(s) };
      // 中途的「抵達」：新增的目的地 → 抵達下一個目的地；規劃時點的經過點 → 不講
      if (s.maneuver.type === 'arrive' && li < legs.length - 1) {
        if (li < (r.stops || 0)) {
          o.text = '抵達下一個目的地';
          o.stop = true;
        } else o.silent = true;
      }
      out.push(o);
    }
  });
  return out;
}

/** 這個位置（沿路線距離）所在的道路是不是高速公路／快速道路 */
function highwayAt(along) {
  const steps = S.nav?.steps || [];
  let cur = null;
  for (const s of steps) {
    if (s.along > along + 1) break;
    cur = s;
  }
  return isHighwayStep(cur?.step);
}

function activate(r) {
  S.active = r;
  S.nav.steps = stepAlongs(r);
  S.nav.stopAlongs = S.nav.steps.filter((x) => x.stop).map((x) => x.along); // 每個中途目的地在路線上的位置
  S.nav.stopLeg = 0;
  S.nav.along = 0;
  S.nav.seg = 0;
  S.nav.offCount = 0;
  S.nav.warned = new Map();
  S.nav.zoneKeys = [];
  S.nav.diversions = new Map();
  S.nav.camAnnounced = new Set();
  S.nav.tunnelAnnounced = new Set();
  S.nav.stepAnnounced = new Set();
  S.nav.tracker = new ZoneTracker();
  drawRoutes();
}

async function startNav(sim) {
  if (!S.active) return;
  unlockSpeech(); // 必須在按鈕當下執行（iPhone 限制）
  S.nav = { startedAt: Date.now() };
  if (sim) S.nav.sim = makeSim(Number($('simSpeed').value));
  if (!S.live) resetDemoClock(clock());
  activate(S.active);
  $('planView').hidden = true;
  $('navView').hidden = false;
  $('navTop').hidden = false;
  $('chips').hidden = true; // 導航中上方空間留給導航資訊
  $('top').querySelectorAll('.row, #results').forEach((el) => (el.hidden = true));
  speak(`開始導航，全程${fmtDist(S.active.raw.distance)}，約${fmtDur(S.active.trafficDuration)}。${S.ctx.allowAlleys ? '' : '已避開巷弄。'}`);
  announceWeather();
  S.nav.trafficTimer = setInterval(trafficTick, sim ? CONFIG.trafficRefreshMs / Number($('simSpeed').value) : CONFIG.trafficRefreshMs);
  meMarker.setIcon(navIcon());
  jetSweep = null;
  S.nav.follow = true;
  updateDestSave();
  // 導航畫面：地圖最大化，只留預計抵達時間與剩餘距離（加上語音、結束兩個小按鈕）
  document.body.classList.add('navmax');
  fitSideButtons();
  $('navMini').hidden = false;
  drawNavWx();
  $('miniEta').textContent = '—';
  $('miniDist').innerHTML = bigDist(S.active.raw.distance);
  if (sim) {
    S.nav.sim.start();
    const p0 = S.active.index.coords[0];
    meMarker.setLatLng(ll(p0)).addTo(map);
    onPosition(p0, 0);
  } else if (S.pos) {
    meMarker.setLatLng(ll(S.pos)).addTo(map);
    onPosition(S.pos, S.speedKmh);
  }
  // 停好車後手機位置不再變動、不會有新的定位通知 → 每 3 秒用最後位置再檢查一次（判斷抵達）
  if (!sim) S.nav.idleTimer = setInterval(() => S.nav && S.pos && onPosition(S.pos, S.speedKmh), 3000);
  keepAwake();
}

// 從別的 App 切回來：立刻更新路況、重新保持螢幕開啟，並提醒背景期間沒有播報
document.addEventListener('visibilitychange', () => {
  if (!S.nav) return;
  if (document.hidden) {
    S.nav.hiddenAt = Date.now();
    return;
  }
  keepAwake();
  const away = S.nav.hiddenAt ? (Date.now() - S.nav.hiddenAt) / 1000 : 0;
  S.nav.hiddenAt = null;
  if (away > 20) {
    speak('已回到導航，正在更新路況', { extra: true });
    toast(`離開了 ${Math.round(away / 60) || 1} 分鐘，這段時間沒有語音預警`, 5000);
  }
  trafficTick();
});

function stopNav({ keepSpeech = false } = {}) {
  if (!S.nav) return;
  clearInterval(S.nav.trafficTimer);
  clearInterval(S.nav.idleTimer);
  S.nav.sim?.stop();
  S.nav.wakeLock?.release?.();
  S.nav = null;
  meMarker.setIcon(DOT_ICON);
  meHeading = null;
  map.setBearing(0); // 結束導航回到北方朝上
  if (S.pos) meMarker.setLatLng(ll(S.pos));
  $('recenterBtn').hidden = true;
  if (!keepSpeech) speechSynthesis?.cancel(); // 抵達時讓「導航結束」播完
  $('planView').hidden = false;
  $('navView').hidden = true;
  $('navTop').hidden = true;
  $('chips').hidden = false;
  $('alert').hidden = true;
  $('tunnel').hidden = true;
  $('camBadge').hidden = true;
  $('top').querySelectorAll('.row').forEach((el) => (el.hidden = false));
  document.body.classList.remove('navmax');
  setTimeout(fitSideButtons, 50);
  $('navMini').hidden = true;
  $('navWx').hidden = true;
  if (updatePending) setTimeout(checkUpdate, 3000); // 導航中有新版：結束後更新
  $('stopPick').hidden = true;
  S.stops = [];
  drawStopMarkers();
  drawRoutes(true);
  updateButtons();
  updateDestSave();
}

// 手動拖動地圖 → 暫停跟隨，顯示「回到我的位置」
map.on('dragstart', () => {
  if (!S.nav) return;
  S.nav.follow = false;
  $('recenterBtn').hidden = false;
});
$('recenterBtn').onclick = () => {
  if (!S.nav) return;
  S.nav.follow = true;
  $('recenterBtn').hidden = true;
  followMe(meMarker.getLatLng(), Math.max(map.getZoom(), 16), false);
};

// 點指北針：切換「車頭朝上／北方朝上」
$('compass').onclick = () => {
  northUp = !northUp;
  localStorage.setItem('f14-northup', northUp ? '1' : '0');
  if (northUp) map.setBearing(0);
  else if (S.nav && Number.isFinite(meHeading)) map.setBearing(-meHeading);
  if (S.nav && S.nav.follow !== false) followMe(meMarker.getLatLng(), map.getZoom(), false);
  drawCompass();
  drawMeArrow();
  toast(northUp ? '地圖：北方朝上' : '地圖：車頭朝上（導航時跟著行進方向轉）');
};
drawCompass();

$('navBtn').onclick = () => startNav(false);
$('simBtn').onclick = () => startNav(true);
$('stopBtn').onclick = () => stopNav();
$('miniStop').onclick = () => stopNav();
$('miniMute').onclick = () => $('muteBtn').click();
$('muteBtn').onclick = () => {
  S.muted = !S.muted;
  $('muteBtn').textContent = S.muted ? '🔇 語音關' : '🔊 語音開';
  $('miniMute').textContent = S.muted ? '🔇' : '🔊';
  if (S.muted) speechSynthesis?.cancel();
};

/** 模擬行駛：沿路線依引擎速度 × 倍速前進 */
function makeSim(mult) {
  let along = 0;
  let timer = null;
  let simMs = Date.now();
  return {
    clock: () => simMs,
    start() {
      timer = setInterval(() => {
        const r = S.active;
        if (!r) return;
        const i = segAt(r.index, along);
        const segLen = r.index.cum[i + 1] - r.index.cum[i] || 1;
        const v = Math.min(36, Math.max(5, segLen / (r.index.segDur[i] || 1))); // m/s，依路況
        along += v * mult;
        simMs += 1000 * mult;
        const p = pointAtAlong(r.index, Math.min(along, r.index.length));
        meMarker.setLatLng(ll(p)).addTo(map);
        onPosition(p, v * 3.6);
      }, 1000);
    },
    stop() {
      clearInterval(timer);
    },
    jumpTo(a) {
      along = a;
    },
  };
}

async function trafficTick() {
  if (!S.nav || !S.active) return;
  const r = S.active;
  await refreshTraffic(bboxOf(r.index.coords, 0.03));
  if (!S.nav || S.active !== r) return;
  evaluate(r, S.ctx, S.nav.along);
  S.nav.tracker.update(r.zones, clock() / 1000); // 追蹤車陣尾巴延伸速度
  drawRoutes();
  checkJams();
}

/**
 * 把自己的位置放在「看得到的地圖」正中間：上方天氣＋導航資訊、下方按鈕之間，
 * 而不是整個螢幕的正中間（會被上方資訊或提示訊息蓋住）
 */
function followMe(latlng, zoom, animate) {
  // iPhone 轉橫再轉直時，地圖可能記住轉向途中量到的尺寸 → 之後置中永遠算錯；每次都先核對實際尺寸
  const box = map.getContainer();
  const cached = map.getSize();
  if (box.clientWidth && (box.clientWidth !== cached.x || box.clientHeight !== cached.y)) map.invalidateSize({ pan: false });
  const size = map.getSize();
  // 看得到的地圖範圍：直立時是上方資訊列和下方面板之間；橫放時是左側欄右邊
  const land = document.body.classList.contains('land');
  const left = land ? $('top').getBoundingClientRect().right : 0;
  const top = land ? 0 : $('top').getBoundingClientRect().bottom;
  const bottom = land || $('sheet').hidden || getComputedStyle($('sheet')).display === 'none' ? 0 : $('sheet').getBoundingClientRect().height;
  const visibleMid = (top + (size.y - bottom)) / 2;
  const visibleCx = (left + size.x) / 2;
  if (zoom !== map.getZoom()) map.setView(latlng, zoom, { animate: false });
  // 用螢幕座標算還要移多少（地圖旋轉時也正確）
  const at = map.latLngToContainerPoint(latlng);
  const delta = at.subtract(L.point(visibleCx, visibleMid));
  if (Math.abs(delta.x) + Math.abs(delta.y) > 1) map.panBy(delta, { animate: !!animate });
}

/** 剩餘距離：數字大、單位小（導航畫面上方，字放大後才放得下） */
function bigDist(m) {
  const t = fmtDist(m);
  const k = t.match(/^([\d.,]+)\s*(.*)$/);
  return k ? `${k[1]}<span class="unit">${esc(k[2])}</span>` : esc(t);
}
/** 每次位置更新 */
function onPosition(p, speedKmh) {
  setJetSweep(speedKmh);
  const n = S.nav;
  const r = S.active;
  if (!n || !r) return;
  const pr = projectOnRoute(r.index, p, { seg: n.seg, back: 30, fwd: 400 });
  // 快到目的地（200 m 內）時不重新規劃：常常是開進園區、停車場，跟路線終點差一點
  const nearDest = Math.min(S.dest ? haversine(p, S.dest) : Infinity, haversine(p, r.index.coords[r.index.coords.length - 1]));
  if (pr.dist > CONFIG.offRouteMeters && nearDest > 200) {
    n.offCount++;
    if (n.offCount >= 3 && !n.rerouting) reroute(p, '偏離路線，重新規劃');
  } else {
    n.offCount = 0;
    n.seg = pr.seg;
    n.along = Math.max(n.along, pr.along);
  }
  // 箭頭方向：在路線上用路線方向（比 GPS 方向穩定），偏離時用 GPS 方向
  setMeHeading(pr.dist <= CONFIG.offRouteMeters ? bearingAtAlong(r.index, n.along) : S.heading);
  // 地圖跟著你走；第一次放大到街道等級。你手動拖地圖時暫停跟隨，按「回到我的位置」再恢復
  if (!n.zoomed) {
    n.zoomed = true;
    // 規劃完的縮放動畫可能還沒跑完：等它結束再放大，免得又被拉回全程畫面
    const go = () => followMe(meMarker.getLatLng(), 17, false); // 用動畫結束當下的位置
    if (map._animatingZoom) map.once('zoomend', go);
    else go();
  } else if (n.follow !== false) {
    followMe(L.latLng(ll(p)), map.getZoom(), !n.sim);
  }

  // 剩餘
  const remDist = r.index.length - n.along;
  const remTime = r.index.duration - timeAtAlong(r.index, n.along);
  $('remDist').textContent = fmtDist(remDist);
  $('remTime').textContent = fmtDur(remTime);
  $('eta').textContent = fmtClock(new Date(clock() + remTime * 1000));
  $('miniEta').textContent = $('eta').textContent;
  $('miniDist').innerHTML = bigDist(remDist);
  $('curSpeed').textContent = Number.isFinite(speedKmh) ? `${Math.round(speedKmh)}` : '—';
  n.speed = speedKmh;

  // 抵達判斷（任一成立 → 播報後自動結束導航）：
  //   1. 沿路線剩不到 30 m，或離目的地／路線終點直線 40 m 內
  //   2. 離目的地／路線終點 150 m 內，車速低於 12 km/h 持續 8 秒（開進園區、停車場停好）
  const slow = !Number.isFinite(speedKmh) || speedKmh < 12;
  // 中途的目的地：沿路線到了那一段的終點、離它 40 m 內、或 150 m 內停好 8 秒，就換下一個，導航繼續
  if (S.stops.length) {
    const st = S.stops[0];
    const ds = haversine(p, st.p);
    const legEnd = n.stopAlongs?.[n.stopLeg];
    if (ds < 150 && slow) n.stopSlowSince ??= clock();
    else n.stopSlowSince = null;
    if ((legEnd != null && n.along >= legEnd - 30) || ds < 40 || (n.stopSlowSince != null && clock() - n.stopSlowSince >= 8000)) {
      S.stops.shift();
      n.stopLeg++;
      n.stopSlowSince = null;
      n.stopNo = (n.stopNo || 0) + 1;
      drawStopMarkers();
      const msg = `已抵達第${n.stopNo}個目的地${st.name ? `，${st.name}` : ''}。繼續前往下一個目的地`;
      speak(msg);
      toast(`📍 ${msg}`, 6000);
    }
  }
  if (nearDest < 150 && slow && !S.stops.length) n.slowSince ??= clock(); // 中途目的地還沒到，不會因為路過最終目的地就結束
  else n.slowSince = null;
  const parked = n.slowSince !== null && n.slowSince !== undefined && clock() - n.slowSince >= 8000;
  if (remDist < 30 || (nearDest < 40 && !S.stops.length) || parked) {
    if (n.arrived) return;
    n.arrived = true;
    speak('已抵達目的地，導航結束', { key: 'arrive', minGapMs: 60000 });
    $('nextText').textContent = '已抵達目的地';
    $('nextDist').textContent = '';
    if (n.sim) n.sim.stop();
    toast('🏁 已抵達目的地，導航結束', 5000);
    setTimeout(() => {
      if (S.nav === n) stopNav({ keepSpeech: true });
    }, 3000);
    return;
  }

  // 下一個轉向：畫面一律顯示；語音只講真的要轉彎的（路名改變、直走不講）。
  // 高速公路 1 公里、300 公尺、到了各講一次；市區只在 150 公尺前講一次，下一個轉彎很近就一起講
  const next = n.steps.find((s) => s.along > n.along + 5 && s.step.maneuver.type !== 'depart');
  if (next) {
    const d = next.along - n.along;
    $('nextDist').textContent = fmtDist(d);
    $('nextText').textContent = next.text;
    const hw = highwayAt(n.along);
    const ths = turnThresholds(hw);
    if (!isSilentStep(next.step) && !next.silent) {
      for (const th of ths) {
        const key = `${Math.round(next.along)}@${th}`;
        if (d <= th && !n.stepAnnounced.has(key)) {
          ths.filter((x) => x >= th).forEach((x) => n.stepAnnounced.add(`${Math.round(next.along)}@${x}`));
          const after = n.steps.find((s) => s.along > next.along + 5 && !isSilentStep(s.step) && !s.silent);
          const then = !hw && after && after.along - next.along < 120 ? `，接著${after.text.split('，')[0]}` : '';
          if (after && then) n.stepAnnounced.add(`${Math.round(after.along)}@${turnThresholds(false)[0]}`); // 已經一起講了
          if (th === 60) speak(next.text);
          else if (d > 40) speak(`${fmtDist(d)}後，${next.text}${then}`);
          break;
        }
      }
    }
  }

  // 個人行車紀錄（模擬行駛不記錄，避免汙染資料）
  if (!n.sim && Number.isFinite(speedKmh)) {
    const brg = Number.isFinite(S.heading) && speedKmh > 5 ? S.heading : bearingAtAlong(r.index, n.along);
    S.recorder.add(p[0], p[1], brg, speedKmh);
  }

  checkCameras();
  checkTunnels();
  checkJams();
  renderAhead();
}
setInterval(() => api.postTrace(S.recorder.drain()), 60_000);
addEventListener('pagehide', () => api.postTrace(S.recorder.drain()));

// ---------------------------------------------------------------- 測速照相
/**
 * 測速照相（參考南極星）：
 *   ・種類：固定測速／測速兼闖紅燈／區間測速
 *   ・提醒距離：限速 80 以上 1 公里、500 公尺；一般道路 500、200 公尺
 *   ・接近時超速：嗶嗶聲＋語音「超速」，提示框變紅，每 6 秒提醒一次直到降速
 *   ・區間測速：進入後顯示平均車速與剩餘距離，平均超速就提醒
 */
function checkCameras() {
  const n = S.nav;
  const r = S.active;
  const cams = r.cameras || [];
  const now = clock();
  const camDist = (c) => cameraDistances(c, highwayAt(c.along));
  for (const a of cameraAlerts(cams, n.along, n.camAnnounced, camDist)) speak(cameraMessage(a.camera, a.distance)); // 每支測速照相都要講，不能因為間隔太近被略過

  // 區間測速
  n.avgZone ||= {};
  const az = updateAverageZone(n.avgZone, cams, n.along, now);
  if (az.event === 'enter') speak(`進入區間測速${az.zone.limit ? `，限速${az.zone.limit}` : ''}，請保持平均車速`, { urgent: true });
  if (az.event === 'exit') speak('區間測速結束');

  const near = cams.find((c) => c.along >= n.along && c.along - n.along <= Math.max(...camDist(c)));
  const zone = az.zone;
  const limit = zone ? zone.limit : near?.limit;
  // 區間內看平均車速；接近單點測速看目前車速（200 m 內，或快速道路 500 m 內）
  const watchSpeed = zone ? zone.avg ?? n.speed : near && near.along - n.along <= Math.min(...camDist(near)) * 1.5 ? n.speed : null;
  const rule = overSpeedRule(highwayAt(n.along));
  const over = isOver(watchSpeed, limit);
  const warn = isOver(watchSpeed, (limit || 0) + rule.margin); // 市區超過 5 公里以上才出聲
  // 接近測速照相時超速：市區、高速公路都要嗶聲＋語音（市區超過 5 公里以上、15 秒提醒一次）
  if (warn && now - (n.overAt || 0) > rule.repeatMs) {
    n.overAt = now;
    beep(2);
    speak(zone ? `平均車速超過限速${limit}，請減速` : `超速，限速${limit}`, { urgent: true });
  }

  const badge = $('camBadge');
  badge.classList.toggle('over', over);
  if (zone) {
    badge.hidden = false;
    const avg = zone.avg === null ? '計算中' : `${Math.round(zone.avg)}`;
    badge.innerHTML = `<span class="lim">${limit || '?'}</span><span class="ci"><b>區間測速</b><span>平均 ${avg}${zone.avg === null ? '' : ' km/h'}${zone.known ? `・剩 ${fmtDist(Math.max(0, zone.remaining))}` : ''}</span></span>`;
  } else if (near) {
    const d = near.along - n.along;
    const max = Math.max(...camDist(near));
    badge.hidden = false;
    badge.innerHTML = `<span class="lim">${near.limit || '?'}</span><span class="ci"><b>${near.red ? '📷🚦' : '📷'} ${cameraKind(near)}</b><span>${fmtDist(d)}</span><i class="bar" style="width:${Math.max(0, Math.min(100, (d / max) * 100))}%"></i></span>`;
  } else badge.hidden = true;
}

// ---------------------------------------------------------------- 隧道車道
function checkTunnels() {
  const n = S.nav;
  const r = S.active;
  const t = (r.tunnels || []).find((x) => x.end > n.along && x.start - n.along <= 3000);
  const box = $('tunnel');
  if (!t) {
    box.hidden = true;
    return;
  }
  const rep = tunnelLaneReport(t, r.matches || [], { lane0IsLeft: CONFIG.lane0IsLeft });
  const inside = n.along >= t.start;
  box.hidden = false;
  $('tunnelTitle').textContent = `🚇 ${t.name}　${inside ? '隧道內' : `前方 ${fmtDist(t.start - n.along)}`}　全長 ${fmtDist(t.length)}`;
  const max = Math.max(100, ...rep.lanes.map((l) => l.speed));
  $('laneBars').innerHTML = rep.lanes.length
    ? rep.lanes
        .map((l) => `<div class="lane${rep.recommend?.laneId === l.laneId ? ' best' : ''}"><span class="spd">${l.speed}</span><div class="bar" style="height:${Math.round((l.speed / max) * 60)}px"></div><span>${l.label}</span></div>`)
        .join('')
    : '<div class="muted">無車道偵測資料</div>';
  // 隧道內多數禁止變換車道：只在進入前建議
  $('tunnelAdvice').textContent = inside ? '隧道內請勿變換車道，保持車距' : `${rep.advice}${rep.lanes.length ? `（${rep.basis}）` : ''}`;
  renderTunnelCams(t, n.along);
  if (!inside) {
    for (const th of CONFIG.tunnelAdviceMeters) {
      const key = `${t.id}@${th}`;
      if (t.start - n.along <= th && !n.tunnelAnnounced.has(key)) {
        CONFIG.tunnelAdviceMeters.filter((x) => x >= th).forEach((x) => n.tunnelAnnounced.add(`${t.id}@${x}`));
        const lanesTxt = rep.lanes.map((l) => `${l.label}${l.speed}`).join('，');
        speak(`前方${fmtDist(t.start - n.along)}進入${t.name}。${lanesTxt ? '車道車速：' + lanesTxt + '公里。' : ''}${rep.recommend ? rep.advice.split('（')[0] + '，請在進隧道前完成變換車道。' : ''}`, { extra: true });
        break;
      }
    }
  }
}

/** 隧道內 CCTV 即時影像：顯示前方最近的 3 支（同一組鏡頭不重新載入，避免影像一直閃） */
function renderTunnelCams(t, along) {
  const box = $('tunnelCams');
  const cams = (t.cams || []).filter((c) => c.along >= along - 100).slice(0, 3);
  const key = `${t.id}:${cams.map((c) => c.id).join(',')}`;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.innerHTML = cams.length
    ? cams
        .map((c) => {
          const link = safeUrl(c.stream || c.image);
          return `<a href="${link}" target="_blank" rel="noopener" class="tcam">📹 ${esc(c.mile || '')}<br>${fmtDist(Math.max(0, c.along - along))}</a>`;
        })
        .join('')
    : '<div class="muted">此段無 CCTV 資料</div>';
}

// ---------------------------------------------------------------- 塞車預警與改道
/** 前方 2 公里內的施工／管制公告、路邊看板內容：每則只說一次 */
function checkNotices() {
  const n = S.nav;
  const r = S.active;
  if (!n || !r) return;
  n.noticed ||= new Set();
  for (const x of r.notices || []) {
    const ahead = x.along - n.along;
    if (ahead < 0 || ahead > 2000) continue;
    const key = x.text.replace(/\s+/g, '');
    if (n.noticed.has(key)) continue;
    n.noticed.add(key);
    const what = x.src === 'sign' ? '前方看板' : x.type === 'closure' ? '前方封閉/管制公告' : '前方施工公告';
    toast(`⚠ ${what}（${fmtDist(ahead)}）：${x.text}`, 9000);
    // 市區的施工公告很多：只跳文字；封閉/管制或高速公路上才用語音
    if (x.type === 'closure' || highwayAt(x.along)) speak(`${what}：${x.text.replace(/[A-Za-z0-9+.~\-]+K/g, '')}`, { key: 'notice', minGapMs: 60000, extra: true });
  }
}

function checkJams() {
  const n = S.nav;
  const r = S.active;
  if (!n || !r) return;
  checkNotices();
  for (const z0 of r.zones || []) {
    if (z0.end <= n.along) continue;
    // 車陣尾巴往後延伸時，以「你會碰到車尾的位置」為準
    const meet = meetAlong(r.index, n.along, Math.max(z0.start, n.along), z0.growthMps || 0);
    // 同一團塞車：車尾移動、編號改變也視為同一個，避免按了「知道了」又一直跳出來
    const z = { ...z0, id: zoneKey(n, z0), start: meet, tailNow: z0.start };
    const etaZone = timeAtAlong(r.index, Math.max(z.start, n.along)) - timeAtAlong(r.index, n.along);
    if (etaZone > TRAFFIC.watchSeconds) continue;
    // 前方 30 分鐘內有壅塞 → 先背景計算替代路線與決策點（交流道）
    const div = n.diversions.get(z.id);
    if (!div) {
      computeDiversion(z);
      continue;
    }
    if (div.pending) continue;
    // 替代路線結果超過 3 分鐘就重算，確保省下的時間是最新的
    if (!n.warned.has(z.id) && clock() - div.at > 180_000) {
      computeDiversion(z);
      continue;
    }
    const ws = warningState(r.index, z, n.along, div.result?.decisionAlong, { leadSeconds: CONFIG.warnLeadSeconds });
    if (!ws.shouldWarn) continue;
    // 已提醒過：只有從「可能開始塞」升級成「塞車」時再提醒一次
    const prev = n.warned.get(z.id);
    if (prev && !(prev === 'forming' && z.kind === 'jam')) continue;
    n.warned.set(z.id, z.kind);
    showJamAlert(z, ws, div.result);
  }
}

/** 同一團塞車給固定編號：起點相差 3 公里內、或範圍重疊，就沿用之前的編號 */
function zoneKey(n, z) {
  n.zoneKeys ||= [];
  const hit = n.zoneKeys.find((k) => Math.abs(k.start - z.start) < 3000 || (z.start <= k.end && z.end >= k.start));
  if (hit) {
    hit.start = Math.min(hit.start, z.start);
    hit.end = Math.max(hit.end, z.end);
    return hit.id;
  }
  const k = { id: `Z${n.zoneKeys.length + 1}`, start: z.start, end: z.end };
  n.zoneKeys.push(k);
  return k.id;
}

async function computeDiversion(z) {
  const n = S.nav;
  // 有多個目的地時不另找替代路線（替代路線不會經過中途的目的地）
  if (S.stops.length) {
    n.diversions.set(z.id, { result: null, at: clock() });
    return;
  }
  n.diversions.set(z.id, { pending: true });
  try {
    const pos = pointAtAlong(S.active.index, n.along);
    const res = await findDiversion(S.active, pos, n.along, S.dest, S.ctx, deps, CONFIG.minSavingSeconds);
    if (res) decorate(res.alt);
    n.diversions.set(z.id, { result: res, at: clock() });
  } catch (e) {
    n.diversions.set(z.id, { result: null, error: e.message, at: clock() });
  }
  if (!S.nav) return;
  checkJams();
}

function showJamAlert(z, ws, div) {
  const box = $('alert');
  box.className = z.kind === 'forming' ? 'forming' : '';
  const what = z.kind === 'incident' ? '事故/施工' : z.kind === 'forming' ? '突發壅塞形成中' : '塞車';
  const road = z.roads[0] ? `（${z.roads[0]}）` : '';
  $('alertTitle').textContent = `⚠ 前方 ${fmtDist(ws.etaZone > 0 ? z.start - S.nav.along : 0)} ${what}${road}`;
  const parts = [`約 ${fmtDur(ws.etaZone)} 後抵達，${z.avgSpeed ? `車速約 ${z.avgSpeed} km/h，` : ''}長度約 ${fmtDist(z.length)}。`];
  if (z.growthMps > 0.5) parts.push(`車陣尾巴每分鐘往後延伸約 ${Math.round(z.growthMps * 60)} 公尺，已依此推算你碰到車尾的位置。`);
  if (z.texts.length) parts.push(esc(z.texts.join('；')));
  const cam = nearestCCTV(pointAtAlong(S.active.index, Math.min(z.tailNow ?? z.start, S.active.index.length)));
  if (cam) {
    // 影像不自動載入（開車不看影片、省流量）；判斷塞車只用偵測器數據，想看再點
    parts.push(`<a href="${safeUrl(cam.stream || cam.image)}" target="_blank" rel="noopener">📹 ${esc(cam.road)} ${esc(cam.mile)} 即時影像（停車時再看）</a>`);
  }
  if (div) {
    const dd = div.decisionAlong - S.nav.along;
    const step = S.nav.steps.find((s) => s.along >= div.decisionAlong - 50);
    parts.push(`<b>替代路線可省 ${fmtDur(div.saving)}</b>，須在 ${fmtDist(Math.max(0, dd))} 內${step ? `（${step.text.replace(/^.*?，/, '')}附近）` : ''}改道。`);
    $('altAccept').hidden = false;
    $('altAccept').textContent = `改走替代路線（省 ${fmtDur(div.saving)}）`;
    $('altAccept').onclick = () => {
      box.hidden = true;
      const p = S.nav.sim ? pointAtAlong(S.active.index, S.nav.along) : S.pos;
      activate(div.alt);
      const pr = projectOnRoute(div.alt.index, p);
      S.nav.along = pr.along;
      S.nav.seg = pr.seg;
      S.nav.sim?.jumpTo(pr.along);
      speak('已改走替代路線', { extra: true });
      refreshWeather();
    };
    speak(`注意，前方${what}，約${fmtDur(ws.etaZone)}後到達。有替代路線可節省${fmtDur(div.saving)}，請在${fmtDist(Math.max(0, dd))}內改道。`, { urgent: true, extra: true });
  } else {
    parts.push(S.ctx.allowAlleys ? '目前沒有更快的替代路線，' : '目前沒有更快且不經巷弄的替代路線，建議維持原路線並注意前方車流。');
    $('altAccept').hidden = true;
    speak(`注意，前方${what}，約${fmtDur(ws.etaZone)}後到達，目前沒有更快的替代路線。`, { urgent: true, extra: true });
  }
  $('alertBody').innerHTML = parts.join('<br>');
  box.hidden = false;
}
$('altDismiss').onclick = () => ($('alert').hidden = true);

/** 塞車點附近 3 公里內最近的 CCTV */
function nearestCCTV(p) {
  let best = null;
  for (const c of S.cctv) {
    const d = haversine(p, [c.lon, c.lat]);
    if (d < 3000 && (!best || d < best.d)) best = { ...c, d };
  }
  return best;
}

async function reroute(p, why) {
  const n = S.nav;
  n.rerouting = true;
  speak(why, { key: 'reroute', minGapMs: 90000, extra: true }); // 大樓間 GPS 飄移容易一直重算：1 分半內只講一次
  try {
    const best = S.stops.length ? await planWithStops(p, S.stops.map((x) => x.p), S.dest, S.ctx, deps) : (await planRoutes(p, S.dest, S.ctx, deps)).best;
    if (best && S.nav) {
      activate(decorate(best));
      S.nav.sim?.jumpTo(0);
    }
  } catch (e) {
    toast(`重新規劃失敗：${zhError(e)}`);
  } finally {
    if (S.nav) S.nav.rerouting = false;
  }
}

/** 前方事件清單（塞車、隧道、測速） */
function renderAhead() {
  const n = S.nav;
  const r = S.active;
  const items = [];
  for (const z of r.zones || []) if (z.end > n.along) items.push({ d: z.start - n.along, html: `🚗 ${zoneLabel(z)}` });
  for (const t of r.tunnels || []) if (t.end > n.along) items.push({ d: t.start - n.along, html: `🚇 ${esc(t.name)}` });
  const cam = (r.cameras || []).find((c) => c.along > n.along);
  if (cam) items.push({ d: cam.along - n.along, html: `📷 測速照相${cam.limit ? ' 速限 ' + cam.limit : ''}` });
  items.sort((a, b) => a.d - b.d);
  $('aheadList').innerHTML = items
    .slice(0, 4)
    .map((i) => `<div>${i.d > 0 ? fmtDist(i.d) : '目前'}　${i.html}</div>`)
    .join('');
}

// ---------------------------------------------------------------- 啟動
// App 外殼快取（加入主畫面後開啟更快）
// ---------------------------------------------------------------- 加油站、停車場
// 資料庫存在網站上（public/data/），第一次用時下載，之後存在手機（沒網路也能查）
const POI = { fuel: null, parking: null };
const POI_INFO = {
  fuel: { title: '⛽ 加油站', icon: '⛽', url: 'data/fuel.json', parse: parseFuel, src: '資料：台灣中油官方站點、Overture Maps（含其他品牌）' },
  parking: { title: '🅿️ 停車場', icon: '🅿️', url: 'data/parking.json', parse: parseParking, src: '資料：臺北市停管處、OpenStreetMap、Overture Maps' },
};
const poiLayer = L.layerGroup().addTo(map);
let poiKind = 'fuel';
let poiMode = 'here';
async function loadPoi(kind) {
  if (!POI[kind]) POI[kind] = POI_INFO[kind].parse(await (await fetch(POI_INFO[kind].url)).json());
  return POI[kind];
}
function poiModes(kind) {
  const m = [];
  if (S.nav && kind === 'fuel') m.push(['route', '沿途（前方）']);
  if (S.dest) m.push(['dest', '目的地附近']);
  m.push(['here', '目前位置附近']);
  return m;
}
async function openPoi(kind) {
  poiKind = kind;
  const modes = poiModes(kind);
  // 預設：導航中加油找沿途、停車找目的地；沒導航時找目前位置附近
  poiMode = S.nav ? modes[0][0] : 'here';
  $('poiTitle').textContent = POI_INFO[kind].title;
  $('poiSrc').textContent = POI_INFO[kind].src;
  $('poiPanel').hidden = false;
  await renderPoi();
}
function closePoi() {
  $('poiPanel').hidden = true;
  poiLayer.clearLayers();
}
async function renderPoi() {
  const kind = poiKind;
  $('poiModes').innerHTML = '';
  for (const [m, label] of poiModes(kind)) {
    const b = document.createElement('button');
    b.className = `btn${m === poiMode ? ' on' : ''}`;
    b.textContent = label;
    b.onclick = () => ((poiMode = m), renderPoi());
    $('poiModes').appendChild(b);
  }
  const ul = $('poiList');
  ul.innerHTML = '<li class="muted">載入中…</li>';
  let items;
  try {
    items = await loadPoi(kind);
  } catch {
    ul.innerHTML = '<li class="muted">資料下載失敗，請確認網路後再試一次</li>';
    return;
  }
  const here = S.pos || (S.nav && S.active ? pointAtAlong(S.active.index, S.nav.along) : null);
  let list = [];
  let empty = '';
  if (poiMode === 'route' && S.nav && S.active) {
    list = alongRoute(items, S.active.index, S.nav.along, { maxOff: 500, max: 15 });
    empty = '前方路線 500 公尺內沒有加油站';
  } else {
    const center = poiMode === 'dest' ? S.dest : here;
    if (!center) {
      ul.innerHTML = '<li class="muted">還沒有定位，請稍候再試</li>';
      return;
    }
    list = nearby(items, center, { max: 15, radius: kind === 'parking' ? 2000 : 8000 });
    empty = kind === 'parking' ? '2 公里內沒有找到停車場' : '8 公里內沒有找到加油站';
  }
  ul.innerHTML = list.length ? '' : `<li class="muted">${empty}</li>`;
  poiLayer.clearLayers();
  list.forEach((it, i) => {
    const li = document.createElement('li');
    const dLabel = poiMode === 'route' ? `前方 ${fmtDist(it.dist)}` : fmtDist(it.dist);
    const acts = S.nav
      ? '<button class="btn primary" data-m="first">先去這裡</button><button class="btn" data-m="last">最後再去</button>'
      : '<button class="btn primary" data-m="go">導航到這裡</button>';
    li.innerHTML = `<div class="pn"><span>${i + 1}. ${esc(it.name)}</span><span class="pd">${dLabel}</span></div>${it.addr ? `<div class="pa">${esc(it.addr)}</div>` : ''}${
      it.tags.length ? `<div class="pt">${it.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''
    }<div class="pb">${acts}</div>`;
    li.querySelectorAll('button').forEach((b) => (b.onclick = () => pickPoi(it, b.dataset.m)));
    ul.appendChild(li);
    L.marker(ll(it.p), { icon: L.divIcon({ className: 'poi-icon', html: `${POI_INFO[kind].icon}<b>${i + 1}</b>`, iconSize: [26, 26] }) })
      .on('click', () => li.scrollIntoView({ behavior: 'smooth', block: 'center' }))
      .addTo(poiLayer);
  });
  if (list.length) map.fitBounds(L.latLngBounds(list.map((x) => ll(x.p))).pad(0.2), { maxZoom: 16 });
}
function pickPoi(it, mode) {
  closePoi();
  if (mode === 'go') {
    setDest(it.p, it.name);
    return;
  }
  if (S.stops.length >= MAX_DESTS - 1) {
    toast(`目的地最多 ${MAX_DESTS} 個，已經滿了`, 4000);
    return;
  }
  addStop(it.p, it.name, mode);
}
$('fuelBtn').onclick = () => openPoi('fuel');
$('parkBtn').onclick = () => openPoi('parking');
$('poiClose').onclick = closePoi;
$('poiPanel').addEventListener('click', (e) => e.target === $('poiPanel') && closePoi());

// ---------------------------------------------------------------- 底圖切換
function openBasemap() {
  const ul = $('mapList');
  ul.innerHTML = '';
  for (const [k, label] of BASEMAP_CHOICES) {
    const li = document.createElement('li');
    li.innerHTML = `<button class="btn${k === baseChoice ? ' on' : ''}">${k === baseChoice ? '✔ ' : ''}${label}</button>`;
    li.querySelector('button').onclick = () => {
      baseChoice = k;
      localStorage.setItem('f14-basemap', k);
      applyBasemap();
      $('mapPick').hidden = true;
    };
    ul.appendChild(li);
  }
  $('mapPick').hidden = false;
}
$('mapBtn').onclick = openBasemap;
$('mapClose').onclick = () => ($('mapPick').hidden = true);
// ⚙️ 路線與導航設定
$('setBtn').onclick = () => ($('setPanel').hidden = false);
$('setClose').onclick = () => ($('setPanel').hidden = true);
$('setPanel').addEventListener('click', (e) => e.target === $('setPanel') && ($('setPanel').hidden = true));
$('mapPick').addEventListener('click', (e) => e.target === $('mapPick') && ($('mapPick').hidden = true));
applyBasemap();
setInterval(applyBasemap, 60000);

// ---------------------------------------------------------------- 自動更新
// iPhone 主畫面的 App 切到背景再回來，常常只是叫回舊畫面、不會重新載入。
// 所以每次打開／切回 App 都去網站查版本，有新版而且沒在導航就自動重新載入；導航中就等結束再更新。
const swReg = 'serviceWorker' in navigator ? navigator.serviceWorker.register('sw.js').catch(() => null) : Promise.resolve(null);
let updatePending = false;
async function checkUpdate() {
  try {
    const txt = await (await fetch(`sw.js?t=${Date.now()}`, { cache: 'no-store' })).text();
    const live = (txt.match(/VERSION\s*=\s*'([^']+)'/) || [])[1];
    if (!live || live === APP_VERSION) return;
    updatePending = true;
    if (S.nav) return; // 導航中不打斷，結束後再更新
    // 防止一直重新載入：同一個新版本 2 分鐘內只自動重新載入一次
    const tried = JSON.parse(sessionStorage.getItem('f14-reload') || '{}');
    if (tried.v === live && Date.now() - tried.t < 120_000) return;
    sessionStorage.setItem('f14-reload', JSON.stringify({ v: live, t: Date.now() }));
    // 先讓新版整包下載完、啟用，再重新載入（否則重新載入還是舊版）
    const reg = await swReg;
    if (reg) {
      await reg.update().catch(() => {});
      const w = reg.installing || reg.waiting;
      if (w)
        await new Promise((res) => {
          const t = setTimeout(res, 20000);
          w.addEventListener('statechange', () => w.state === 'activated' && (clearTimeout(t), res()));
        });
    }
    location.reload();
  } catch {
    /* 沒網路：下次再查 */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  checkUpdate();
  startGeolocation(); // 回到前景：重新接上 GPS（iPhone 背景後舊的追蹤可能已失效）
});
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  checkUpdate();
  startGeolocation();
});
setInterval(checkUpdate, 10 * 60_000);
checkUpdate();
$('appVer').textContent = `版本 ${APP_VERSION}`;

// iPhone Safari 尚未加入主畫面時，提示安裝方式
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
if (isIOS && !standalone && !localStorage.getItem('f14-install-tip')) $('installTip').hidden = false;
$('installClose').onclick = () => {
  $('installTip').hidden = true;
  localStorage.setItem('f14-install-tip', '1');
};
// 警告與隧道面板放在上方資訊列的正下方（資訊列高度會隨天氣文字變動）
// --top-h：上方資訊列在螢幕上的實際高度（已含等比例縮放）
const setTopH = () => document.documentElement.style.setProperty('--top-h', `${Math.round($('top').getBoundingClientRect().bottom)}px`);
new ResizeObserver(() => requestAnimationFrame(setTopH)).observe($('top'));

// 手機轉向（直↔橫）：等版面排好後重新量地圖尺寸、捲回頂端；導航中把飛機放回畫面中央並恢復跟隨
/**
 * 螢幕尺寸：--ui = 短邊 ÷ 414，整個介面等比例縮放（iPhone 11 Pro Max = 1，iPhone SE 約 0.77，平板最多 1.3）；
 * 橫放（寬 > 高）時資訊改放左側欄
 */
function setLand() {
  const ui = Math.min(1.3, Math.max(0.72, Math.min(innerWidth, innerHeight) / 414));
  document.documentElement.style.setProperty('--ui', ui.toFixed(4));
  document.body.classList.toggle('land', innerWidth > innerHeight);
  requestAnimationFrame(setTopH);
}
/** 直立矮螢幕：左側按鈕會壓到下方面板 → 改橫排；還是放不下就在規劃畫面收起來 */
function fitSideButtons() {
  const b = document.body;
  b.classList.remove('side-row', 'side-none');
  if (S.nav || b.classList.contains('land') || b.classList.contains('navmax')) return;
  const sheet = $('sheet');
  if (!sheet || getComputedStyle(sheet).display === 'none') return;
  const limit = sheet.getBoundingClientRect().top - 6;
  const low = () => Math.max($('poiBtns').getBoundingClientRect().bottom, $('compass').getBoundingClientRect().bottom);
  if (low() <= limit) return;
  b.classList.add('side-row');
  if (low() <= limit) return;
  b.classList.remove('side-row');
  b.classList.add('side-none');
}
// 放到下一個畫面更新再調整（直接在 ResizeObserver 裡改版面會觸發瀏覽器的 loop 警告）
let fitQueued = false;
const queueFit = () => {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => {
    fitQueued = false;
    fitSideButtons();
  });
};
new ResizeObserver(queueFit).observe($('sheet'));
new ResizeObserver(queueFit).observe($('top'));
setLand();

function afterRotate() {
  setLand();
  fitSideButtons();
  window.scrollTo(0, 0);
  setTopH();
  map.invalidateSize({ pan: false });
  if (!S.nav) return;
  S.nav.follow = true;
  $('recenterBtn').hidden = true;
  if (!northUp && Number.isFinite(meHeading)) map.setBearing(-meHeading);
  followMe(meMarker.getLatLng(), map.getZoom(), false);
  drawMeArrow();
}
function onRotate() {
  for (const ms of [100, 400, 1000, 2000]) setTimeout(afterRotate, ms); // iPhone 轉向動畫期間尺寸會變好幾次
}
window.addEventListener('orientationchange', onRotate);
screen.orientation?.addEventListener?.('change', onRotate);
let lastW = innerWidth;
window.addEventListener('resize', () => {
  fitSideButtons();
  if (innerWidth === lastW) return; // 只有寬度變（轉向）才處理，鍵盤彈出不算
  lastW = innerWidth;
  setLand();
  onRotate();
});
loadStatus();
startGeolocation();
updateButtons();
window.__f14 = { S, map, drawRoutes, setJetSweep, drawNavWx, fitSideButtons }; // 除錯用
