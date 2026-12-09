/**
 * ground.mjs — dal passaggio height alla quota del SUOLO.
 *
 * Il render nadir e' una superficie, non un terreno: visto dall'alto, un
 * isolato di Ciutat Vella e' un altopiano di tetti a 80-100 m, e la strada
 * si vede solo nelle fessure. Un bus messo alla quota della superficie
 * cammina sui tetti.
 *
 * Il mestiere di questo file e' estrarre il terreno dalla superficie, con
 * due passaggi che in fotogrammetria sono il pane quotidiano:
 *
 *   1. percentile basso per cella: in una cella di qualche metro, se un pezzo
 *      di strada o di cortile e' visibile, sta in fondo alla distribuzione.
 *      La mediana darebbe il tetto, il minimo darebbe il rumore: il 5%
 *      sta dove serve.
 *   2. diffusione dalle celle aperte: dove il suolo non si vede affatto, in
 *      mezzo a un isolato compatto, si interpola da quelle che lo vedono.
 *
 * Il primo tentativo usava un minimo morfologico su un intorno largo. Misurato
 * contro il passaggio depth, erodeva il suolo di ~3,7 m: il minimo di un
 * intorno di 48 m non e' il suolo di quel punto, e' il punto piu' basso li'
 * attorno. Distinguere dove il suolo si vede e interpolare il resto costa
 * uguale e non ha quel bias.
 *
 * Funziona perche' Ciutat Vella e' piatta. Su un terreno con salti veri -- un
 * cavalcavia, la scarpata verso il porto -- l'interpolazione appiattisce, e
 * la risposta giusta non e' aggiustare questo file ma prendere il MDT02 del
 * PNOA-LiDAR, che e' gia' un modello di terreno, in CC BY 4.0.
 */

import path from 'node:path';
import sharp from 'sharp';

const decode = (r, g, b, enc) =>
  ((r << 16) | (g << 8) | b) / enc.unitsPerMeter - enc.offsetMeters;

/** quantile su un array NON ordinato; ordina una copia. */
function quantile(arr, p) {
  if (!arr.length) return null;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
}

/**
 * Costruisce la griglia del suolo.
 *
 * manifest: il manifest del chunk (serve nadir + encoding)
 * outDir:   cartella del chunk, dove stanno height/*.png
 * stepM:    passo della griglia in metri. 8 m basta per un centro piatto.
 * percentile: quantile per cella (0.05 = il 5% piu' basso)
 * openRadius: raggio in CELLE del minimo morfologico
 */
