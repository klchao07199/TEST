// 讀取警政署「測速執法設置點」開放資料（CSV 或 JSON），欄位名稱自動辨識
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseCameraDirection } from '../public/js/core/camera.js';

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
    out.push({ lon, lat, limit, dir: parseCameraDirection(dirText), dirText: dirText || '', text: addr, source });
  }
  return out;
}

/** 讀取 dir 內所有 .csv / .json 測速資料 */
export async function loadCameraFiles(dir) {
  const files = await readdir(dir).catch(() => []);
  const all = [];
  for (const f of files) {
    if (!/\.(csv|json)$/i.test(f)) continue;
    const text = await readFile(join(dir, f), 'utf8');
    let records;
    if (/\.json$/i.test(f)) {
      const j = JSON.parse(text.replace(/^﻿/, ''));
      records = Array.isArray(j) ? j : j.result?.records || j.records || j.data || [];
    } else records = parseCSV(text);
    all.push(...normalizeCameraRecords(records));
  }
  return all;
}
