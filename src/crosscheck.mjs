/**
 * crosscheck.mjs — il controllo che Small SF non aveva, e che gli e' costato
 * gli autobus sui tetti di Castro Street.
 *
 * Height map e depth map nascono da due render diversi: uno dall alto, uno
 * obliquo. Se non descrivono la stessa citta', niente va in errore. Semplicemente
 * i veicoli, posizionati con le quote della prima e occlusi con la seconda,
 * finiscono nel posto sbagliato.
 *
 * Il controllo va fatto nella direzione in cui il progetto lo usera' davvero:
 * da una POSIZIONE NOTA A TERRA verso lo schermo. E' cosi' che funzionera' un
 * autobus: so dove si trova, leggo la sua quota dalla height map, lo proietto,
 * e chiedo alla depth map se qualcosa gli sta davanti.
 *
 * La direzione opposta (da un pixel risalire al punto a terra) e' ambigua in
 * una citta' fitta: la height map e' renderizzata dall alto, quindi sopra un
 * edificio restituisce il tetto, e un raggio obliquo che sfiora il bordo di
 * quel tetto puo' convergere sul lato sbagliato. Serve per il clic sulla
 * mappa, dove approssimare basta; non serve a questo controllo.
 *
 *   coincide    -> in quel pixel si vede il terreno: le due mappe concordano
 *   occluso     -> davanti al terreno c e' un edificio o un albero. Normale,
 *                  anzi: e' l informazione che serve per nascondere i veicoli
 *   impossibile -> la depth dice che li' c e' qualcosa PIU LONTANO del terreno.
 *                  Geometricamente non puo' essere. Le due mappe sono disallineate.
 *
 * L unico numero che conta e' che gli "impossibile" siano zero.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { planeFromWorld, mapFromPlane, worldOnSurface } from './geo.mjs';
import { frameFromManifest } from './verify.mjs';

/** Campionatore di quote: legge le height map renderizzate dall alto. */
export function makeHeightSampler(outDir, manifest) {
  const { origin, metersPerTile, mpp, cols, rows } = manifest.nadir;
  const px = manifest.tile.renderPx;
  const enc = manifest.encoding.height;
  const cache = new Map();
  let misses = 0, hits = 0;

  const load = async (id) => {
    if (cache.has(id)) return cache.get(id);
    let v = null;
    try {
      const { data, info } = await sharp(path.join(outDir, 'height', `${id}.png`))
        .removeAlpha().raw().toBuffer({ resolveWithObject: true });
      v = { data, w: info.width };
    } catch { v = null; }
    cache.set(id, v);
    return v;
  };

  // pre-carica le height map disponibili, cosi' il campionatore resta sincrono
  const warm = async () => {
    for (const t of manifest.nadir.tiles) await load(t.id);
  };

  const sample = (wx, wy) => {
    const col = Math.floor((wx - origin.eLo) / metersPerTile);
    const row = Math.floor((origin.nHi - wy) / metersPerTile);
    if (col < 0 || row < 0 || col >= cols || row >= rows) { misses++; return null; }
    const tile = cache.get(`h${col}_${row}`);
    if (!tile) { misses++; return null; }
    const x = Math.floor((wx - (origin.eLo + col * metersPerTile)) / mpp);
    const y = Math.floor(((origin.nHi - row * metersPerTile) - wy) / mpp);
    if (x < 0 || y < 0 || x >= px || y >= px) { misses++; return null; }
    const i = (y * tile.w + x) * 3;
    const d = tile.data;
    if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 0) { misses++; return null; } // cielo
    hits++;
    return ((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]) / enc.unitsPerMeter - enc.offsetMeters;
  };

  return { warm, sample, stats: () => ({ hits, misses }) };
}

