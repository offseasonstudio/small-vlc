#!/usr/bin/env node
import path from 'node:path';
import url from 'node:url';
import sharp from 'sharp';
import { labStats, applyLabTransfer, commonTarget, seamPath, seamDisagreement, rawRGB } from './stitch.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const DIR  = path.join(ROOT, 'out/style-test');
const S = 2880;          // un tile in pixel di mappa
const OVER = 192;        // sovrapposizione, in pixel di mappa
const FEATHER = 14;      // la sfumatura stretta di Small SF
const W = S * 2 - OVER, H = S;

const A = await rawRGB(path.join(DIR, 'out-1-nanobanana21.png'), S);
const B = await rawRGB(path.join(DIR, 'out-4_2-nanobanana21.png'), S);

// ---- 1. colore ----
const sa = labStats(A), sb = labStats(B);
const target = commonTarget([sa, sb]);
console.log('prima  A  L', sa.mean[0].toFixed(1), 'a', sa.mean[1].toFixed(1), 'b', sa.mean[2].toFixed(1));
console.log('prima  B  L', sb.mean[0].toFixed(1), 'a', sb.mean[1].toFixed(1), 'b', sb.mean[2].toFixed(1));
const A0 = Buffer.from(A), B0 = Buffer.from(B);          // copie non corrette, per il confronto
applyLabTransfer(A, sa, target);
applyLabTransfer(B, sb, target);
console.log('dopo   entrambi su L', target.mean[0].toFixed(1), 'a', target.mean[1].toFixed(1), 'b', target.mean[2].toFixed(1));

// ---- strisce di sovrapposizione ----
function strip(buf, x0) {
  const out = Buffer.alloc(OVER * H * 3);
  for (let y = 0; y < H; y++)
    buf.copy(out, y*OVER*3, (y*S + x0)*3, (y*S + x0 + OVER)*3);
  return out;
}
const aS = strip(A, S - OVER), bS = strip(B, 0);
const aS0 = strip(A0, S - OVER), bS0 = strip(B0, 0);

const mad = (x, y) => { let s=0; for (let i=0;i<x.length;i++) s+=Math.abs(x[i]-y[i]); return s/x.length; };
console.log('\ndisaccordo nella sovrapposizione:');
console.log('  senza correzione colore', mad(aS0, bS0).toFixed(1), '/255');
console.log('  con  correzione colore ', mad(aS, bS).toFixed(1), '/255');

// ---- 2. taglio ----
const pathSeam = seamPath(aS, bS, OVER, H);
console.log('  lungo il taglio scelto ', seamDisagreement(aS, bS, OVER, pathSeam).toFixed(1), '/255');
let mn = OVER, mx = 0; for (const v of pathSeam) { if (v<mn) mn=v; if (v>mx) mx=v; }
console.log('  il taglio serpeggia fra le colonne', mn, 'e', mx, 'della striscia');

// ---- 3. composizione ----
function compose(a, b, seam) {
  const out = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    const rowOut = y * W * 3;
    a.copy(out, rowOut, y*S*3, (y*S + S - OVER)*3);                       // A, fino alla sovrapposizione
    b.copy(out, rowOut + (S)*3, (y*S + OVER)*3, (y*S + S)*3);             // B, dopo la sovrapposizione
    for (let k = 0; k < OVER; k++) {                                      // la striscia
      const t = seam ? Math.max(0, Math.min(1, (k - (seam[y] - FEATHER/2)) / FEATHER)) : (k < OVER/2 ? 0 : 1);
      const ia = (y*S + S - OVER + k)*3, ib = (y*S + k)*3, io = rowOut + (S - OVER + k)*3;
      for (let c = 0; c < 3; c++) out[io+c] = Math.round(a[ia+c]*(1-t) + b[ib+c]*t);
    }
  }
  return out;
}

const good = compose(A, B, pathSeam);
const naive = compose(A0, B0, null);     // giunta netta a meta', senza correzione: il confronto

const save = (buf, name) => sharp(buf, { raw: { width: W, height: H, channels: 3 } })
  .jpeg({ quality: 92 }).toFile(path.join(DIR, name));
await save(good, 'cucito.jpg');
await save(naive, 'cucito-ingenuo.jpg');

// ritaglio sulla giunta, per guardarla da vicino
const cut = { left: S - OVER - 400, top: 900, width: 1000, height: 700 };
for (const [buf, n] of [[good, 'giunta-buona.jpg'], [naive, 'giunta-ingenua.jpg']])
  await sharp(buf, { raw: { width: W, height: H, channels: 3 } }).extract(cut).jpeg({ quality: 94 }).toFile(path.join(DIR, n));

console.log('\n' + W + ' x ' + H + ' px  ->  out/style-test/cucito.jpg');