export async function buildGround(manifest, outDir, {
  stepM = 8,
  percentile = 0.05,
  flatToleranceM = 2,
  openFraction = 0.25,
  lowRadius = 8,
  lowToleranceM = 2.5,
  smoothRadius = 2,
  onStep = () => {},
} = {}) {
  const nad = manifest.nadir;
  const enc = manifest.encoding.height;
  const { eLo, nHi } = nad.origin;
  const eHi = eLo + nad.cols * nad.metersPerTile;
  const nLo = nHi - nad.rows * nad.metersPerTile;

  const cols = Math.ceil((eHi - eLo) / stepM);
  const rows = Math.ceil((nHi - nLo) / stepM);

  // raccoglitori: un array di campioni per cella, riempito tile per tile
  const buckets = new Array(cols * rows);
  onStep(`griglia ${cols} x ${rows} celle da ${stepM} m`);

  let letti = 0;
  for (const t of nad.tiles) {
    const file = path.join(outDir, 'height', `${t.id}.png`);
    let raw;
    try {
      raw = await sharp(file).raw().toBuffer({ resolveWithObject: true });
    } catch {
      continue; // tile mancante: le celle restano vuote e le riempie il passaggio 2
    }
    const { data, info } = raw;
    const ch = info.channels;
    const W = info.width, H = info.height;
    const mppT = nad.metersPerTile / W;

    for (let py = 0; py < H; py += 2) {
      // nord decresce scendendo nell'immagine
      const north = t.north[1] - (py + 0.5) * mppT;
      const gy = Math.floor((nHi - north) / stepM);
      if (gy < 0 || gy >= rows) continue;
      const rowBase = py * W * ch;
      for (let px = 0; px < W; px += 2) {
        const i = rowBase + px * ch;
        const h = decode(data[i], data[i + 1], data[i + 2], enc);
        if (h < -1000 || h > 1000) continue;  // cielo o mesh assente
        const east = t.east[0] + (px + 0.5) * mppT;
        const gx = Math.floor((east - eLo) / stepM);
        if (gx < 0 || gx >= cols) continue;
        const k = gy * cols + gx;
        (buckets[k] ??= []).push(h);
      }
    }
    letti++;
  }
  onStep(`letti ${letti}/${nad.tiles.length} tile nadir`);

  // --- passaggio 1: per ogni cella, il candidato suolo e se fidarsene ---
  //
  // Il filtro di minimo cieco erode: prende il punto piu' basso di un intorno
  // largo e lo spalma, cosi' il suolo esce qualche metro troppo in basso.
  // Meglio distinguere le celle in cui il suolo si VEDE da quelle in cui non
  // si vede, e riempire solo le seconde.
  //
  // Una cella "aperta" -- strada larga, piazza, cortile, parco -- ha molti
  // campioni vicini al suo minimo, perche' e' quasi tutta terreno. Una cella
  // di tetto ha solo una coda sottile in basso, dove sbuca un pezzo di vicolo
  // o il rumore della mesh. La frazione di campioni vicini al minimo separa
  // le due cose senza bisogno di sapere dove sono gli edifici.
  const q = new Float32Array(cols * rows).fill(NaN);
  const minCella = new Float32Array(cols * rows).fill(NaN);
  const piatta = new Uint8Array(cols * rows);
  for (let k = 0; k < q.length; k++) {
    const b = buckets[k];
    buckets[k] = null; // libera subito: 93k array vivi insieme sono troppi
    if (!b || b.length < 8) continue;
    let min = Infinity;
    for (const v of b) if (v < min) min = v;
    let bassi = 0;
    for (const v of b) if (v - min <= flatToleranceM) bassi++;
    q[k] = quantile(b, percentile);
    minCella[k] = min;
    if (bassi / b.length >= openFraction) piatta[k] = 1;
  }

  // La planarita' da sola non basta: un tetto piano e' piatto quanto una
  // piazza. Serve la seconda meta' della definizione -- il suolo e' anche la
  // superficie piu' bassa li' attorno. Il minimo dell'intorno NON diventa il
  // valore della cella (sarebbe di nuovo erosione): fa solo da esame.
  const minIntorno = neighbourhood(minCella, cols, rows, lowRadius, (a, v) => Math.min(a, v), Infinity);
  const fidata = new Uint8Array(cols * rows);
  let aperte = 0;
  for (let k = 0; k < q.length; k++) {
    if (!piatta[k] || !Number.isFinite(q[k]) || !Number.isFinite(minIntorno[k])) continue;
    if (minCella[k] - minIntorno[k] <= lowToleranceM) { fidata[k] = 1; aperte++; }
  }
  onStep(`celle con suolo visibile: ${aperte}/${q.length} (${(100 * aperte / q.length).toFixed(0)}%)`);

  // --- passaggio 2: riempi le celle chiuse per diffusione dalle aperte ---
  //
  // Niente minimo su intorno: una media delle vicine note, ripetuta. Il suolo
  // sotto un isolato compatto diventa l'interpolazione del suolo delle strade
  // che lo circondano, che e' la risposta giusta su terreno dolce. Su un
  // terreno con salti veri -- un cavalcavia, una scarpata -- questo appiattisce,
  // e andrebbe sostituito con il MDT02 del PNOA-LiDAR, che e' gia' un terreno.
  const suolo = new Float32Array(cols * rows);
  const noto = new Uint8Array(cols * rows);
  for (let k = 0; k < q.length; k++) {
    if (fidata[k] && Number.isFinite(q[k])) { suolo[k] = q[k]; noto[k] = 1; }
  }
  let daRiempire = suolo.length - aperte;
  for (let giro = 0; giro < 400 && daRiempire > 0; giro++) {
    const prima = new Float32Array(suolo);
    const eran = new Uint8Array(noto);
    let riempite = 0;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const k = y * cols + x;
        if (eran[k]) continue;
        let somma = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx; if (xx < 0 || xx >= cols) continue;
            const kk = yy * cols + xx;
            if (eran[kk]) { somma += prima[kk]; n++; }
          }
        }
        if (n) { suolo[k] = somma / n; noto[k] = 1; riempite++; }
      }
    }
    daRiempire -= riempite;
    if (!riempite) break;
  }
  onStep(`riempite per diffusione, restano vuote ${daRiempire < 0 ? 0 : daRiempire}`);

  // lisciatura finale, perche' la diffusione lascia creste lungo i fronti
  const lisciato = smooth(suolo, cols, rows, smoothRadius);
  for (let k = 0; k < suolo.length; k++) if (Number.isFinite(lisciato[k])) suolo[k] = lisciato[k];
  for (let k = 0; k < suolo.length; k++) if (!noto[k]) suolo[k] = NaN;

  let lo = Infinity, hi = -Infinity;
  for (const v of suolo) { if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  onStep(`suolo da ${lo.toFixed(1)} a ${hi.toFixed(1)} m ellissoidici (${(hi - lo).toFixed(1)} m di dislivello)`);

  return { cols, rows, stepM, eLo, nHi, suolo, min: lo, max: hi };
}

/** generico intorno quadrato di raggio r, salta i NaN. */
function neighbourhood(src, cols, rows, r, fn, init) {
  const out = new Float32Array(cols * rows).fill(NaN);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let acc = init, visti = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= rows) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= cols) continue;
          const v = src[yy * cols + xx];
          if (Number.isFinite(v)) { acc = fn(acc, v); visti++; }
        }
      }
      if (visti) out[y * cols + x] = acc;
    }
  }
  return out;
}

function smooth(src, cols, rows, r) {
  const out = new Float32Array(cols * rows).fill(NaN);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let somma = 0, n = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= rows) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= cols) continue;
          const v = src[yy * cols + xx];
          if (Number.isFinite(v)) { somma += v; n++; }
        }
      }
      if (n) out[y * cols + x] = somma / n;
    }
  }
  return out;
}

/**
 * Impacchetta per il browser: Uint16 in decimetri sopra una base.
 * 16 bit a 0,1 m coprono 6,5 km di dislivello: abbondante.
 * 0 e' riservato a "nessun dato".
 */
export function packGround(g) {
  const base = Math.floor(g.min) - 1;
  const buf = new Uint16Array(g.cols * g.rows);
  let vuote = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = g.suolo[i];
    if (!Number.isFinite(v)) { buf[i] = 0; vuote++; continue; }
    buf[i] = Math.max(1, Math.min(65535, Math.round((v - base) * 10)));
  }
  return {
    bytes: Buffer.from(buf.buffer),
    meta: { cols: g.cols, rows: g.rows, stepM: g.stepM, eLo: g.eLo, nHi: g.nHi, baseM: base, unitsPerMeter: 10, empty: vuote },
  };
}
