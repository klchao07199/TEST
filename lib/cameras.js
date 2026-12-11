// 讀取警政署「測速執法設置點」開放資料（CSV 或 JSON），欄位名稱自動辨識
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export { parseCSV, carSpeedLimit, normalizeCameraRecords } from '../public/js/core/speedcams.js';
import { parseCSV, normalizeCameraRecords } from '../public/js/core/speedcams.js';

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
