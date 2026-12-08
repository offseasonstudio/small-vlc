/**
 * verify.mjs — controlla che i passaggi dati renderizzati concordino con la
 * matematica di proiezione lato CPU.
 *
 * E' il controllo piu' importante di tutta la pipeline. Se la GPU e il modulo
 * geo.mjs non sono d accordo, il risultato non e' un errore: e' una mappa che
 * sembra giusta e in cui gli autobus passano sopra i tetti. Il bug di Small SF
 * su Castro Street era esattamente questo.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { makeFrame, fitMap, planeFromWorld, mapFromPlane } from './geo.mjs';

/** Ricostruisce il frame dal manifest, senza ricalcolare nulla. */
export function frameFromManifest(m) {
  const f = makeFrame({ anchor: m.frame.anchor, azimuth: m.frame.azimuth, tilt: m.frame.tilt, mpp: m.frame.mpp });
  f.uMin = m.frame.uMin; f.vMax = m.frame.vMax;
  f.width = m.frame.W; f.height = m.frame.H;
  return f;
}

const decodeAt = (data, w, x, y, enc) => {
  const i = (y * w + x) * 3;
  return ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) / enc.unitsPerMeter - enc.offsetMeters;
};

/** Legge un PNG come buffer RGB non compresso. */
async function readRGB(file) {
  const img = sharp(file).removeAlpha().raw();
  const { data, info } = await img.toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height, channels: info.channels };
}

/**
 * Dato un punto del mondo, controlla che il depth renderizzato nel pixel
 * corrispondente sia quello che prevede geo.mjs.
 */
export async function checkDepthAtWorldPoint(outDir, manifest, worldPt, label, expect = 'visible') {
  const frame = frameFromManifest(manifest);
  const plane = planeFromWorld(frame, worldPt);
  const map = mapFromPlane(frame, plane);

  const tile = manifest.tiles.find((t) =>
    map.x >= t.rect.x && map.x < t.rect.x + t.rect.w &&
    map.y >= t.rect.y && map.y < t.rect.y + t.rect.h);
  if (!tile) return { label, ok: false, why: `il punto cade fuori da ogni tile (mappa ${map.x.toFixed(0)},${map.y.toFixed(0)})` };

  const file = path.join(outDir, 'depth', `${tile.id}.png`);
  try { await fs.access(file); } catch { return { label, ok: false, why: `depth non renderizzato per il tile ${tile.id}` }; }

  const { data, w, h } = await readRGB(file);
  // dal pixel di mappa al pixel del render: il tile e' drawnPx di mappa su renderPx renderizzati
  const scale = manifest.tile.renderPx / manifest.tile.drawnPx;
  const px = Math.round((map.x - tile.rect.x) * scale);
  const py = Math.round((map.y - tile.rect.y) * scale);
  if (px < 0 || py < 0 || px >= w || py >= h) return { label, ok: false, why: `pixel ${px},${py} fuori dal render ${w}x${h}` };

  const rendered = decodeAt(data, w, px, py, manifest.encoding.depth);
  const expected = plane.d;
  const err = rendered - expected;

  // L invariante vale sempre: in quel pixel la camera vede la PRIMA superficie
  // lungo il raggio, quindi il depth renderizzato non puo' essere piu' lontano
  // del punto che abbiamo chiesto. Se e' piu' vicino, quel punto e' nascosto
  // da qualcosa: ed e' esattamente l informazione che fa scomparire un autobus
  // dietro l angolo di un edificio.
  const TOL = 0.25;
  const visible = Math.abs(err) < TOL;
  const occluded = err < -TOL;
  const impossible = err > TOL;   // il renderizzato e' PIU LONTANO del previsto: geometria incoerente

  let ok, verdict;
  if (impossible) { ok = false; verdict = 'incoerente: la GPU vede oltre il punto richiesto'; }
  else if (expect === 'visible') { ok = visible; verdict = visible ? 'visibile, come previsto' : `nascosto da qualcosa a ${(-err).toFixed(1)} m davanti`; }
  else if (expect === 'occluded') { ok = occluded; verdict = occluded ? `nascosto, come previsto, da ${(-err).toFixed(1)} m davanti` : 'visibile, mentre lo attendevamo nascosto'; }
  else { ok = !impossible; verdict = visible ? 'visibile' : 'nascosto'; }

  return {
    label, ok, expect, verdict, tile: tile.id,
    mapPx: [Math.round(map.x), Math.round(map.y)], renderPx: [px, py],
    expected: +expected.toFixed(3), rendered: +rendered.toFixed(3), errMeters: +err.toFixed(3),
  };
}

/** Statistiche su una height map: minimo, massimo, e quanti pixel sono vuoti. */
export async function checkHeightTile(outDir, manifest, tileId) {
  const file = path.join(outDir, 'height', `${tileId}.png`);
  const { data, w, h } = await readRGB(file);
  const enc = manifest.encoding.height;
  let min = Infinity, max = -Infinity, empty = 0;
  const step = 4; // campionamento: non serve leggere 4 milioni di pixel
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 3;
      if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) { empty++; continue; }
      const v = decodeAt(data, w, x, y, enc);
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  const sampled = Math.ceil(h / step) * Math.ceil(w / step);
  return { tile: tileId, size: [w, h], minHeight: +min.toFixed(3), maxHeight: +max.toFixed(3),
           emptyPct: +(100 * empty / sampled).toFixed(1) };
}

export async function verify(outDir, points) {
  const manifest = JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8'));
  const results = [];
  for (const p of points) results.push(await checkDepthAtWorldPoint(outDir, manifest, p.world, p.label, p.expect ?? 'visible'));
  const heights = [];
  for (const t of manifest.nadir.tiles) {
    try { heights.push(await checkHeightTile(outDir, manifest, t.id)); } catch { /* non renderizzato */ }
  }
  return { manifest, depth: results, heights };
}
