#!/usr/bin/env node
import path from 'node:path';
import url from 'node:url';
import { crosscheck } from './crosscheck.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, process.argv[2] ?? 'out/ciutat-vella');

const r = await crosscheck(outDir);
console.log('height map contro depth map, sui dati veri di Valencia');
console.log('direzione: da una posizione nota a terra verso lo schermo\n');
console.log(`depth renderizzate: ${r.rendered.join(' ')}\n`);
for (const [id, t] of Object.entries(r.perTile)) {
  const n = t.agree + t.occluded + t.edge + t.impossible;
  console.log(`  ${id}  coincide ${t.agree} (${(100*t.agree/n).toFixed(0)}%)` +
              `  occluso ${t.occluded} (${(100*t.occluded/n).toFixed(0)}%)` +
              `  bordo ${t.edge} (${(100*t.edge/n).toFixed(1)}%)` +
              `  IMPOSSIBILE ${t.impossible} (${(100*t.impossible/n).toFixed(2)}%)`);
}
const T = r.totals;
const n = T.agree + T.occluded + T.edge + T.impossible;
console.log(`\ntotale punti a terra controllati: ${n}`);
if (n) {
  console.log(`  coincide     ${T.agree}  (${(100 * T.agree / n).toFixed(1)}%)  la superficie e' visibile, le due mappe concordano`);
  console.log(`  occluso      ${T.occluded}  (${(100 * T.occluded / n).toFixed(1)}%)  qualcosa davanti: e' l'occlusione che funziona`);
  console.log(`  bordo        ${T.edge}  (${(100 * T.edge / n).toFixed(2)}%)  sul filo di una grondaia: entro 2 px la depth torna`);
  console.log(`  IMPOSSIBILE  ${T.impossible}  (${(100 * T.impossible / n).toFixed(2)}%)  deve essere ~zero`);
}
console.log(`  (fuori dalle depth renderizzate: ${T.outside}, senza quota: ${T.noHeight})`);
if (r.groundRange[0] < Infinity) {
  console.log(`\nquote lette: da ${r.groundRange[0].toFixed(1)} a ${r.groundRange[1].toFixed(1)} m sull'ellissoide`);
  console.log(`  circa ${(r.groundRange[0]-49).toFixed(0)}-${(r.groundRange[1]-49).toFixed(0)} m sul mare (tetti compresi: dall'alto si legge il tetto, non la strada)`);
}
if (r.worst) console.log(`\npeggior caso impossibile:`, JSON.stringify(r.worst));
process.exit(T.impossible / Math.max(n,1) > 0.01 ? 1 : 0);
