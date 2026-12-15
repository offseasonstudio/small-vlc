/**
 * metro-cli.mjs — metro e tram di Metrovalencia, pronti per il viewer.
 *
 * Small SF fa muovere i tram di Muni all'orario; qui si fa lo stesso con
 * Metrovalencia (FGV), dal suo feed GTFS: linee, fermate, tracciati e
 * l'orario di ogni corsa. Il viewer non ha bisogno di nient'altro per sapere
 * dove si trova ogni treno in un qualunque istante: la posizione e' quella
 * che l'orario dice, fra la partenza da una fermata e l'arrivo alla seguente.
 *
 * Cosa produce, in out/viewer/metro.json:
 *   - i PERCORSI: ogni sequenza di fermate di una linea, ritagliata sulla
 *     mappa (piu' una fermata prima e una dopo, perche' un treno deve poter
 *     entrare e uscire dal bordo), proiettata in pixel di mappa a livello
 *     strada;
 *   - le CORSE che passano di qui, con gli orari alle fermate del ritaglio;
 *   - il CALENDARIO: quali servizi viaggiano in quale giorno;
 *   - STAZIONI e ACCESSI (le bocche della metro) dal geoportale del comune.
 *
 * Sotto o sopra terra. Nel centro di Valencia la metro e' tutta in galleria;
 * all'aperto ci sono solo le linee del tram (4, 6, 8). Il GTFS non lo dice,
 * quindi si dichiara qui. Le gallerie si disegnano a livello della strada,
 * non alla loro profondita' vera: in una vista obliqua una galleria a 15 m
 * sotto terra cadrebbe 100 m piu' in basso sul disegno, sotto isolati che non
 * c'entrano. A livello della strada si legge come una mappa della metro
 * stesa sulla citta', che e' quello che serve.
 *
 * I tracciati del GTFS sono approssimati (qualche decina di punti per linea
 * intera), ma dentro la mappa seguono le strade sotto cui corrono le gallerie;
 * li si arrotonda un poco perche' le curve non sembrino spigoli.
 *
 * Fonti: GTFS di Metrovalencia (FGV); geoportale dell'Ajuntament de València
 * (CC BY 4.0) per stazioni e accessi.
 *
 * Uso: node src/metro-cli.mjs [--chunk ciutat-vella] [--aggiorna]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { utm30ToWgs84, wgs84ToEcef, worldFromEcef, mapFromLatLon } from './viewer/geo.js';
import { scaricaLayer } from './geoportal.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const chunk = arg('chunk', 'ciutat-vella');
const t0 = Date.now();
const passo = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`);

const URL_GTFS = 'https://www.metrovalencia.es/google_transit_feed/google_transit.zip';
const SUPERFICIE = new Set(['4', '6', '8']);       // le linee del tram; le altre qui sono in galleria
const MARGINE = 2500;                                // px di mappa oltre il bordo (250 m)
const GIORNI = 60;                                   // quanti giorni di calendario si tengono

const rete = path.join('out', chunk, 'rete');
const frame = JSON.parse(await fs.readFile('out/viewer/geo.json', 'utf8'));
const assi = JSON.parse(await fs.readFile(path.join(rete, 'assi.json'), 'utf8'));
const bbox = assi.bbox;

// --- quota del suolo, per proiettare a livello strada ---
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
  return ultimaQuota;      // fuori dalla griglia: la quota dell'ultimo punto noto, la citta' e' piatta
}
function proietta(lat, lon) {
  const w = worldFromEcef(frame, wgs84ToEcef(lat, lon, 0));
  const p = mapFromLatLon(frame, lat, lon, quota(w[0], w[1]));
  return [p.x, p.y, p.depth];
}
const nelRitaglio = ([x, y]) => x > -MARGINE && y > -MARGINE && x < frame.W + MARGINE && y < frame.H + MARGINE;

// --- il feed ---
const dirGtfs = path.join(rete, 'gtfs-metrovalencia');
const zip = path.join(rete, 'gtfs-metrovalencia.zip');
let haZip = await fs.stat(zip).then(() => true, () => false);
if (!haZip || process.argv.includes('--aggiorna')) {
  passo('scarico il GTFS di Metrovalencia');
  const r = await fetch(URL_GTFS, { headers: { 'User-Agent': 'small-vlc/0.1 (mappa illustrata)' }, signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`GTFS: HTTP ${r.status}`);
  await fs.writeFile(zip, Buffer.from(await r.arrayBuffer()));
  await fs.rm(dirGtfs, { recursive: true, force: true });
}
if (!await fs.stat(dirGtfs).then(() => true, () => false)) {
  await fs.mkdir(dirGtfs, { recursive: true });
  execFileSync('unzip', ['-oq', zip, '-d', dirGtfs]);
}
async function csv(nome) {
  const testo = (await fs.readFile(path.join(dirGtfs, nome), 'utf8')).replace(/^﻿/, '').replace(/\r/g, '').trim();
  const [testa, ...righe] = testo.split('\n');
  const k = testa.split(',').map((s) => s.trim());
  // nessun campo del feed contiene virgole fra virgolette: basta lo split
  return righe.map((l) => { const v = l.split(','); const o = {}; k.forEach((n, i) => { o[n] = (v[i] ?? '').trim(); }); return o; });
}
const secondi = (hms) => { const [h, m, s] = hms.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };

const [stops, routes, trips, shapesRighe, calDate, cal] = await Promise.all(
  ['stops.txt', 'routes.txt', 'trips.txt', 'shapes.txt', 'calendar_dates.txt', 'calendar.txt'].map(csv));
passo(`feed: ${routes.length} varianti di linea, ${trips.length} corse, ${stops.length} fermate`);

// --- calendario: per ogni giorno, i servizi che viaggiano ---
const oggi = new Date();
const giorno = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
const finestra = [];
for (let i = -1; i <= GIORNI; i++) finestra.push(giorno(new Date(oggi.getTime() + i * 86400_000)));
const calendario = Object.fromEntries(finestra.map((g) => [g, new Set()]));
const NOMI_GIORNO = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
for (const c of cal) {
  for (const g of finestra) {
    if (g < c.start_date || g > c.end_date) continue;
    const d = new Date(`${g.slice(0, 4)}-${g.slice(4, 6)}-${g.slice(6)}T12:00:00Z`);
    if (c[NOMI_GIORNO[d.getUTCDay()]] === '1') calendario[g].add(c.service_id);
  }
}
for (const c of calDate) {
  if (!calendario[c.date]) continue;
  if (c.exception_type === '1') calendario[c.date].add(c.service_id); else calendario[c.date].delete(c.service_id);
}
const serviziUsati = new Set(Object.values(calendario).flatMap((s) => [...s]));
passo(`calendario: ${finestra.length} giorni, ${serviziUsati.size} servizi`);

// --- fermate e tracciati, proiettati ---
const fermata = new Map(stops.map((s) => [s.stop_id, { ...s, p: proietta(+s.stop_lat, +s.stop_lon) }]));
const forme = new Map();
for (const r of shapesRighe) {
  let f = forme.get(r.shape_id);
  if (!f) forme.set(r.shape_id, (f = []));
  f.push([+r.shape_pt_sequence, +r.shape_pt_lat, +r.shape_pt_lon]);
}
for (const [id, f] of forme) forme.set(id, f.sort((a, b) => a[0] - b[0]).map(([, la, lo]) => proietta(la, lo)));

const linea = new Map(routes.map((r) => [r.route_id, r]));

// --- le sequenze di fermate: una per (linea, tracciato, fermate) ---
passo('leggo gli orari (300 mila righe)');
const orari = new Map();          // trip_id -> [[seq, stop, arr, dep]]
{
  const testo = (await fs.readFile(path.join(dirGtfs, 'stop_times.txt'), 'utf8')).replace(/\r/g, '');
  const righe = testo.split('\n');
  const k = righe[0].replace(/^﻿/, '').split(',').map((s) => s.trim());
  const [iT, iA, iD, iS, iQ] = ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'].map((n) => k.indexOf(n));
  for (let i = 1; i < righe.length; i++) {
    if (!righe[i]) continue;
    const v = righe[i].split(',');
    let o = orari.get(v[iT]);
    if (!o) orari.set(v[iT], (o = []));
    o.push([+v[iQ], v[iS].trim(), secondi(v[iA].trim()), secondi(v[iD].trim())]);
  }
}

/** posa le fermate lungo il tracciato: distanza progressiva di ciascuna */
function posa(pts, ids) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const dist = [];
  let da = 0;
  for (const id of ids) {
    const [x, y] = fermata.get(id).p;
    let best = Infinity, bd = cum[da], bi = da;
    // si cerca solo in avanti: una linea che passa due volte vicino allo
    // stesso punto non deve far tornare indietro la fermata
    for (let i = da; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const L2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / L2));
      const q = Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y);
      if (q < best) { best = q; bd = cum[i] + t * Math.sqrt(L2); bi = i; }
    }
    dist.push(bd); da = bi;
  }
  return { cum, dist };
}

