#!/usr/bin/env node
/**
 * Fase 1-bis: render dai dati aperti invece che dai 3D Tiles di Google.
 *
 *   node src/opendata-cli.mjs --chunk centro                 tutto il chunk
 *   node src/opendata-cli.mjs --chunk ciutat-vella --only 3_2,4_2   solo quei tile
 *
 * La scena non si costruisce mai per tutto il chunk: l'ortofoto di 4 km a
 * 25 cm sarebbe 16.000 px di lato, piu' di quanto una GPU tenga in una
 * texture. Si lavora a blocchi: 3x3 tile obliqui (colore e profondita'), poi
 * 4x4 tile dall'alto (quote). Catasto e ortofoto si scaricano su una griglia
 * fissa e restano in out/opendata-cache, cosi' i blocchi vicini li riusano.
 * Esce in out/bis/<chunk>/, con lo stesso formato dei render di Google.
 *
 *   --geoide N   ondulazione del geoide (default: tarata su Ciutat Vella)
 *   --salta-quote / --solo-quote   per rifare solo una parte
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import { buildGrid, buildNadirGrid } from './grid.mjs';
import { renderChunk } from './render.mjs';
import { bboxUtmDeiTile, bboxUtmDaPianta, edificiCatasto, terrenoMdt, ortofoto, costruisciScena,
  osmMonumenti, alzaChiese, alberiDaOrto, volumiExtra } from './opendata.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i === -1 ? d : argv[i + 1]; };
const cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'config/city.json'), 'utf8'));
const chunkId = flag('chunk', cfg.chunks[0].id);
const only = flag('only', null)?.split(',') ?? null;
// 50,23 m: tarata confrontando l'MDT dell'IGN col suolo dei render di Google a
// Ciutat Vella, 1.849 punti, scarto interquartile 0,4 m
const geoideN = Number(flag('geoide', 50.23));
const cache = path.join(ROOT, 'out/opendata-cache');
const t0 = Date.now();
const log = (m) => console.log(`  [${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s] ${m}`);
const riga = (m) => process.stdout.write(`\r  ${m}`.padEnd(72));

const { frame, grid } = buildGrid(cfg, chunkId);
const nadir = buildNadirGrid(cfg, chunkId);
const obliqui = only ? grid.tiles.filter((t) => only.includes(t.id)) : grid.tiles;
if (!obliqui.length) throw new Error('nessun tile');

// OSM una volta sola, per tutta l'area: Overpass non ama le raffiche
const bboxTutto = bboxUtmDeiTile(frame, obliqui);
const osm = await osmMonumenti(bboxTutto, cache);
log(`OSM: ${osm.volumi.length} volumi con altezza, ${osm.chiese.length} chiese`);

const dirScena = path.join(ROOT, 'out/bis', chunkId, 'scena');
await fs.mkdir(dirScena, { recursive: true });

/** costruisce e scrive la scena per un bbox; mpp dell'ortofoto a scelta */
async function scena(bbox, { mpp, alberi = true }) {
  const terreno = await terrenoMdt(bbox, cache);
  const parti = await edificiCatasto(bbox, cache, riga);
  const orto = await ortofoto(bbox, cache, { mpp, onPasso: riga });
  process.stdout.write('\r'.padEnd(74) + '\r');
  alzaChiese(parti, osm.chiese);
  const piante = alberi ? await alberiDaOrto(orto, parti, { quota: terreno.quota }) : [];
  const s = costruisciScena(frame, { bbox, terreno, parti, orto, geoideN });
  Object.assign(s, volumiExtra(frame, { osm, alberi: piante, terreno, geoideN, bbox, orto }));
  await fs.writeFile(path.join(dirScena, 'orto.jpg'), orto.img);
  await fs.writeFile(path.join(dirScena, 'scena.json'), JSON.stringify({ ...s, ortofoto: 'orto.jpg', bbox, geoideN }));
  return s;
}

const blocchi = (tiles, lato) => {
  const m = new Map();
  for (const t of tiles) {
    const k = `${Math.floor(t.col / lato)}_${Math.floor(t.row / lato)}`;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(t);
  }
  return [...m.values()];
};
const opzioni = { root: ROOT, outDir: 'out/bis', scenaUrl: `/out/bis/${chunkId}/scena/scena.json` };

// --- obliqui: colore e profondita' ---
if (!argv.includes('--solo-quote')) {
  const bb = blocchi(obliqui, 3);
  for (const [i, b] of bb.entries()) {
    const bbox = bboxUtmDeiTile(frame, b);
    const s = await scena(bbox, { mpp: 0.25 });
    log(`blocco ${i + 1}/${bb.length}: ${b.length} tile, ${s.edifici.length} edifici, ${s.monumenti.length} monumenti, ${s.alberi.length} alberi`);
    const r = await renderChunk(cfg, chunkId, { ...opzioni, only: b.map((t) => t.id), passes: ['color', 'depth'] });
    const vuoti = r.report.tiles.filter((t) => t.color?.blank).map((t) => t.id);
    if (vuoti.length) log(`  ATTENZIONE, tile vuoti: ${vuoti.join(' ')}`);
  }
}

// --- dall'alto: quote, senza bisogno di un'ortofoto fine ---
if (!argv.includes('--salta-quote') && !only) {
  const bb = blocchi(nadir.tiles, 4);
  for (const [i, b] of bb.entries()) {
    const e = [Math.min(...b.map((t) => t.east[0])), Math.max(...b.map((t) => t.east[1]))];
    const n = [Math.min(...b.map((t) => t.north[0])), Math.max(...b.map((t) => t.north[1]))];
    const bbox = bboxUtmDaPianta(frame, e, n);
    await scena(bbox, { mpp: 2, alberi: false });
    await renderChunk(cfg, chunkId, { ...opzioni, only: [], onlyNadir: b.map((t) => t.id), passes: ['height'] });
    log(`quote ${i + 1}/${bb.length}: ${b.length} tile`);
  }
}
log(`fatto  ->  out/bis/${chunkId}/`);
