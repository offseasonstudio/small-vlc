/**
 * stitch.mjs — mettere insieme tile illustrati senza che si veda la giunta.
 *
 * Due problemi distinti, in quest'ordine:
 *
 * 1. NORMALIZZAZIONE DEL COLORE. Due tile generati separatamente escono con
 *    tonalita' diverse (misurato: 43,5/255 di differenza media nella zona di
 *    sovrapposizione, contro 9,9 fra le foto di partenza, e quasi tutto era
 *    tono, non geometria). Nessun taglio puo' nascondere uno stacco di palette,
 *    quindi il colore va allineato PRIMA. Trasferimento alla Reinhard in Lab:
 *    media e deviazione standard di ogni canale portate su un bersaglio comune.
 *
 * 2. TAGLIO SUL MINIMO DISACCORDO. Nella striscia di sovrapposizione si cerca
 *    il percorso che attraversa l'immagine passando dove i due disegni si
 *    somigliano di piu'. Programmazione dinamica. Una dissolvenza incrociata
 *    larga, invece, sdoppierebbe ogni dettaglio: e' il motivo per cui si taglia
 *    e non si sfuma.
 */
import sharp from 'sharp';

/* ---------- colore: sRGB <-> Lab (D65) ---------- */

const f1 = (t) => (t > 0.008856451679 ? Math.cbrt(t) : t * 7.787037037 + 0.137931034);
const f1i = (t) => { const t3 = t*t*t; return t3 > 0.008856451679 ? t3 : (t - 0.137931034) / 7.787037037; };
const toLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const toSrgb = (c) => {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
};
const Xn = 0.95047, Yn = 1.0, Zn = 1.08883;

function rgb2lab(r, g, b, out) {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const x = (0.4124564*R + 0.3575761*G + 0.1804375*B) / Xn;
  const y = (0.2126729*R + 0.7151522*G + 0.0721750*B) / Yn;
  const z = (0.0193339*R + 0.1191920*G + 0.9503041*B) / Zn;
  const fx = f1(x), fy = f1(y), fz = f1(z);
  out[0] = 116*fy - 16; out[1] = 500*(fx - fy); out[2] = 200*(fy - fz);
}

function lab2rgb(L, a, bb, out) {
  const fy = (L + 16) / 116, fx = fy + a/500, fz = fy - bb/200;
  const x = f1i(fx)*Xn, y = f1i(fy)*Yn, z = f1i(fz)*Zn;
  const R =  3.2404542*x - 1.5371385*y - 0.4985314*z;
  const G = -0.9692660*x + 1.8760108*y + 0.0415560*z;
  const B =  0.0556434*x - 0.2040259*y + 1.0572252*z;
  out[0] = toSrgb(R); out[1] = toSrgb(G); out[2] = toSrgb(B);
}

/** media e deviazione standard dei canali Lab, campionando per velocita' */
export function labStats(rgb, step = 7) {
  const lab = [0,0,0];
  let n = 0; const s = [0,0,0], s2 = [0,0,0];
  for (let i = 0; i < rgb.length; i += 3 * step) {
    rgb2lab(rgb[i], rgb[i+1], rgb[i+2], lab);
    for (let k = 0; k < 3; k++) { s[k] += lab[k]; s2[k] += lab[k]*lab[k]; }
    n++;
  }
  const mean = s.map(v => v / n);
  const std  = s2.map((v, k) => Math.sqrt(Math.max(1e-6, v / n - mean[k]*mean[k])));
  return { mean, std, n };
}

/** porta rgb dalle statistiche `from` a quelle `to`, in Lab */
export function applyLabTransfer(rgb, from, to) {
  const lab = [0,0,0], out = [0,0,0];
  const g = [0,1,2].map(k => to.std[k] / from.std[k]);
  for (let i = 0; i < rgb.length; i += 3) {
    rgb2lab(rgb[i], rgb[i+1], rgb[i+2], lab);
    lab2rgb(
      (lab[0] - from.mean[0]) * g[0] + to.mean[0],
      (lab[1] - from.mean[1]) * g[1] + to.mean[1],
      (lab[2] - from.mean[2]) * g[2] + to.mean[2],
      out);
    rgb[i] = out[0]; rgb[i+1] = out[1]; rgb[i+2] = out[2];
  }
}

/** bersaglio comune: media delle statistiche di tutti i tile */
export function commonTarget(statsList) {
  const mean = [0,0,0], std = [0,0,0];
  for (const s of statsList) for (let k = 0; k < 3; k++) { mean[k] += s.mean[k]; std[k] += s.std[k]; }
  return { mean: mean.map(v => v/statsList.length), std: std.map(v => v/statsList.length) };
}

/* ---------- taglio ---------- */

/**
 * Percorso verticale di minimo disaccordo attraverso la striscia di
 * sovrapposizione. a e b sono RGB raw della stessa striscia (w x h).
 * Ritorna, per ogni riga, la colonna in cui passare da a a b.
 */
export function seamPath(a, b, w, h) {
  const cost = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const d = Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2]);
      // il bordo della striscia e' meno affidabile: scoraggia il percorso
      const edge = 1 + 3 * Math.max(0, 1 - Math.min(x, w-1-x) / 12);
      cost[y*w + x] = d * edge;
    }
  }
  const acc = new Float32Array(w * h);
  const back = new Int32Array(w * h);
  for (let x = 0; x < w; x++) acc[x] = cost[x];
  for (let y = 1; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let bestX = x, best = acc[(y-1)*w + x];
      if (x > 0   && acc[(y-1)*w + x-1] < best) { best = acc[(y-1)*w + x-1]; bestX = x-1; }
      if (x < w-1 && acc[(y-1)*w + x+1] < best) { best = acc[(y-1)*w + x+1]; bestX = x+1; }
      acc[y*w + x] = cost[y*w + x] + best;
      back[y*w + x] = bestX;
    }
  }
  let x = 0; for (let k = 1; k < w; k++) if (acc[(h-1)*w + k] < acc[(h-1)*w + x]) x = k;
  const path = new Int32Array(h);
  for (let y = h - 1; y >= 0; y--) { path[y] = x; x = back[y*w + x]; }
  return path;
}

/** quanto, in media, i due disegni disaccordano lungo il percorso scelto */
export function seamDisagreement(a, b, w, path) {
  let s = 0;
  for (let y = 0; y < path.length; y++) {
    const i = (y * w + path[y]) * 3;
    s += (Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2])) / 3;
  }
  return s / path.length;
}

export async function rawRGB(file, size) {
  return sharp(file).resize(size, size, { fit: 'fill', kernel: 'lanczos3' }).removeAlpha().raw().toBuffer();
}