/** il pezzo di polilinea fra due distanze, con le distanze rifatte da zero */
function taglia(pts, cum, a, b) {
  const out = [];
  const punto = (s) => {
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const L = cum[i + 1] - cum[i] || 1, t = Math.max(0, Math.min(1, (s - cum[i]) / L));
    return pts[i].map((v, k) => v + (pts[i + 1][k] - v) * t);
  };
  out.push(punto(a));
  for (let i = 0; i < pts.length; i++) if (cum[i] > a && cum[i] < b) out.push(pts[i]);
  out.push(punto(b));
  return out;
}

/** due passate di Chaikin: gli spigoli del tracciato diventano curve */
// Chaikin taglia un quarto di ogni lato: su lati lunghi centinaia di metri
// (il tram 4 ha pochi punti) si portava via la curva e la fermata con lei,
// e il tram passava a 100 m da Pont de Fusta. Qui il taglio non supera
// TAGLIO pixel: gli angoli diventano curve di una ventina di metri e i
// rettilinei restano dove sono.
const TAGLIO = 200;
function arrotonda(pts) {
  let p = pts;
  for (let k = 0; k < 2; k++) {
    const q = [p[0]];
    for (let i = 1; i < p.length - 1; i++) {
      const a = p[i - 1], b = p[i], c = p[i + 1];
      const la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const ta = la ? Math.min(0.25, TAGLIO / (k + 1) / la) : 0, tc = lc ? Math.min(0.25, TAGLIO / (k + 1) / lc) : 0;
      q.push(b.map((v, j) => v + (a[j] - v) * ta), b.map((v, j) => v + (c[j] - v) * tc));
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  return p;
}

const percorsi = [], chiavePercorso = new Map(), corse = [];
let corseViste = 0;
for (const t of trips) {
  if (!serviziUsati.has(t.service_id)) continue;
  const o = orari.get(t.trip_id);
  const r = linea.get(t.route_id);
  if (!o || !r) continue;
  o.sort((a, b) => a[0] - b[0]);
  const ids = o.map((x) => x[1]);
  const chiave = `${r.route_short_name}|${t.shape_id}|${ids.join('-')}`;
  let p = chiavePercorso.get(chiave);
  if (p === undefined) {
    p = null;
    const dentro = ids.map((id) => nelRitaglio(fermata.get(id).p));
    const primo = dentro.indexOf(true), ultimo = dentro.lastIndexOf(true);
    let forma = forme.get(t.shape_id);
    // Il feed ha tracciati al contrario (la linea 10 per Natzaret usa quello
    // che parte da Natzaret): si orienta il tracciato sulle fermate estreme.
    if (forma) {
      const [ax, ay] = fermata.get(ids[0]).p, [bx, by] = fermata.get(ids[ids.length - 1]).p;
      const [sx, sy] = forma[0], [ex, ey] = forma[forma.length - 1];
      if (Math.hypot(ax - ex, ay - ey) + Math.hypot(bx - sx, by - sy) < Math.hypot(ax - sx, ay - sy) + Math.hypot(bx - ex, by - ey)) forma = [...forma].reverse();
    }
    if (primo >= 0 && forma) {
      const i0 = Math.max(0, primo - 1), i1 = Math.min(ids.length - 1, ultimo + 1);
      const { cum, dist } = posa(forma, ids);
      if (dist[i1] > dist[i0]) {
        const pezzo = arrotonda(taglia(forma, cum, dist[i0], dist[i1]));
        const c2 = [0];
        for (let i = 1; i < pezzo.length; i++) c2.push(c2[i - 1] + Math.hypot(pezzo[i][0] - pezzo[i - 1][0], pezzo[i][1] - pezzo[i - 1][1]));
        // le fermate si ripongono sul tracciato arrotondato, che e' un poco piu' corto
        const k = c2[c2.length - 1] / (dist[i1] - dist[i0]);
        p = percorsi.length;
        percorsi.push({
          linea: r.route_short_name,
          verso: t.trip_headsign,
          i0, i1,
          fermate: ids.slice(i0, i1 + 1),
          dist: dist.slice(i0, i1 + 1).map((d) => Math.round((d - dist[i0]) * k)),
          pts: pezzo.flatMap(([x, y]) => [Math.round(x), Math.round(y)]),
          d: pezzo.map(([, , d]) => Math.round(d * 10) / 10),
        });
      }
    }
    chiavePercorso.set(chiave, p);
  }
  if (p === null) continue;
  const P = percorsi[p];
  const tempi = [];
  for (let i = P.i0; i <= P.i1; i++) tempi.push(o[i][2], o[i][3]);
  corse.push([p, t.service_id, ...tempi]);
  corseViste++;
}
for (const P of percorsi) { delete P.i0; delete P.i1; }
passo(`${percorsi.length} percorsi e ${corse.length} corse passano dalla mappa`);

// --- le linee che si vedono ---
const linee = {};
for (const P of percorsi) {
  if (linee[P.linea]) continue;
  // Il feed da' colori diversi alle varianti della stessa linea, e per la 5
  // e la 9 sbaglia proprio (viola e verde chiaro). Si usano i colori di linea
  // del modulo Wikipedia "Adjacent stations/Metrovalencia", che coincidono con
  // la segnaletica; il piu' frequente nel feed resta solo come ripiego.
  const conta = {};
  for (const x of routes) if (x.route_short_name === P.linea) conta[x.route_color] = (conta[x.route_color] || 0) + 1;
  const freq = Object.entries(conta).sort((a, b) => b[1] - a[1])[0]?.[0] || '888888';
  const UFFICIALI = { 1: 'E1A92A', 2: 'B3257D', 3: 'C41833', 4: '1E4B90', 5: '068E63',
    6: '7657AA', 7: 'DA7A18', 8: '52BACC', 9: 'A16E42', 10: 'B3CB6D' };
  linee[P.linea] = { colore: `#${UFFICIALI[P.linea] ?? freq}`, tram: SUPERFICIE.has(P.linea), galleria: !SUPERFICIE.has(P.linea) };
}

// --- stazioni e accessi, dal geoportale ---
let stazioniGeo = [], bocche = [];
try {
  stazioniGeo = await scaricaLayer('OPENDATA/Trafico/MapServer/221', { bbox });
  bocche = await scaricaLayer('OPENDATA/Trafico/MapServer/220', { bbox });
} catch (e) { passo(`geoportale: ${e.message}, uso solo le fermate del GTFS`); }
const daUtm = (g) => { const { lat, lon } = utm30ToWgs84(g.x, g.y); return proietta(lat, lon); };
const usate = new Set(percorsi.flatMap((P) => P.fermate));
const stazioni = [];
for (const id of usate) {
  const f = fermata.get(id);
  const [x, y] = f.p;
  if (x < 0 || y < 0 || x >= frame.W || y >= frame.H) continue;   // solo quelle sulla mappa
  // il punto del comune e' l'atrio della stazione; quello del GTFS a volte il binario
  const g = stazioniGeo.find((s) => s.attributes.codigo === id);
  const q = g ? daUtm(g.geometry) : f.p;
  const lineeQui = [...new Set(percorsi.filter((P) => P.fermate.includes(id)).map((P) => P.linea))].sort((a, b) => a - b);
  stazioni.push({ id, nome: f.stop_name, x: Math.round(q[0]), y: Math.round(q[1]), d: Math.round(q[2] * 10) / 10, linee: lineeQui });
}
const bocchePx = bocche.map((b) => { const q = daUtm(b.geometry); return { x: Math.round(q[0]), y: Math.round(q[1]), d: Math.round(q[2] * 10) / 10, stazione: b.attributes.idparada, nome: b.attributes.denominacion }; })
  .filter((b) => b.x >= 0 && b.y >= 0 && b.x < frame.W && b.y < frame.H);
passo(`${stazioni.length} stazioni e ${bocchePx.length} accessi sulla mappa`);

const calOut = {};
for (const [g, s] of Object.entries(calendario)) calOut[g] = [...s];
const out = {
  fonte: 'Metrovalencia (FGV), GTFS; Ajuntament de València (CC BY 4.0)',
  generato: new Date().toISOString(),
  feed: (await fs.stat(zip)).mtime.toISOString(),
  linee, stazioni, bocche: bocchePx, percorsi, calendario: calOut, corse,
};
const testo = JSON.stringify(out);
await fs.writeFile('out/viewer/metro.json', testo);
passo(`metro.json: ${(testo.length / 1024).toFixed(0)} KB, linee ${Object.keys(linee).join(' ')}`);
