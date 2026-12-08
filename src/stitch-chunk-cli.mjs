#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import sharp from 'sharp';
import { stitchChunk } from './stitch-chunk.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i === -1 ? d : argv[i + 1]; };

const chunk = flag('chunk', 'ciutat-vella');
const pass  = flag('pass', 'illustrated');
const outDir = path.join(ROOT, 'out', chunk);
const dest   = path.join(ROOT, 'out', flag('viewer', `viewer-${pass}`));

let last = '';
const t0 = Date.now();
const onStep = (m, inline) => {
  const s = `  [${((Date.now()-t0)/1000).toFixed(0).padStart(4)}s] ${m}`;
  if (inline) { process.stdout.write('\r' + s.padEnd(76)); last = s; }
  else { if (last) { process.stdout.write('\n'); last=''; } console.log(s); }
};

const r = await stitchChunk(outDir, { pass, mapPx: Number(flag('mapPx', 2880)), onStep });
if (last) process.stdout.write('\n');
onStep(`composizione ${r.W} x ${r.H} px da ${r.composite.length} tile`);

await fs.mkdir(dest, { recursive: true });
// i tile dell'ultima colonna e dell'ultima riga sbordano oltre il frame.
// Si compone sul rettangolo che li contiene tutti e poi si ritaglia al frame,
// cosi' le coordinate della mappa restano quelle di geo.mjs. Due passaggi
// separati: sharp applica extract PRIMA di composite nella stessa catena, e
// comporre una volta sola invece di clonare evita di rifare tutto due volte.
const BW = Math.max(r.W, ...r.composite.map(c => c.left + r.tilePx));
const BH = Math.max(r.H, ...r.composite.map(c => c.top  + r.tilePx));
if (BW !== r.W || BH !== r.H) onStep(`i tile coprono ${BW} x ${BH}, ritaglio a ${r.W} x ${r.H}`);

const whole = path.join(r.tmp, 'intera.jpg');
await sharp({
  create: { width: BW, height: BH, channels: 3, background: { r: 18, g: 16, b: 14 } },
  limitInputPixels: false,
}).composite(r.composite).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toFile(whole);
onStep('composizione scritta');

const src = () => sharp(whole, { limitInputPixels: false }).extract({ left: 0, top: 0, width: r.W, height: r.H });
await src().resize(Math.round(r.W/8)).jpeg({ quality: 88 }).toFile(path.join(dest, 'anteprima.jpg'));
onStep('anteprima scritta');
await src().jpeg({ quality: 86 }).tile({ size: 256, overlap: 1, layout: 'dz' }).toFile(path.join(dest, 'mappa'));
onStep('piramide scritta');

await fs.rm(r.tmp, { recursive: true, force: true });
const levels = (await fs.readdir(path.join(dest, 'mappa_files'))).filter(d => /^\d+$/.test(d)).length;
let n = 0;
for (const d of await fs.readdir(path.join(dest, 'mappa_files')))
  if (/^\d+$/.test(d)) n += (await fs.readdir(path.join(dest, 'mappa_files', d))).length;
onStep(`${levels} livelli, ${n} tile  ->  out/${path.basename(dest)}/`);
