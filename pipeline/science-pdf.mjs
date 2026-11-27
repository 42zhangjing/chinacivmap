// PDF 文本抽取（pdfjs-dist 装在 raw/science/tools，见 sources/science.md）
// 返回每页的“行”：按 y 坐标聚合文本项，行内按 x 排序。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RAW } from './science-util.mjs';

let pdfjs = null;
async function lib() {
  if (!pdfjs) pdfjs = await import(pathToFileURL(path.join(RAW, 'tools/node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  return pdfjs;
}
export async function pdfLines(file, { yTol = 2.5 } = {}) {
  const { getDocument } = await lib();
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await getDocument({ data, verbosity: 0, cMapUrl: pathToFileURL(path.join(RAW, 'tools/node_modules/pdfjs-dist/cmaps/')).href + '/', cMapPacked: true, standardFontDataUrl: pathToFileURL(path.join(RAW, 'tools/node_modules/pdfjs-dist/standard_fonts/')).href + '/' }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    const items = tc.items.filter((it) => it.str && it.str.trim()).map((it) => ({ s: it.str.trim(), x: it.transform[4], y: it.transform[5] }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const L = lines.find((l) => Math.abs(l.y - it.y) <= yTol);
      if (L) L.items.push(it); else lines.push({ y: it.y, items: [it] });
    }
    for (const l of lines) l.items.sort((a, b) => a.x - b.x);
    pages.push(lines.map((l) => l.items.map((i) => i.s)));
  }
  return pages;
}
