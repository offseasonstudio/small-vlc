/**
 * Verifica la proiezione sui punti noti.
 *
 * Il metodo: calcola dove la matematica dice che sta ogni monumento, ritaglia
 * una finestra dalla mappa illustrata in quel punto, e mette un mirino. Poi si
 * GUARDA. Un numero non puo' dire se il Micalet e' sotto il mirino; un occhio si'.
 *
 * Come leggere il risultato, che e' la parte importante:
 *   - monumento sotto il mirino per tutti i punti  -> proiezione e quota giuste
 *   - scarto UGUALE in direzione e misura su tutti -> errore di proiezione o di
 *     quota del suolo (una costante da togliere)
 *   - scarto CASUALE da punto a punto              -> le coordinate nel JSON
 *     sono sbagliate, non la matematica
 *
 * Uso: node src/landmarks-cli.mjs [--level 15] [--win 700]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { cropFromDz } from './dzcrop.mjs';
import { mapFromLatLon, pixelsPerMeterOfHeight } from './viewer/geo.js';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i+1] ? process.argv[i+1] : d; };
const LEVEL = Number(arg('level', 15));
const WIN = Number(arg('win', 700));
const viewerDir = arg('viewer', 'out/viewer');
const outDir = arg('out', 'out/landmarks');

const geo = JSON.parse(await fs.readFile(path.join(viewerDir, 'geo.json'), 'utf8'));
const gmeta = JSON.parse(await fs.readFile(path.join(viewerDir, 'ground.json'), 'utf8'));
const gbuf = new Uint16Array((await fs.readFile(path.join(viewerDir, 'ground.bin'))).buffer.slice(0));
const { punti } = JSON.parse(await fs.readFile('config/landmarks.json', 'utf8'));
await fs.mkdir(outDir, { recursive: true });

/** quota del suolo, in metri ellissoidici, da est/nord nel frame locale. */
function suoloAt(east, north) {
  const x = Math.round((east - gmeta.eLo) / gmeta.stepM);
  const y = Math.round((gmeta.nHi - north) / gmeta.stepM);
  if (x < 0 || y < 0 || x >= gmeta.cols || y >= gmeta.rows) return null;
  const v = gbuf[y * gmeta.cols + x];
  return v ? v / gmeta.unitsPerMeter + gmeta.baseM : null;
}

// per trovare est/nord servono due passaggi: la quota dipende dal posto, e il
// posto in pianta non dipende dalla quota (la pianta e' lat/lon, non il pixel)
import { wgs84ToEcef, worldFromEcef } from './viewer/geo.js';
const pianta = (lat, lon) => {
  const w = worldFromEcef(geo, wgs84ToEcef(lat, lon, 0));
  return { east: w[0], north: w[1] };
};

const ppm = pixelsPerMeterOfHeight(geo);
console.log(`mappa ${geo.W} x ${geo.H} px, livello DZ ${LEVEL}`);
console.log(`un metro di quota sbagliata = ${ppm.toFixed(1)} px sulla mappa\n`);

const riquadri = [];
for (const p of punti) {
  const { east, north } = pianta(p.lat, p.lon);
  const suolo = suoloAt(east, north);
  if (suolo === null) { console.log(`${p.nome.padEnd(22)} fuori dalla griglia del suolo`); continue; }

  const q = mapFromLatLon(geo, p.lat, p.lon, suolo);
  const zero = mapFromLatLon(geo, p.lat, p.lon, 0);
  const dentro = q.x >= 0 && q.y >= 0 && q.x < geo.W && q.y < geo.H;

  console.log(`${p.nome.padEnd(22)} suolo ${suolo.toFixed(1)} m   pixel ${Math.round(q.x)}, ${Math.round(q.y)}` +
              `   ${dentro ? '' : '  FUORI MAPPA'}   (a quota 0 sarebbe stato ${Math.round(zero.y - q.y)} px piu' in basso)`);
  if (!dentro) continue;

  const left = Math.max(0, Math.min(geo.W - WIN, Math.round(q.x - WIN / 2)));
  const top  = Math.max(0, Math.min(geo.H - WIN, Math.round(q.y - WIN / 2)));
  let img;
  try {
    img = await cropFromDz(path.join(viewerDir, 'mappa_files'), LEVEL, { left, top, width: WIN, height: WIN });
  } catch (e) { console.log(`   ritaglio fallito: ${e.message}`); continue; }

  // mirino sul pixel calcolato, piu' una scala di 20 m per dare la misura
  const cx = Math.round(q.x - left), cy = Math.round(q.y - top);
  const scala = Math.round(20 / geo.mpp); // 20 m in px
  const svg = `<svg width="${WIN}" height="${WIN}" xmlns="http://www.w3.org/2000/svg">
    <circle cx="${cx}" cy="${cy}" r="46" fill="none" stroke="#ff2d55" stroke-width="3"/>
    <line x1="${cx-70}" y1="${cy}" x2="${cx-12}" y2="${cy}" stroke="#ff2d55" stroke-width="3"/>
    <line x1="${cx+12}" y1="${cy}" x2="${cx+70}" y2="${cy}" stroke="#ff2d55" stroke-width="3"/>
    <line x1="${cx}" y1="${cy-70}" x2="${cx}" y2="${cy-12}" stroke="#ff2d55" stroke-width="3"/>
    <line x1="${cx}" y1="${cy+12}" x2="${cx}" y2="${cy+70}" stroke="#ff2d55" stroke-width="3"/>
    <rect x="14" y="${WIN-44}" width="${scala}" height="7" fill="#fff" stroke="#000" stroke-width="1.5"/>
    <text x="14" y="${WIN-52}" font-family="sans-serif" font-size="19" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">20 m</text>
    <text x="14" y="34" font-family="sans-serif" font-size="23" fill="#fff" stroke="#000" stroke-width="4" paint-order="stroke">${p.nome}</text>
  </svg>`;

  const file = path.join(outDir, `${p.nome.replace(/[^\w]+/g, '-').toLowerCase()}.jpg`);
  await img.composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 90 }).toFile(file);
  riquadri.push(file);
}

// provino di contatto, per guardarli tutti insieme
if (riquadri.length) {
  const COL = 4, CELL = 420;
  const righe = Math.ceil(riquadri.length / COL);
  const pezzi = [];
  for (let i = 0; i < riquadri.length; i++) {
    pezzi.push({
      input: await sharp(riquadri[i]).resize(CELL, CELL).toBuffer(),
      left: (i % COL) * CELL, top: Math.floor(i / COL) * CELL,
    });
  }
  const sheet = path.join(outDir, 'provino.jpg');
  await sharp({ create: { width: COL * CELL, height: righe * CELL, channels: 3, background: { r: 12, g: 12, b: 14 } } })
    .composite(pezzi).jpeg({ quality: 88 }).toFile(sheet);
  console.log(`\nprovino: ${sheet}`);
}
