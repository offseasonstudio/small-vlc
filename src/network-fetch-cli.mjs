/**
 * Scarica i dati grezzi della rete stradale per un chunk, e li salva cosi'
 * come arrivano. Il grafo si costruisce dopo, da questi file: cosi' rifare il
 * grafo non costa un giro sul geoportale, e se il comune cambia i dati si
 * vede la differenza.
 *
 * Uso: node src/network-fetch-cli.mjs [--chunk ciutat-vella]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { scaricaLayer } from './geoportal.mjs';
import { wgs84ToUtm30 } from './viewer/geo.js';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i+1] ? process.argv[i+1] : d; };
const chunk = arg('chunk', 'ciutat-vella');
const chunkDir = path.join('out', chunk);
const outDir = path.join(chunkDir, 'rete');
await fs.mkdir(outDir, { recursive: true });

// --- il bbox del chunk in UTM, dagli angoli della griglia del suolo ---
const geo = JSON.parse(await fs.readFile('out/viewer/geo.json', 'utf8'));
const gm = JSON.parse(await fs.readFile('out/viewer/ground.json', 'utf8'));
const a = geo.anchorEcef, B = geo.basis;
const ecef = (x, y, z) => [0, 1, 2].map((i) => a[i] + B.east[i] * x + B.north[i] * y + B.up[i] * z);
const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F);
const latlon = ([x, y, z]) => {
  const lon = Math.atan2(y, x), p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2)), N = A, alt = 0;
  for (let i = 0; i < 6; i++) { const s = Math.sin(lat); N = A / Math.sqrt(1 - E2 * s * s); alt = p / Math.cos(lat) - N; lat = Math.atan2(z, p * (1 - E2 * N / (N + alt))); }
  return { lat: lat * 180 / Math.PI, lon: lon * 180 / Math.PI };
};
const eHi = gm.eLo + gm.cols * gm.stepM, nLo = gm.nHi - gm.rows * gm.stepM;
const xs = [], ys = [];
for (const e of [gm.eLo, eHi]) for (const n of [nLo, gm.nHi]) {
  const ll = latlon(ecef(e, n, 63)); const u = wgs84ToUtm30(ll.lat, ll.lon); xs.push(u.easting); ys.push(u.northing);
}
const bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.round);
console.log(`bbox UTM: ${bbox.join(', ')}`);

const LAYER = [
  ['assi',      'OPENDATA/UrbanismoEInfraestructuras/MapServer/223', ['codvia', 'tipcalle', 'nomcalle', 'longitud']],
  ['sensi',     'OPENDATA/Trafico/MapServer/201', ['*']],
  ['semafori',  'OPENDATA/Trafico/MapServer/182', ['*']],
  ['traffico',  'OPENDATA/Trafico/MapServer/192', ['*']],
  ['valenbisi', 'OPENDATA/Trafico/MapServer/228', ['*']],
  ['verdi',     'OPENDATA/MedioAmbiente/MapServer/8', ['nombre', 'tipologia']],
  // punti d'interesse: i monumenti del percorso turistico (punti, nomi puliti
  // in valenciano) e i Beni d'Interesse Culturale (poligoni, la tutela vera)
  ['monumenti',  'OPENDATA/Turismo/MapServer/202', ['gid', 'nombre', 'ruta']],
  ['bic',        'OPENDATA/UrbanismoEInfraestructuras/MapServer/277', ['nombre', 'ficha']],
  ['brl',        'OPENDATA/UrbanismoEInfraestructuras/MapServer/278', ['nombre', 'ficha']],
];

for (const [nome, servizio, campi] of LAYER) {
  const f = await scaricaLayer(servizio, { bbox, campi });
  await fs.writeFile(path.join(outDir, `${nome}.json`), JSON.stringify({ servizio, bbox, scaricato: new Date().toISOString(), features: f }));
  console.log(`  ${nome.padEnd(10)} ${String(f.length).padStart(5)} elementi`);
}
