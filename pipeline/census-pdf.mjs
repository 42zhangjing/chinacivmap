// census 领域：PDF 公报文本抽取（pdfjs-dist 装在 raw/census/tools）。按行重建文本（同一 y 坐标的文字拼成一行）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../lib/grid.mjs';

const lib = pathToFileURL(path.join(ROOT, 'raw/census/tools/node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
export async function pdfLines(file) {
  const pdfjs = await import(lib);
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, disableFontFace: true, verbosity: 0,
    cMapUrl: path.join(ROOT, 'raw/census/tools/node_modules/pdfjs-dist/cmaps/') + '/', cMapPacked: true }).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const rows = new Map();
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 3) * 3;
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push([it.transform[4], it.str]);
    }
    [...rows.entries()].sort((a, b) => b[0] - a[0]).forEach(([, items]) => {
      items.sort((a, b) => a[0] - b[0]);
      lines.push(items.map((x) => x[1].trim()).join(' ').replace(/\s+/g, ' ').trim());
    });
  }
  return lines;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const lines = await pdfLines(process.argv[2]);
  console.log(lines.join('\n'));
}
