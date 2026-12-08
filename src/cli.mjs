#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { buildGrid, buildNadirGrid } from './grid.mjs';
import { renderChunk, doctor } from './render.mjs';
import { formatUsage } from './budget.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/city.json'), 'utf8'));

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  if (i === -1) return d;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
};
const chunkId = flag('chunk', cfg.chunks[0].id);

function readKey() {
  if (process.env.GOOGLE_MAPS_API_KEY) return process.env.GOOGLE_MAPS_API_KEY;
  const envFile = path.join(ROOT, '.env.local');
  if (fs.existsSync(envFile)) {
    const m = fs.readFileSync(envFile, 'utf8').match(/^GOOGLE_MAPS_API_KEY\s*=\s*(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  }
  return null;
}

switch (cmd) {
  case 'grid': {
    const { frame, grid, chunk } = buildGrid(cfg, chunkId);
    const n = buildNadirGrid(cfg, chunkId);
    const km = (px) => (px * cfg.mpp / 1000).toFixed(2);
    console.log(`chunk       ${chunk.label} (${chunkId})`);
    console.log(`vista       azimuth ${cfg.azimuth} gradi, inclinazione ${cfg.tilt}, ${cfg.mpp} m/px`);
    console.log(`mappa       ${frame.width} x ${frame.height} px  (${km(frame.width)} x ${km(frame.height)} km)`);
    console.log(`            ${(frame.width * frame.height / 1e9).toFixed(2)} gigapixel`);
    console.log(`tile        ${cfg.tile.drawnPx} px disegnati, ${cfg.tile.renderPx} px renderizzati, sovrapposizione ${cfg.tile.overlapPx} px`);
    console.log(`            ${(cfg.tile.drawnPx * cfg.mpp).toFixed(0)} m di terreno per tile`);
    console.log(`griglia     ${grid.cols} x ${grid.rows} celle -> ${grid.tiles.length} tile dentro l'area`);
    console.log(`height map  ${n.cols} x ${n.rows} = ${n.tiles.length} tile a ${n.mpp.toFixed(3)} m/px`);
    console.log(`\ntile:       ${grid.tiles.map((t) => t.id).join(' ')}`);
    break;
  }
  case 'usage': {
    console.log(formatUsage(path.join(ROOT, 'out/usage.json'), Number(flag('cap', 300))));
    console.log('\nSi paga per avvio del browser, non per tile: 30 tile in un colpo = 1 evento.');
    break;
  }
  case 'doctor': {
    const r = await doctor({ root: ROOT, headed: !!flag('headed') });
    console.log('WebGL      ', r.webgl);
    console.log('GPU        ', r.renderer);
    console.log('max texture', r.maxTexture);
    console.log('canvas     ', r.canvas.join(' x '));
    console.log('codifica   ', r.encodeProbe.ok ? 'ESATTA' : 'ROTTA', JSON.stringify(r.encodeProbe));
    console.log('chiave     ', readKey() ? 'presente' : 'ASSENTE (serve per i 3D Tiles di Google)');
    process.exit(r.encodeProbe.ok ? 0 : 1);
    break;
  }
  case 'render': {
    const synthetic = !!flag('synthetic');
    const only = flag('only') && typeof flag('only') === 'string' ? String(flag('only')).split(',') : null;
    const passes = flag('passes') && typeof flag('passes') === 'string'
      ? String(flag('passes')).split(',') : ['color', 'depth', 'height'];
    const limit = flag('limit') ? Number(flag('limit')) : Infinity;
    console.log(`render chunk "${chunkId}"${synthetic ? ' (citta sintetica)' : ''}`);
    console.log(`  passaggi: ${passes.join(', ')}${only ? `  solo tile: ${only.join(',')}` : ''}`);
    const r = await renderChunk(cfg, chunkId, {
      root: ROOT, apiKey: readKey(), synthetic, passes, only, limit,
      headed: !!flag('headed'), errorTarget: Number(flag('errorTarget', 2)),
      cap: Number(flag('cap', 300)),
    });
    const ok = r.report.tiles.filter((t) => t.loaded && !t.color?.blank).length;
    console.log(`\nfatto: ${ok}/${r.report.tiles.length} tile buoni  ->  ${path.relative(ROOT, r.outDir)}`);
    break;
  }
  default:
    console.log(`uso: node src/cli.mjs <comando>

  grid                     mostra la griglia di tile del chunk, senza renderizzare
  doctor                   verifica WebGL headless e l'esattezza della codifica dati
  usage                    quante sessioni Google sono state consumate questo mese
  render                   renderizza il chunk

opzioni:
  --chunk <id>             quale chunk (default: ${cfg.chunks[0].id})
  --synthetic              citta' finta, nessuna chiave di Google, nessun costo
  --passes color,depth     quali passaggi (default: color,depth,height)
  --only 3_2,4_2           solo questi tile
  --limit <n>              al massimo n tile
  --errorTarget <n>        livello di dettaglio, piu' basso = piu' dettaglio (default 2)
  --cap <n>                tetto di sessioni Google al mese (default 300, fascia gratuita 1000)
  --headed                 mostra il browser, utile per capire cosa succede
`);
}
