/**
 * linee-bus-cli.mjs — i tracciati delle linee EMT, per far seguire ai bus la
 * loro strada.
 *
 * Il feed dei bus da' un punto ogni 20-30 secondi. Fra due punti il viewer
 * doveva indovinare la strada, e prendeva la piu' breve sul grafo stradale:
 * spesso non era quella della linea, e uno su sei tornava in retta. Il comune
 * pubblica pero' anche il tracciato di ogni linea (layer "Ruta" del servizio
 * Seguimiento_EMT), diviso in tratti fra due fermate, ciascuno nel verso di
 * marcia: id_tramo = <da><a>, due codici di 9 caratteri (P... le fermate,
 * L... i punti di passaggio). Messi in fila formano una piccola rete
 * orientata per linea, e fra due osservazioni il bus percorre quella.
 *
 * Uso: node src/linee-bus-cli.mjs [--chunk ciutat-vella]
 * Scrive out/viewer/linee-bus.json. Licenza dei dati: CC BY 4.0, Ajuntament
 * de València.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { utm30ToWgs84, wgs84ToEcef, worldFromEcef, mapFromLatLon } from './viewer/geo.js';
import { scaricaLayer } from './geoportal.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const chunk = arg('chunk', 'ciutat-vella');
const t0 = Date.now();
const passo = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`);

const SERVIZIO = 'EMT/Seguimiento_EMT/MapServer';
const MARGINE_M = 600;           // oltre il ritaglio: il bus che entra deve sapere da dove viene

const rete = path.join('out', chunk, 'rete');
const frame = JSON.parse(await fs.readFile('out/viewer/geo.json', 'utf8'));
const bbox = JSON.parse(await fs.readFile(path.join(rete, 'assi.json'), 'utf8')).bbox;
const area = [bbox[0] - MARGINE_M, bbox[1] - MARGINE_M, bbox[2] + MARGINE_M, bbox[3] + MARGINE_M];

// --- quota del suolo, come in metro-cli ---
const gm = JSON.parse(await fs.readFile('out/viewer/ground.json', 'utf8'));
const gbuf = await fs.readFile('out/viewer/ground.bin');
const G = new Uint16Array(gbuf.buffer, gbuf.byteOffset, gbuf.byteLength / 2);
let ultimaQuota = gm.baseM;
function quota(e, n) {
  const x = Math.round((e - gm.eLo) / gm.stepM), y = Math.round((gm.nHi - n) / gm.stepM);
  if (x >= 0 && y >= 0 && x < gm.cols && y < gm.rows) {
    const v = G[y * gm.cols + x];
    if (v) ultimaQuota = v / gm.unitsPerMeter + gm.baseM;
  }
  return ultimaQuota;
}

// --- quali layer sono tracciati, e di che linea ---
const info = await fetch(`https://geoportal.valencia.es/server/rest/services/${SERVIZIO}?f=json`,
  { headers: { 'User-Agent': 'small-vlc/0.1 (mappa illustrata)' }, signal: AbortSignal.timeout(60_000) }).then((r) => r.json());
const perId = new Map(info.layers.map((l) => [l.id, l]));
const rute = info.layers.filter((l) => l.name === 'Ruta').map((l) => {
  const padre = perId.get(l.parentLayerId)?.name ?? '';
  return { id: l.id, linea: padre.replace(/^L[ií]nea\s*/i, '').trim() };
}).filter((r) => r.linea);
passo(`${rute.length} linee con tracciato`);

const linee = {};
let tratti = 0, punti = 0;
const coda = [...rute];
async function lavora() {
  for (let r; (r = coda.shift());) {
    let f;
    try {
      f = await scaricaLayer(`${SERVIZIO}/${r.id}`, { bbox: area, campi: ['id_tramo'] });
    } catch (e) { passo(`linea ${r.linea}: ${e.message}`); continue; }
    if (!f.length) continue;
    const lista = [];
    for (const x of f) {
      const id = x.attributes.id_tramo ?? '';
      const pts = (x.geometry?.paths ?? []).flat();
      if (id.length !== 18 || pts.length < 2) continue;
      const en = [], px = [], d = [];
      for (const [ux, uy] of pts) {
        const { lat, lon } = utm30ToWgs84(ux, uy);
        const w = worldFromEcef(frame, wgs84ToEcef(lat, lon, 0));
        const q = mapFromLatLon(frame, lat, lon, quota(w[0], w[1]));
        en.push(Math.round(w[0] * 10) / 10, Math.round(w[1] * 10) / 10);
        px.push(Math.round(q.x), Math.round(q.y));
        d.push(Math.round(q.depth * 10) / 10);
      }
      lista.push({ da: id.slice(0, 9), a: id.slice(9), en, px, d });
      punti += en.length / 2;
    }
    linee[r.linea] = lista;
    tratti += lista.length;
  }
}
await Promise.all([lavora(), lavora(), lavora(), lavora()]);
passo(`${Object.keys(linee).length} linee passano dal ritaglio: ${tratti} tratti, ${punti} punti`);

// --- controllo: i tratti sono davvero nel verso di marcia? ---
// la fine di un tratto deve coincidere con l'inizio di quello che parte dal suo
// punto d'arrivo; se coincide l'inizio, il tratto e' disegnato al contrario
let dritti = 0, rovesci = 0;
for (const lista of Object.values(linee)) {
  const daPunto = new Map();
  for (const t of lista) { if (!daPunto.has(t.da)) daPunto.set(t.da, []); daPunto.get(t.da).push(t); }
  for (const t of lista) {
    const dopo = daPunto.get(t.a);
    if (!dopo) continue;
    const n = t.en.length;
    const fine = [t.en[n - 2], t.en[n - 1]], ini = [t.en[0], t.en[1]];
    const s = dopo[0].en;
    if (Math.hypot(fine[0] - s[0], fine[1] - s[1]) < 15) dritti++;
    else if (Math.hypot(ini[0] - s[0], ini[1] - s[1]) < 15) rovesci++;
  }
}
passo(`verso dei tratti: ${dritti} giusti, ${rovesci} al contrario`);

const out = { fonte: 'Ajuntament de València, geoportal (EMT/Seguimiento_EMT, Ruta), CC BY 4.0', generato: new Date().toISOString(), linee };
const testo = JSON.stringify(out);
await fs.writeFile('out/viewer/linee-bus.json', testo);
passo(`linee-bus.json: ${Math.round(testo.length / 1024)} KB`);
