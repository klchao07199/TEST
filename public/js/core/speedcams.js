// 警政署「測速執法設置點」開放資料（CSV／JSON）→ 測速點；伺服器與手機共用
import { parseCameraDirection } from './camera.js';

/** 開放資料下載網址（CSV，約 1900 筆，含經緯度、拍攝方向、速限） */
export const MOI_CAMERA_CSV =
  'https://opdadm.moi.gov.tw/api/v1/no-auth/resource/api/dataset/EA5E6FCD-B82D-43B7-A5CF-E9893253187E/resource/63C8A4CE-6A7D-49F8-8D3F-CE4F791941C6/download';

export function parseCSV(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur);
      cur = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

const pick = (o, re) => {
  const k = Object.keys(o).find((key) => re.test(key));
  return k === undefined ? undefined : o[k];
};

/**
 * 速限欄位 → 汽車（小型車）速限。
 * 「110」→110；「小型車110/大型車90」→110；「大型車90 小客車100」→100；機車、大型車的速限不採用
 */
export function carSpeedLimit(raw) {
  const s = String(raw ?? '').replace(/\s/g, '');
  if (!s) return null;
  const car = s.match(/(?:小型車|小客車|小車|汽車)[^\d]{0,3}(\d{2,3})/);
  if (car) return Number(car[1]);
  // 沒有標車種：取第一個不是「大型車／大客車／大貨車／機車」後面的數字
  const re = /(\d{2,3})/g;
  let m;
  while ((m = re.exec(s))) {
    const before = s.slice(Math.max(0, m.index - 4), m.index);
    if (!/大型|大客|大貨|聯結|機車|重機/.test(before)) return Number(m[1]);
  }
  return null;
}

export function normalizeCameraRecords(records, source = 'gov') {
  const out = [];
  for (const r of records) {
    const lon = Number(pick(r, /^(經度|longitude|lon|lng|x)$/i));
    const lat = Number(pick(r, /^(緯度|latitude|lat|y)$/i));
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !lon || !lat) continue;
    const limitRaw = pick(r, /(速限|limit|speedlimit)/i);
    const limit = carSpeedLimit(limitRaw);
    const dirText = pick(r, /(方向|direct|direction)/i) ?? null;
    const addr = pick(r, /(地址|設置地點|address|location)/i) || '';
    const all = `${addr} ${dirText || ''}`;
    // 種類：區間測速（量平均車速）／固定測速；另外標註是否兼拍闖紅燈
    const kind = /區間/.test(all) ? 'average' : 'fixed';
    const red = /闖紅燈/.test(all);
    // 區間長度：從「1.7K至0.7K」這類文字推算
    const km = all.match(/(\d+(?:\.\d+)?)\s*(?:k|K|公里)?\s*(?:\+\s*(\d+)\s*m?)?\s*(?:至|到|~|－|-)\s*(\d+(?:\.\d+)?)\s*(?:k|K|公里)\s*(?:\+\s*(\d+)\s*m?)?/);
    const len = km ? Math.round(Math.abs(Number(km[1]) * 1000 + Number(km[2] || 0) - (Number(km[3]) * 1000 + Number(km[4] || 0)))) : 0;
    const length = len >= 200 && len <= 20000 ? len : null; // 太短或太長多半是解析錯誤
    out.push({ lon, lat, limit, dir: parseCameraDirection(dirText), dirText: dirText || '', text: addr, source, kind, red, length });
  }
  return out;
}

