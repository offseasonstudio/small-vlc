#!/usr/bin/env node
/**
 * Fase 1-bis: render dai dati aperti invece che dai 3D Tiles di Google.
 *
 *   node src/opendata-cli.mjs --chunk ciutat-vella --only 3_2,4_2
 *
 * Scarica (con cache in out/opendata-cache) Catasto, MDT e ortofoto per l'area
 * dei tile chiesti, costruisce la scena e la renderizza con la stessa pagina e
 * la stessa griglia dei 3D Tiles. Esce in out/bis/<chunk>/.
 *
 * --tara   stima l'ondulazione del geoide confrontando l'MDT col suolo gia'
 *          ricavato dai render di Google (out/viewer/ground.*), dove c'e'.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import { buildGrid } from './grid.mjs';
import { renderChunk } from './render.mjs';
import { bboxUtmDeiTile, edificiCatasto, terrenoMdt, ortofoto, costruisciScena, mondoDaUtm, GEOIDE_N,
  osmMonumenti, alzaChiese, alberiDaOrto, volumiExtra } from './opendata.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i === -1 ? d : argv[i + 1]; };
const cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'config/city.json'), 'utf8'));
const chunkId = flag('chunk', cfg.chunks[0].id);
const only = flag('only', null)?.split(',') ?? null;
const passes = flag('passes', 'color,depth').split(',');
const cache = path.join(ROOT, 'out/opendata-cache');
const t0 = Date.now();
const log = (m) => console.log(`  [${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);

const { frame, grid } = buildGrid(cfg, chunkId);
const tiles = only ? grid.tiles.filter((t) => only.includes(t.id)) : grid.tiles;
if (!tiles.length) throw new Error('nessun tile');
const bbox = bboxUtmDeiTile(frame, tiles);
log(`${tiles.length} tile, area UTM ${bbox.join(', ')}  (${bbox[2] - bbox[0]} x ${bbox[3] - bbox[1]} m)`);

const terreno = await terrenoMdt(bbox, cache);
log(`MDT ${terreno.W}x${terreno.H} a ${terreno.cella} m`);

let geoideN = Number(flag('geoide', GEOIDE_N));
if (argv.includes('--tara')) {
  try {
    const gj = JSON.parse(await fs.readFile(path.join(ROOT, 'out/viewer/ground.json'), 'utf8'));
    const gb = new Uint16Array((await fs.readFile(path.join(ROOT, 'out/viewer/ground.bin'))).buffer.slice(0));
    const diff = [];
    for (let e = bbox[0]; e < bbox[2]; e += 20) for (let n = bbox[1]; n < bbox[3]; n += 20) {
      const H = terreno.quota(e, n);
      const w = mondoDaUtm(frame, e, n, H);           // dove sta in pianta, con N=0
      const c = Math.round((w[0] - gj.eLo) / gj.stepM), r = Math.round((gj.nHi - w[1]) / gj.stepM);
      if (c < 0 || r < 0 || c >= gj.cols || r >= gj.rows) continue;
      const v = gb[r * gj.cols + c];
      if (v === gj.empty) continue;
      diff.push(gj.baseM + v / gj.unitsPerMeter - w[2]);
    }
    diff.sort((a, b) => a - b);
    if (diff.length > 50) {
      geoideN = diff[diff.length >> 1];
      log(`geoide tarato su ${diff.length} punti: N = ${geoideN.toFixed(2)} m (quartili ${diff[diff.length >> 2].toFixed(2)} / ${diff[(3 * diff.length) >> 2].toFixed(2)})`);
    } else log(`taratura impossibile (${diff.length} punti), N = ${geoideN}`);
  } catch (e) { log(`taratura saltata: ${e.message}`); }
}

const parti = await edificiCatasto(bbox, cache, (m) => process.stdout.write(`\r  ${m}`.padEnd(70)));
process.stdout.write('\n');
const orto = await ortofoto(bbox, cache, { onPasso: (m) => process.stdout.write(`\r  ${m}`.padEnd(70)) });
process.stdout.write('\n');
log(`ortofoto ${orto.W}x${orto.H} px`);

const osm = await osmMonumenti(bbox, cache);
const nChiese = alzaChiese(parti, osm.chiese);
log(`OSM: ${osm.volumi.length} volumi con altezza, ${osm.chiese.length} chiese (${nChiese} corpi del Catasto alzati)`);
const alberi = await alberiDaOrto(orto, parti, { quota: terreno.quota });
log(`alberi dall'ortofoto: ${alberi.length}`);

const scena = costruisciScena(frame, { bbox, terreno, parti, orto, geoideN });
Object.assign(scena, volumiExtra(frame, { osm, alberi, terreno, geoideN, bbox, orto }));
log(`scena: ${scena.edifici.length} corpi di fabbrica (${scena.saltati} senza piani fuori terra), ${scena.monumenti.length} volumi OSM, ${scena.alberi.length} alberi, suolo ${scena.suolo.nx}x${scena.suolo.ny}`);

const outBase = path.join(ROOT, 'out/bis', chunkId);
const dirScena = path.join(outBase, 'scena');
await fs.mkdir(dirScena, { recursive: true });
await fs.writeFile(path.join(dirScena, 'orto.jpg'), orto.img);
await fs.writeFile(path.join(dirScena, 'scena.json'), JSON.stringify({ ...scena, ortofoto: 'orto.jpg', bbox, geoideN }));

const res = await renderChunk(cfg, chunkId, {
  root: ROOT, outDir: 'out/bis', only: tiles.map((t) => t.id), passes,
  scenaUrl: `/out/bis/${chunkId}/scena/scena.json`,
});
for (const t of res.report.tiles) log(`tile ${t.id}: ${t.color?.blank ? 'VUOTO' : 'ok'}  ${t.ms} ms`);
log(`fatto  ->  out/bis/${chunkId}/`);
