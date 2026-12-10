// 歷史路況：每分鐘記錄各偵測器車速，累積「同星期、同時段（30 分鐘）」平均車速。
// 用來預測 45 分鐘以後才會到達的路段（例如週日傍晚國 1 北上湖口）。
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { taipeiSlot } from '../public/js/core/predict.js';

const SLOTS = 7 * 48;

export class HistoryStore {
  constructor(file) {
    this.file = file;
    this.data = new Map(); // key -> { s: Float32Array(SLOTS), n: Uint16Array(SLOTS) }
    this.dirty = false;
  }

  async load() {
    try {
      const j = JSON.parse(await readFile(this.file, 'utf8'));
      for (const [k, v] of Object.entries(j.links || {})) {
        this.data.set(k, { s: Float32Array.from(v.s), n: Uint16Array.from(v.n) });
      }
    } catch {
      /* 第一次啟動沒有檔案 */
    }
    return this;
  }

  async save() {
    if (!this.dirty) return;
    const links = {};
    for (const [k, v] of this.data) links[k] = { s: Array.from(v.s, (x) => Math.round(x)), n: Array.from(v.n) };
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, slotMinutes: 30, links }));
    await rename(tmp, this.file);
    this.dirty = false;
  }

  static key(vdId, linkIdx) {
    return `${vdId}#${linkIdx}`;
  }

  /** 記錄一筆（指數移動平均，最多以 20 筆為權重，讓規律改變時能跟上） */
  record(key, speed, ms = Date.now()) {
    if (!(speed > 0 && speed < 160)) return;
    const { dow, slot } = taipeiSlot(ms);
    const i = dow * 48 + slot;
    let v = this.data.get(key);
    if (!v) {
      v = { s: new Float32Array(SLOTS), n: new Uint16Array(SLOTS) };
      this.data.set(key, v);
    }
    const n = Math.min(v.n[i] + 1, 20);
    v.s[i] = v.n[i] ? v.s[i] + (speed - v.s[i]) / n : speed;
    if (v.n[i] < 65535) v.n[i]++;
    this.dirty = true;
  }

  /** 從 ms 起往後 count 個時段的歷史平均（樣本少於 minSamples 回傳 null） */
  ahead(key, ms = Date.now(), count = 6, minSamples = 3) {
    const v = this.data.get(key);
    if (!v) return null;
    const { dow, slot } = taipeiSlot(ms);
    const start = dow * 48 + slot;
    const out = [];
    for (let k = 0; k < count; k++) {
      const i = (start + k) % SLOTS;
      out.push(v.n[i] >= minSamples ? Math.round(v.s[i]) : null);
    }
    return out.some((x) => x !== null) ? out : null;
  }

  get size() {
    return this.data.size;
  }
}

/** 路段平均：同一偵測器方向的各車道平均 */
export function linkAvg(lanes) {
  const v = (lanes || []).map((l) => l.speed).filter((s) => s > 0);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
