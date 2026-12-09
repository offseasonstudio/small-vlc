/**
 * Costruisce out/viewer/graph.json dai dati grezzi scaricati da
 * network-fetch-cli.mjs. Non tocca la rete: rifarlo costa un secondo.
 *
 * Uso: node src/graph-cli.mjs [--chunk ciutat-vella]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { buildGraph, packGraph, CLS } from './graph.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const chunk = arg('chunk', 'ciutat-vella');
const rete = path.join('out', chunk, 'rete');
const viewerDir = path.join('out', 'viewer');

const t0 = Date.now();
const passo = (m) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)}s] ${m}`);
const leggi = async (n) => JSON.parse(await fs.readFile(path.join(rete, `${n}.json`), 'utf8')).features;

const frame = JSON.parse(await fs.readFile(path.join(viewerDir, 'geo.json'), 'utf8'));
const gm = JSON.parse(await fs.readFile(path.join(viewerDir, 'ground.json'), 'utf8'));
const gb = await fs.readFile(path.join(viewerDir, 'ground.bin'));
const griglia = new Uint16Array(gb.buffer, gb.byteOffset, gb.byteLength / 2);
// la stessa lettura del suolo che fa il viewer
const suolo = (est, nord) => {
  const x = Math.round((est - gm.eLo) / gm.stepM), y = Math.round((gm.nHi - nord) / gm.stepM);
  if (x < 0 || y < 0 || x >= gm.cols || y >= gm.rows) return null;
  const v = griglia[y * gm.cols + x];
  return v ? v / gm.unitsPerMeter + gm.baseM : null;
};

const gr = buildGraph({
  assi: await leggi('assi'), sensi: await leggi('sensi'), semafori: await leggi('semafori'),
  frame, suolo, onStep: passo,
  traffico: await leggi('traffico'),
});
const pacco = packGraph(gr, frame);
// il riquadro UTM del ritaglio: serve al viewer per chiedere al geoportale solo i dati di qui
pacco.bbox = JSON.parse(await fs.readFile(path.join(rete, 'assi.json'), 'utf8')).bbox;
const testo = JSON.stringify(pacco);
await fs.writeFile(path.join(viewerDir, 'graph.json'), testo);

const km = (maschera) => pacco.archi.len.reduce((s, l, i) => s + ((pacco.archi.cls[i] & maschera) ? l : 0), 0) / 1000;
passo(`graph.json: ${(testo.length / 1024).toFixed(0)} KB, ${pacco.vertici.x.length} vertici, ${pacco.archi.a.length} archi`);
passo(`km percorribili: a piedi ${km(CLS.PIEDI).toFixed(1)}, in bici ${km(CLS.BICI).toFixed(1)}, in auto ${km(CLS.AUTO).toFixed(1)} (rete circolare ${km(CLS.AUTO_RETE).toFixed(1)})`);
const sensi = { doppio: 0, unico: 0 };
pacco.archi.dir.forEach((d, i) => { if (pacco.archi.cls[i] & CLS.AUTO) sensi[d === 0 ? 'doppio' : 'unico']++; });
passo(`carrabili: ${sensi.unico} a senso unico, ${sensi.doppio} a doppio senso`);
