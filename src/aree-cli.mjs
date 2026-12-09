/**
 * Costruisce out/viewer/aree.json: le superfici dove la gente passeggia
 * fuori dalle strade (parchi, giardini di piazza, viali alberati).
 *
 * Perche' serve: il grafo stradale passa lungo i fronti degli edifici, cosi'
 * il centro di una piazza o di un parco non ha archi e resta vuoto. Qui si
 * prendono i poligoni "Espais Verds" del comune e si portano nel piano del
 * frame (metri) con un punto di riferimento in mappa per ciascuno: un'area e'
 * quasi piana, quindi ogni punto interno si ottiene dal riferimento con la
 * mappa lineare pianta -> schermo (Rete.sposta).
 *
 * Uso: node src/aree-cli.mjs [--chunk ciutat-vella]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { utm30ToWgs84, wgs84ToEcef, worldFromEcef, mapFromLatLon } from './viewer/geo.js';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const chunk = arg('chunk', 'ciutat-vella');
const viewerDir = path.join('out', 'viewer');
const frame = JSON.parse(await fs.readFile(path.join(viewerDir, 'geo.json'), 'utf8'));
const gm = JSON.parse(await fs.readFile(path.join(viewerDir, 'ground.json'), 'utf8'));
const gb = await fs.readFile(path.join(viewerDir, 'ground.bin'));
const griglia = new Uint16Array(gb.buffer, gb.byteOffset, gb.byteLength / 2);
const suolo = (est, nord) => {
  const x = Math.round((est - gm.eLo) / gm.stepM), y = Math.round((gm.nHi - nord) / gm.stepM);
  if (x < 0 || y < 0 || x >= gm.cols || y >= gm.rows) return null;
  const v = griglia[y * gm.cols + x];
  return v ? v / gm.unitsPerMeter + gm.baseM : null;
};
const verdi = JSON.parse(await fs.readFile(path.join('out', chunk, 'rete', 'verdi.json'), 'utf8')).features;

const aree = [];
for (const f of verdi) {
  for (const anello of f.geometry?.rings ?? []) {
    if (anello.length < 4) continue;
    const pianta = anello.map(([x, y]) => { const { lat, lon } = utm30ToWgs84(x, y); return { lat, lon, w: worldFromEcef(frame, wgs84ToEcef(lat, lon, 0)) }; });
    // area con segno: gli anelli antiorari in pianta sono buchi (ESRI: orari = esterni)
    let A = 0;
    for (let i = 0; i < pianta.length - 1; i++) A += pianta[i].w[0] * pianta[i + 1].w[1] - pianta[i + 1].w[0] * pianta[i].w[1];
    A /= 2;
    if (A > 0 || -A < 150) continue;                    // buco, o troppo piccola per passeggiarci
    let ce = 0, cn = 0; for (const p of pianta) { ce += p.w[0]; cn += p.w[1]; } ce /= pianta.length; cn /= pianta.length;
    const zs = pianta.map((p) => suolo(p.w[0], p.w[1])).filter((z) => z !== null).sort((a, b) => a - b);
    const z = zs.length ? zs[zs.length >> 1] : 62;
    const r = pianta[0];
    const q = mapFromLatLon(frame, r.lat, r.lon, z);
    if (q.x < -500 || q.y < -500 || q.x > frame.W + 500 || q.y > frame.H + 500) continue;
    aree.push({
      nome: f.attributes.nombre, tipo: f.attributes.tipologia, mq: Math.round(-A),
      rif: { e: +r.w[0].toFixed(2), n: +r.w[1].toFixed(2), x: +q.x.toFixed(1), y: +q.y.toFixed(1), d: +q.depth.toFixed(2) },
      anello: pianta.flatMap((p) => [+p.w[0].toFixed(2), +p.w[1].toFixed(2)]),
    });
  }
}
await fs.writeFile(path.join(viewerDir, 'aree.json'), JSON.stringify({ fonte: 'Ajuntament de València, geoportal (CC BY 4.0): Espais Verds', aree }));
const per = {}; for (const a of aree) per[a.tipo] = (per[a.tipo] ?? 0) + a.mq;
console.log(`aree.json: ${aree.length} aree, ${(aree.reduce((s, a) => s + a.mq, 0) / 1e4).toFixed(1)} ha`, JSON.stringify(Object.fromEntries(Object.entries(per).map(([k, v]) => [k, (v / 1e4).toFixed(1) + ' ha']))));