export async function crosscheck(outDir, { stepMeters = 8, tolerance = 0.5 } = {}) {
  const manifest = JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8'));
  const frame = frameFromManifest(manifest);
  const heights = makeHeightSampler(outDir, manifest);
  await heights.warm();

  const enc = manifest.encoding.depth;
  const scale = manifest.tile.renderPx / manifest.tile.drawnPx;

  // carica solo le depth effettivamente presenti
  const depths = new Map();
  for (const t of manifest.tiles) {
    try {
      const r = await sharp(path.join(outDir, 'depth', `${t.id}.png`))
        .removeAlpha().raw().toBuffer({ resolveWithObject: true });
      depths.set(t.id, { t, data: r.data, w: r.info.width, h: r.info.height });
    } catch { /* non renderizzata */ }
  }

  const out = {
    rendered: [...depths.keys()],
    totals: { agree: 0, occluded: 0, edge: 0, impossible: 0, outside: 0, noHeight: 0 },
    worst: null, groundRange: [Infinity, -Infinity], perTile: new Map(),
  };

  // Si cammina sulla PIANTA, in metri, non sui pixel dello schermo.
  const { origin, metersPerTile, cols, rows } = manifest.nadir;
  for (let wy = origin.nHi - rows * metersPerTile; wy <= origin.nHi; wy += stepMeters) {
    for (let wx = origin.eLo; wx <= origin.eLo + cols * metersPerTile; wx += stepMeters) {
      const z = heights.sample(wx, wy);
      if (z === null) { out.totals.noHeight++; continue; }
      if (z < out.groundRange[0]) out.groundRange[0] = z;
      if (z > out.groundRange[1]) out.groundRange[1] = z;

      const world = [wx, wy, z];
      const plane = planeFromWorld(frame, world);
      const map = mapFromPlane(frame, plane);

      // in quale depth renderizzata cade?
      let hit = null;
      for (const d of depths.values()) {
        if (map.x >= d.t.rect.x && map.x < d.t.rect.x + d.t.rect.w &&
            map.y >= d.t.rect.y && map.y < d.t.rect.y + d.t.rect.h) { hit = d; break; }
      }
      if (!hit) { out.totals.outside++; continue; }

      const px = Math.round((map.x - hit.t.rect.x) * scale);
      const py = Math.round((map.y - hit.t.rect.y) * scale);
      if (px < 0 || py < 0 || px >= hit.w || py >= hit.h) { out.totals.outside++; continue; }
      const i = (py * hit.w + px) * 3;
      if (hit.data[i] === 0 && hit.data[i + 1] === 0 && hit.data[i + 2] === 0) { out.totals.outside++; continue; }

      const rendered = ((hit.data[i] << 16) | (hit.data[i + 1] << 8) | hit.data[i + 2])
        / enc.unitsPerMeter - enc.offsetMeters;
      const err = rendered - plane.d;

      // Il punto sta su un bordo di profondita'? Sul filo di una grondaia un
      // pixel di scarto vale decine di metri, e li' il confronto non dice
      // nulla sull allineamento delle due mappe: dice solo che il bordo e'
      // netto. Li contiamo a parte invece di spacciarli per errori.
      let near = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const qx = px + dx, qy = py + dy;
          if (qx < 0 || qy < 0 || qx >= hit.w || qy >= hit.h) continue;
          const j = (qy * hit.w + qx) * 3;
          if (hit.data[j] === 0 && hit.data[j + 1] === 0 && hit.data[j + 2] === 0) continue;
          const v = ((hit.data[j] << 16) | (hit.data[j + 1] << 8) | hit.data[j + 2])
            / enc.unitsPerMeter - enc.offsetMeters;
          if (Math.abs(v - plane.d) < Math.abs(near === 0 ? Infinity : near - plane.d)) near = v;
        }
      }
      const onEdge = Math.abs(near - plane.d) <= tolerance && Math.abs(err) > tolerance;

      let kind;
      if (Math.abs(err) <= tolerance) kind = 'agree';
      else if (err < 0) kind = 'occluded';
      else if (onEdge) kind = 'edge';
      else {
        kind = 'impossible';
        if (!out.worst || err > out.worst.err) {
          out.worst = { tile: hit.t.id, world: world.map((v) => +v.toFixed(1)),
                        mapPx: [Math.round(map.x), Math.round(map.y)],
                        err: +err.toFixed(2), expected: +plane.d.toFixed(2), rendered: +rendered.toFixed(2) };
        }
      }
      out.totals[kind]++;
      const per = out.perTile.get(hit.t.id) ?? { agree: 0, occluded: 0, edge: 0, impossible: 0 };
      per[kind]++;
      out.perTile.set(hit.t.id, per);
    }
  }
  out.perTile = Object.fromEntries(out.perTile);
  out.heightSampler = heights.stats();
  return out;
}
