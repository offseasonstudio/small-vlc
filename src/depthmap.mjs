/**
 * depthmap.mjs — la profondita' della citta', su griglia di pixel di mappa.
 *
 * A cosa serve: a sapere cosa sta davanti a cosa. La vista e' inclinata a 45
 * gradi, quindi un palazzo nasconde una striscia di strada larga quanto e'
 * alto -- piu' dei vicoli di Ciutat Vella. Un veicolo in quella strada e'
 * geometricamente al suo posto e visivamente sbagliato: si vede attraverso il
 * palazzo. E' il dettaglio che separa una mappa viva da una mappa con dei
 * bollini sopra.
 *
 * Il rimedio e' il confronto che fa anche Small SF: il render ha scritto, per
 * ogni pixel, la distanza dalla camera della prima superficie incontrata. Se
 * la profondita' del veicolo e' maggiore di quella, davanti a lui c'e'
 * qualcosa, e va dissolto.
 *
 * Qui si ricampiona il passaggio depth dalla griglia dei tile (2048 px per
 * 2880 px di mappa) a una griglia regolare di pixel di mappa, cosi' il
 * browser fa una lettura sola invece di sapere dove stanno i tile.
 */

import path from 'node:path';
import sharp from 'sharp';

export async function buildDepth(manifest, chunkDir, { stepPx = 12, onStep = () => {} } = {}) {
  const enc = manifest.encoding.depth;
  const W = manifest.frame.W, H = manifest.frame.H;
  const cols = Math.ceil(W / stepPx), rows = Math.ceil(H / stepPx);
  const out = new Float32Array(cols * rows).fill(NaN);
  onStep(`griglia profondita' ${cols} x ${rows}, un campione ogni ${stepPx} px di mappa`);

  let letti = 0;
  for (const t of manifest.tiles) {
    let img;
    try { img = await sharp(path.join(chunkDir, 'depth', `${t.id}.png`)).raw().toBuffer({ resolveWithObject: true }); }
    catch { continue; }
    const { data, info } = img;
    const r = t.rect;
    const sx = info.width / r.w, sy = info.height / r.h;

    const gx0 = Math.ceil(r.x / stepPx), gx1 = Math.floor((r.x + r.w - 1) / stepPx);
    const gy0 = Math.ceil(r.y / stepPx), gy1 = Math.floor((r.y + r.h - 1) / stepPx);
    for (let gy = Math.max(0, gy0); gy <= Math.min(rows - 1, gy1); gy++) {
      const py = Math.floor((gy * stepPx - r.y) * sy);
      if (py < 0 || py >= info.height) continue;
      for (let gx = Math.max(0, gx0); gx <= Math.min(cols - 1, gx1); gx++) {
        const px = Math.floor((gx * stepPx - r.x) * sx);
        if (px < 0 || px >= info.width) continue;
        const i = (py * info.width + px) * info.channels;
        const d = ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) / enc.unitsPerMeter - enc.offsetMeters;
        if (d < -16000 || d > 16000) continue;
        const k = gy * cols + gx;
        // i tile si sovrappongono di 192 px: tiene la superficie PIU VICINA,
        // che e' quella che occlude davvero
        if (!Number.isFinite(out[k]) || d < out[k]) out[k] = d;
      }
    }
    letti++;
  }
  onStep(`letti ${letti}/${manifest.tiles.length} tile depth`);

  let lo = Infinity, hi = -Infinity, vuote = 0;
  for (const v of out) {
    if (!Number.isFinite(v)) { vuote++; continue; }
    if (v < lo) lo = v; if (v > hi) hi = v;
  }
  onStep(`profondita' da ${lo.toFixed(0)} a ${hi.toFixed(0)} m, celle senza dato ${vuote}/${out.length}`);
  return { cols, rows, stepPx, depth: out, min: lo, max: hi };
}

/** Uint16 in decimetri sopra una base. 0 = nessun dato. */
export function packDepth(d) {
  const base = Math.floor(d.min) - 1;
  const buf = new Uint16Array(d.cols * d.rows);
  for (let i = 0; i < buf.length; i++) {
    const v = d.depth[i];
    buf[i] = Number.isFinite(v) ? Math.max(1, Math.min(65535, Math.round((v - base) * 10))) : 0;
  }
  return {
    bytes: Buffer.from(buf.buffer),
    meta: { cols: d.cols, rows: d.rows, stepPx: d.stepPx, baseM: base, unitsPerMeter: 10 },
  };
}
