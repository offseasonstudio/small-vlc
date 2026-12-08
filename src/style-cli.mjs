#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import sharp from 'sharp';
import { styleCheck } from './style-check.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'out/style-test');
const SRC = path.join(DIR, 'src-3_2.jpg');

const files = (await fs.readdir(DIR)).filter(f => /^out-.*\.(jpg|png|webp)$/.test(f)).sort();
if (!files.length) { console.log('nessun risultato in out/style-test'); process.exit(0); }

for (const f of files) {
  const r = await styleCheck(SRC, path.join(DIR, f));
  console.log(
    f.padEnd(28),
    'allineamento ' + (r.score * 100).toFixed(1) + '%',
    ' scorrimento ' + r.dx + ',' + r.dy + ' px(1k) = ' + r.shiftPx.toFixed(1) + ' px(2k)',
    ' vs caso ' + (r.chance * 100).toFixed(0) + '%  (x' + r.lift.toFixed(2) + ')'
  );
}

// striscia di confronto: stessa porzione, foto e tutti i risultati
const CROP = { left: 600, top: 500, width: 900, height: 700 };
const strip = [SRC, ...files.map(f => path.join(DIR, f))];
const tiles = [];
for (const p of strip) {
  const meta = await sharp(p).metadata();
  const k = meta.width / 2048;
  tiles.push(await sharp(p).extract({
    left: Math.round(CROP.left*k), top: Math.round(CROP.top*k),
    width: Math.round(CROP.width*k), height: Math.round(CROP.height*k),
  }).resize(900, 700, { fit: 'fill' }).toBuffer());
}
const W = 900, H = 700, cols = tiles.length;
await sharp({ create: { width: W*cols, height: H, channels: 3, background: { r:20,g:20,b:20 } } })
  .composite(tiles.map((input, i) => ({ input, left: i*W, top: 0 })))
  .jpeg({ quality: 90 })
  .toFile(path.join(DIR, 'confronto.jpg'));
console.log('\nordine:', ['FOTO', ...files].join('  |  '));
console.log(path.relative(ROOT, path.join(DIR, 'confronto.jpg')));
