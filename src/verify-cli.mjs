#!/usr/bin/env node
import path from 'node:path';
import url from 'node:url';
import { verify } from './verify.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, process.argv[2] ?? 'out/ciutat-vella');

// Punti di controllo nella citta' sintetica: la torre di 51 m sta sull origine.
const points = [
  // superfici che la camera DEVE vedere: qui GPU e geo.mjs devono concordare
  { label: 'cima della torre (0, 0, 51)', world: [0, 0, 51], expect: 'visible' },
  { label: 'terreno nella piazza vuota (-300, -300, 0)', world: [-300, -300, 0], expect: 'visible' },
  { label: 'terreno 200 m a nord', world: [0, 200, 0], expect: 'visible' },
  // superficie che DEVE risultare nascosta: il terreno sotto la torre.
  // E' il controllo dell occlusione, non un fallimento.
  { label: 'terreno alla base della torre (0, 0, 0), dietro la torre stessa', world: [0, 0, 0], expect: 'occluded' },
];

const r = await verify(outDir, points);
console.log(`manifest: ${r.manifest.chunk} (${r.manifest.source})\n`);
console.log('--- depth: GPU contro geo.mjs ---');
for (const d of r.depth) {
  if (d.ok === false && d.why) { console.log(`  ~ ${d.label}: ${d.why}`); continue; }
  console.log(`  ${d.ok ? 'OK ' : 'NO '} ${d.label}`);
  console.log(`      ${d.verdict}`);
  console.log(`      tile ${d.tile}  pixel mappa ${d.mapPx}  previsto ${d.expected} m  renderizzato ${d.rendered} m  scarto ${d.errMeters} m`);
}
console.log('\n--- height map ---');
for (const h of r.heights) {
  console.log(`  ${h.tile}  ${h.size.join('x')}  quote da ${h.minHeight} a ${h.maxHeight} m  vuoto ${h.emptyPct}%`);
}
const checked = r.depth.filter((d) => typeof d.ok === 'boolean' && !d.why);
const bad = checked.filter((d) => !d.ok);
console.log(`\n${checked.length - bad.length}/${checked.length} controlli di profondita superati`);
process.exit(bad.length ? 1 : 0);
