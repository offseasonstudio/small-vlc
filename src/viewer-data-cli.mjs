/**
 * Prepara i dati che il viewer carica all'avvio:
 *
 *   geo.json    il frame serializzato: la stessa matrice che ha disegnato la mappa
 *   ground.bin  la quota del suolo su griglia regolare, Uint16 in decimetri
 *   ground.json i metadati per leggere ground.bin
 *   depth.bin   la profondita' per pixel di mappa, per l'occlusione
 *   depth.json  i metadati per leggere depth.bin
 *
 * Uso:  node src/viewer-data-cli.mjs [--chunk ciutat-vella] [--step 8]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { buildGround, packGround } from './ground.mjs';
import { buildDepth, packDepth } from './depthmap.mjs';

const arg = (nome, def) => {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};

const chunk = arg('chunk', 'ciutat-vella');
const stepM = Number(arg('step', 8));
const chunkDir = path.join('out', chunk);
const viewerDir = arg('out', path.join('out', 'viewer'));

const t0 = Date.now();
const passo = (m) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(0)).padStart(4)}s] ${m}`);

const manifest = JSON.parse(await fs.readFile(path.join(chunkDir, 'manifest.json'), 'utf8'));
await fs.mkdir(viewerDir, { recursive: true });

// --- il frame, copiato cosi' com'e': nessun ricalcolo, nessuna seconda verita' ---
const geo = {
  ...manifest.frame,
  chunk: manifest.chunk,
  tile: manifest.tile,
  generato: new Date().toISOString(),
};
await fs.writeFile(path.join(viewerDir, 'geo.json'), JSON.stringify(geo, null, 2));
passo(`geo.json: mappa ${geo.W} x ${geo.H} px, ${geo.mpp} m/px, azimut ${geo.azimuth}, inclinazione ${geo.tilt}`);

// --- il suolo ---
const g = await buildGround(manifest, chunkDir, { stepM, onStep: passo });
const { bytes, meta } = packGround(g);
await fs.writeFile(path.join(viewerDir, 'ground.bin'), bytes);
await fs.writeFile(path.join(viewerDir, 'ground.json'), JSON.stringify(meta, null, 2));
passo(`ground.bin: ${(bytes.length / 1024).toFixed(0)} KB, celle vuote ${meta.empty}/${meta.cols * meta.rows}`);

// --- la profondita', per sapere cosa sta davanti a cosa ---
const d = await buildDepth(manifest, chunkDir, { stepPx: Number(arg('depth-step', 12)), onStep: passo });
const dp = packDepth(d);
await fs.writeFile(path.join(viewerDir, 'depth.bin'), dp.bytes);
await fs.writeFile(path.join(viewerDir, 'depth.json'), JSON.stringify(dp.meta, null, 2));
passo(`depth.bin: ${(dp.bytes.length / 1024 / 1024).toFixed(1)} MB`);
passo('fatto');
