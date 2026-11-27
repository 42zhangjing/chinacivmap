// PDF 文本抽取（pdfjs-dist 装在 raw/cities/tools，见 sources/cities.md）。按 y 聚合成行。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RAW } from './cities-util.mjs';

let pdfjs = null;
export async function pdfLines(file, { yTol = 2.5 } = {}) {
  if (!pdfjs) pdfjs = await import(pathToFileURL(path.join(RAW, 'tools/node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  const base = pathToFileURL(path.join(RAW, 'tools/node_modules/pdfjs-dist/')).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0, cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/' }).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    const items = tc.items.filter((it) => it.str && it.str.trim()).map((it) => ({ s: it.str.trim(), x: it.transform[4], y: it.transform[5] }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows = [];
    for (const it of items) {
      const r = rows.find((r) => Math.abs(r.y - it.y) <= yTol);
      if (r) r.items.push(it); else rows.push({ y: it.y, items: [it] });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) lines.push({ page: p, y: r.y, cells: r.items.sort((a, b) => a.x - b.x).map((i) => i.s), text: r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(' ') });
  }
  return lines;
}
