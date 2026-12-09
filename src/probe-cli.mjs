/**
 * probe-cli.mjs — il righello del progetto.
 *
 * Domanda a cui risponde: quello che metto sulla mappa cade dove deve?
 *
 * Il metodo non si fida dell'occhio ne' del colore. Usa il passaggio DEPTH,
 * che il render ha scritto con la stessa identica camera che ha disegnato i
 * tetti: per ogni punto noto calcolo la profondita' che DOVREBBE avere e la
 * confronto con quella che il render ha scritto in quel pixel. Se coincidono,
 * la proiezione e' esatta; e se non coincidono, cercando lo scostamento che
 * le fa coincidere si misura l'errore in pixel, invece di discuterne.
 *
 * Due avvertenze per leggere i numeri:
 *
 *  - lo scarto mediano NON e' l'errore. A 45 gradi un edificio di 20 m nasconde
 *    una striscia di 20 m dietro di se', piu' larga dei vicoli di Ciutat Vella:
 *    la maggior parte dei punti di strada e' occlusa per davvero, e per quelli
 *    il render vede giustamente qualcosa di piu' vicino. Il numero che conta e'
 *    la frazione che combacia, e soprattutto DOVE sta il minimo della ricerca.
 *  - se il minimo sta a (0,0) la proiezione e' giusta. Se sta altrove, la
 *    distanza dal centro e' l'errore, e un dy puro significa quota sbagliata
 *    (a 45 gradi un metro di quota vale 7,1 px), mentre un dx significa
 *    posizione in pianta sbagliata.
 *
 * I punti noti sono le frecce di senso di marcia del comune: 2.126 dentro il
 * chunk, rilevate, e per definizione dipinte in mezzo alla carreggiata.
 *
 * Uso: node src/probe-cli.mjs
 */

import fs from 'node:fs/promises';
import sharp from 'sharp';
import { utm30ToWgs84, wgs84ToEcef, worldFromEcef, mapFromLatLon } from './src/viewer/geo.js';

const S = '/private/tmp/claude-501/s/024790968573/scratchpad';
const geo = JSON.parse(await fs.readFile('out/viewer/geo.json', 'utf8'));
const man = JSON.parse(await fs.readFile('out/ciutat-vella/manifest.json', 'utf8'));
const enc = man.encoding.depth;
const gm = JSON.parse(await fs.readFile('out/viewer/ground.json', 'utf8'));
const gb = new Uint16Array((await fs.readFile('out/viewer/ground.bin')).buffer.slice(0));
const suolo = (e, n) => { const x = Math.round((e-gm.eLo)/gm.stepM), y = Math.round((gm.nHi-n)/gm.stepM);
  if (x<0||y<0||x>=gm.cols||y>=gm.rows) return null; const v = gb[y*gm.cols+x]; return v ? v/gm.unitsPerMeter+gm.baseM : null; };

const cache = new Map();
async function tileImg(id) {
  if (!cache.has(id)) {
    try { cache.set(id, await sharp(`out/ciutat-vella/depth/${id}.png`).raw().toBuffer({ resolveWithObject: true })); }
    catch { cache.set(id, null); }
  }
  return cache.get(id);
}
/** profondita' SCRITTA DAL RENDER nel pixel di mappa (x,y). */
async function depthRender(x, y) {
  for (const t of man.tiles) {
    const r = t.rect;
    if (x < r.x || y < r.y || x >= r.x + r.w || y >= r.y + r.h) continue;
    const img = await tileImg(t.id); if (!img) continue;
    const { data, info } = img;
    const sx = info.width / r.w, sy = info.height / r.h;
    const px = Math.floor((x - r.x) * sx), py = Math.floor((y - r.y) * sy);
    if (px < 0 || py < 0 || px >= info.width || py >= info.height) continue;
    const i = (py * info.width + px) * info.channels;
    const d = ((data[i] << 16) | (data[i+1] << 8) | data[i+2]) / enc.unitsPerMeter - enc.offsetMeters;
    return (d < -16000 || d > 16000) ? null : d;
  }
  return null;
}

const pts = [];
for (const f of await fs.readdir(`${S}/vie`)) {
  const j = JSON.parse(await fs.readFile(`${S}/vie/${f}`, 'utf8'));
  for (const ft of (j.features || [])) {
    const ll = utm30ToWgs84(ft.geometry.x, ft.geometry.y);
    const w = worldFromEcef(geo, wgs84ToEcef(ll.lat, ll.lon, 0));
    const s = suolo(w[0], w[1]); if (s === null) continue;
    const q = mapFromLatLon(geo, ll.lat, ll.lon, s);
    pts.push(q);
  }
}
console.log('punti di carreggiata:', pts.length);

async function prova(dx, dy) {
  const diff = [];
  for (const q of pts) {
    const d = await depthRender(Math.round(q.x + dx), Math.round(q.y + dy));
    if (d === null) continue;
    diff.push(q.depth - d);      // >0: il render vede qualcosa di PIU VICINO = occluso
  }
  diff.sort((a,b)=>a-b);
  const med = diff[Math.floor(diff.length/2)];
  const vicino = diff.filter(v => Math.abs(v) < 2).length / diff.length;  // combacia entro 2 m
  return { med, vicino, n: diff.length };
}

const b = await prova(0,0);
console.log(`\na scostamento ZERO: scarto mediano ${b.med.toFixed(2)} m,  ${(100*b.vicino).toFixed(1)}% dei punti combacia entro 2 m  (n=${b.n})`);

console.log('\nricerca dello scostamento in SCHERMO (px di mappa):');
let best = { v: -1 };
for (let dy=-200; dy<=200; dy+=20) for (let dx=-200; dx<=200; dx+=20) {
  const r = await prova(dx,dy); if (r.vicino > best.v) best = { v: r.vicino, dx, dy, med: r.med };
}
for (let dy=best.dy-18; dy<=best.dy+18; dy+=6) for (let dx=best.dx-18; dx<=best.dx+18; dx+=6) {
  const r = await prova(dx,dy); if (r.vicino > best.v) best = { v: r.vicino, dx, dy, med: r.med };
}
console.log(`  migliore: dx ${best.dx} dy ${best.dy} px -> ${(100*best.v).toFixed(1)}% combacia, scarto mediano ${best.med.toFixed(2)} m`);
console.log(`  (${Math.hypot(best.dx,best.dy).toFixed(0)} px = ${(Math.hypot(best.dx,best.dy)*geo.mpp).toFixed(1)} m sulla mappa)`);
