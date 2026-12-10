// 輕量 XML 解析（不需安裝套件），專供交通部 MOTC 2.0 標準資料使用。
// 規則：
//   - 子元素標籤都相同、且（數量 > 1 或父元素名稱為「子元素名稱 + s」）→ 轉成陣列
//   - 純數字文字 → Number（ID 類欄位保留字串）
//   - 屬性忽略（MOTC 標準資料不使用屬性承載內容）

const KEEP_STRING = /(ID|Id|Code|Name|Mile|Time|URL|Url|Direction)$/;
const NUMERIC_ID = new Set(["LaneID", "LaneType", "VehicleType", "TravelTime"]);

function decode(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

function convertText(tag, text) {
  const t = decode(text).trim();
  if ((NUMERIC_ID.has(tag) || !KEEP_STRING.test(tag)) && /^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

/** 解析 XML 字串，回傳 { 根元素名稱: 內容 } */
export function parseXML(xml) {
  xml = xml.replace(/^﻿/, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const re = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  const root = { tag: '#root', children: [], text: '' };
  const stack = [root];
  let m;
  while ((m = re.exec(xml))) {
    const [, close, rawTag, , selfClose, text] = m;
    const top = stack[stack.length - 1];
    if (text !== undefined) {
      top.text += text;
      continue;
    }
    const tag = rawTag.includes(':') ? rawTag.split(':').pop() : rawTag;
    if (close) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const node = { tag, children: [], text: '' };
    top.children.push(node);
    if (!selfClose) stack.push(node);
  }
  const first = root.children[0];
  return first ? { [first.tag]: toValue(first) } : {};
}

function toValue(node) {
  if (!node.children.length) return convertText(node.tag, node.text);
  const tags = node.children.map((c) => c.tag);
  const same = tags.every((t) => t === tags[0]);
  const plural = node.tag === `${tags[0]}s`; // VDs→VD、Lanes→Lane、ETagPairLives→ETagPairLive
  if (same && (tags.length > 1 || plural)) return node.children.map(toValue);
  const obj = {};
  for (const c of node.children) {
    const v = toValue(c);
    if (c.tag in obj) {
      if (!Array.isArray(obj[c.tag]) || !obj[`__multi_${c.tag}`]) {
        obj[c.tag] = [obj[c.tag]];
        Object.defineProperty(obj, `__multi_${c.tag}`, { value: true, enumerable: false });
      }
      obj[c.tag].push(v);
    } else obj[c.tag] = v;
  }
  return obj;
}

/** 取根元素內容（例如 VDLiveList 的內容） */
export function rootContent(parsed) {
  const k = Object.keys(parsed)[0];
  return k ? parsed[k] : {};
}
