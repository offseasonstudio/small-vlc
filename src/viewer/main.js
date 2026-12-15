/**
 * main.js — mette insieme il viewer e i layer.
 *
 * Niente framework, come Small SF: questo e' un canvas che deve ridisegnarsi
 * 60 volte al secondo sopra una piramide di tile, e un framework qui sarebbe
 * peso morto. Un modulo per layer, e questo file li orchestra.
 */

import { Transit } from './transit.js';
import { caricaGrafo, disegnaGrafo } from './graph.js';
import { Rete } from './rete.js';
import { Agenti } from './agenti.js';
import { Notte } from './notte.js';
import { Traffico, NOMI as NOMI_TRAFFICO } from './traffico.js';
import { Sagome, DIR as DIR_SAGOME } from './sagome.js';
import { Punti } from './punti.js';
import { Metro } from './metro.js';
import { LineeBus } from './lineebus.js';

const q = (s) => document.querySelector(s);

// ---------------------------------------------------------------------------
// dati: il frame che ha disegnato la mappa, e la quota del suolo
// ---------------------------------------------------------------------------
// Tutto quello che si aspetta va caricato QUI, prima di creare la mappa: un
// await dopo OpenSeadragon(...) puo' far perdere l'evento 'open', e allora il
// disegno non parte mai (e' successo con aree.json).
const [geo, gmeta, gbuf, dmeta, dbuf, aree, datiPunti, datiMetro, datiLinee] = await Promise.all([
  fetch('geo.json').then((r) => r.json()),
  fetch('ground.json').then((r) => r.json()),
  fetch('ground.bin').then((r) => r.arrayBuffer()),
  fetch('depth.json').then((r) => r.json()),
  fetch('depth.bin').then((r) => r.arrayBuffer()),
  fetch('aree.json').then((r) => (r.ok ? r.json() : { aree: [] })).then((j) => j.aree).catch(() => []),
  fetch('punti.json').then((r) => (r.ok ? r.json() : { punti: [] })).catch(() => ({ punti: [] })),
  fetch('metro.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
  fetch('linee-bus.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
]);
const suoloGriglia = new Uint16Array(gbuf);
const grafo = await caricaGrafo();
let mostraGrafo = new URLSearchParams(location.search).has('grafo');
addEventListener('keydown', (ev) => { if (ev.key === 'g' || ev.key === 'G') mostraGrafo = !mostraGrafo; });
const depthGriglia = new Uint16Array(dbuf);

/**
 * Profondita' della prima superficie in quel pixel di mappa, cioe' quanto e'
 * lontano dalla camera il tetto (o l'asfalto) che si vede li'. null dove il
 * render non ha scritto niente: cielo, o fuori dai tile.
 */
function profonditaScena(x, y) {
  const gx = Math.round(x / dmeta.stepPx), gy = Math.round(y / dmeta.stepPx);
  if (gx < 0 || gy < 0 || gx >= dmeta.cols || gy >= dmeta.rows) return null;
  const v = depthGriglia[gy * dmeta.cols + gx];
  return v ? v / dmeta.unitsPerMeter + dmeta.baseM : null;
}

/**
 * Quanto si vede un veicolo che sta a profondita' `mia` nel pixel (x,y).
 *
 * Se davanti a lui c'e' una superficie piu' vicina, e' dietro un palazzo. Non
 * lo cancello del tutto: resta un fantasma, perche' sparire di colpo mentre
 * passa dietro un angolo si nota piu' di un velo. La tolleranza assorbe
 * l'altezza del veicolo, il passo della griglia e il fatto che la posizione
 * disegnata e' interpolata.
 *
 * Misurato su Ciutat Vella: il 71% dei bus ha qualcosa davanti. Non e' una
 * taratura sbagliata -- i bus piu' visibili stanno a 0,5 m dalla superficie,
 * cioe' esattamente in strada, e un errore costante li sposterebbe tutti.
 * E' la geometria: a 45 gradi un palazzo di 18 m nasconde una striscia di
 * 18 m, e le strade qui sono piu' strette. Per questo il fantasma non scende
 * sotto 0,22: con l'occlusione piena il layer sarebbe quasi vuoto, e un bus
 * che si intuisce dietro un isolato dice la verita' meglio di uno assente.
 */
const TOLLERANZA_M = 4;
function visibilita(x, y, mia) {
  const scena = profonditaScena(x, y);
  // il render non ha scritto niente: e' fuori dalla mappa disegnata (il grafo
  // copre tutto il rettangolo, le tile no). Li' non c'e' niente da mostrare:
  // prima ci comparivano bus, auto e lampioni sul nero.
  if (scena === null) return 0;
  const dietro = mia - scena - TOLLERANZA_M;
  if (dietro <= 0) return 1;
  return Math.max(0.22, 1 - dietro / 14);
}

/** quota del suolo in metri ellissoidici, da est/nord nel frame locale. */
function suolo(est, nord) {
  const x = Math.round((est - gmeta.eLo) / gmeta.stepM);
  const y = Math.round((gmeta.nHi - nord) / gmeta.stepM);
  if (x < 0 || y < 0 || x >= gmeta.cols || y >= gmeta.rows) return null;
  const v = suoloGriglia[y * gmeta.cols + x];
  return v ? v / gmeta.unitsPerMeter + gmeta.baseM : null;
}

// ---------------------------------------------------------------------------
// la mappa
// ---------------------------------------------------------------------------
const viewer = OpenSeadragon({
  id: 'osd',
  prefixUrl: 'https://cdn.jsdelivr.net/npm/openseadragon@5.0.1/build/openseadragon/images/',
  tileSources: 'mappa.dzi',
  showNavigator: true,
  navigatorPosition: 'BOTTOM_RIGHT',
  navigatorSizeRatio: 0.11,
  maxZoomPixelRatio: 2,
  visibilityRatio: 1,
  constrainDuringPan: true,
  animationTime: 0.6,
  springStiffness: 7,
  gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
});

// ---------------------------------------------------------------------------
// i bus
// ---------------------------------------------------------------------------
const rete = new Rete(grafo, geo);
// fra due osservazioni il bus segue il tracciato della sua linea
const transit = new Transit(geo, suolo, rete, datiLinee ? new LineeBus(datiLinee) : null);
const parametri = new URLSearchParams(location.search);
const traffico = new Traffico(rete, geo, grafo.bbox);
const sagome = new Sagome(rete.J);
sagome.dir = DIR_SAGOME;
const agenti = new Agenti(rete, { scalaPopolazione: Number(parametri.get('folla') ?? 1), aree, traffico, sagome });
traffico.alCambio = () => agenti.ripesaAuto();
traffico.avvia();
setInterval(() => {
  const el = q('#traffico');
  if (!traffico.quando) { el.textContent = traffico.errore ? 'non risponde' : '—'; return; }
  const c = traffico.conteggio();
  el.textContent = [1, 2, 3].filter((i) => c[i]).map((i) => `${c[i]} ${NOMI_TRAFFICO[i]}`).join(' · ') || 'tutto fluido';
  el.title = `${c[0]} tratti fluidi, ${c[1]} densi, ${c[2]} congestionati, ${c[3]} chiusi, ${c[4]} senza dati; ` +
    `${traffico.agganciati} archi del grafo agganciati. Aggiornato alle ${new Date(traffico.quando).toLocaleTimeString('it-IT')}`;
}, 1000);
// ---------------------------------------------------------------------------
// i punti d'interesse storici
// ---------------------------------------------------------------------------
const punti = new Punti(datiPunti, q('#scheda'));
// metro e tram: dall'orario, all'ora (vera o simulata) di Valencia
const metro = datiMetro ? new Metro(datiMetro) : null;
q('#nPunti').textContent = `${punti.punti.length} · ${punti.punti.filter((p) => p.wiki).length} con scheda`;
{
  const osd = q('#osd');
  const dove = (ev) => { const r = osd.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  osd.addEventListener('pointermove', (ev) => {
    const st = metro?.colpito(...dove(ev)) ?? null;
    if (metro) metro.sotto = st;
    punti.sotto = !st && punti.mostra ? punti.colpito(...dove(ev)) : null;
    osd.classList.toggle('puntabile', !!(punti.sotto || st));
  });
  // OpenSeadragon mangia il click, ma non il pointerup: si distingue un clic
  // da un trascinamento guardando quanto si e' mosso il puntatore
  let giu = null;
  osd.addEventListener('pointerdown', (ev) => { giu = dove(ev); });
  osd.addEventListener('pointerup', (ev) => {
    const su = dove(ev);
    if (!giu || Math.hypot(su[0] - giu[0], su[1] - giu[1]) > 5) { giu = null; return; }
    giu = null;
    // la stazione vince sul monumento: il segnale e' piu' piccolo e sta sopra
    const st = metro?.colpito(...su);
    if (st) { punti.aperto = null; metro.apri(st, notte.tempo()); return; }
    if (metro) metro.aperta = null;
    const p = punti.mostra && punti.colpito(...su);
    if (p) punti.apri(p); else punti.chiudi();
  });
  addEventListener('keydown', (ev) => {
    if (ev.key === 'p' || ev.key === 'P') { punti.mostra = !punti.mostra; if (!punti.mostra) punti.chiudi(); }
    if (ev.key === 'Escape') { punti.chiudi(); metro?.chiudi(); }
    if ((ev.key === 'm' || ev.key === 'M') && metro) { metro.mostra = !metro.mostra; if (!metro.mostra) metro.chiudi(); }
  });
}

const notte = new Notte(rete, { tinta: q('#tinta'), luci: q('#luci'), ora: parametri.get('ora'),
  finestre: { frame: geo, dmeta, depth: depthGriglia, suolo } });
addEventListener('keydown', (ev) => {
  if (ev.key === 't' || ev.key === 'T') { notte.lapso = !notte.lapso; if (!notte.lapso) notte.sfasamento = parametri.get('ora') ? notte.sfasamento : 0; }
});
const FASI = { giorno: 'giorno', tramonto: 'tramonto', crepuscolo: 'crepuscolo', notte: 'notte' };
setInterval(() => {
  const st = notte.stato;
  q('#fase').textContent = FASI[st.fase] + (notte.lapso ? ' ⏩' : notte.sfasamento ? ' (simulata)' : '');
  q('#ora').textContent = `${st.ora} · sole ${Math.round(st.alt)}°`;
}, 250);
let ultimoDato = 0, riassunto = null, inPanne = false;

let etaDati = null, orologioStrano = false;

async function chiediBus() {
  try {
    const r = await fetch('api/bus', { cache: 'no-store' });
    const j = await r.json();
    if (j.errore) throw new Error(j.errore);
    riassunto = transit.aggiorna(j.bus);
    ultimoDato = j.quando;
    etaDati = j.etaMediana;
    orologioStrano = !!j.orologioStrano;
    inPanne = false;
  } catch {
    inPanne = true;
  }
  mostraStato();
}

function mostraStato() {
  const dentro = [...transit.veicoli.values()].filter((v) => {
    const p = transit.posizione(v);
    return p.x >= 0 && p.y >= 0 && p.x < geo.W && p.y < geo.H;
  }).length;
  q('#nBus').textContent = inPanne ? 'feed muto' : dentro;
  q('#nSeg').textContent = riassunto ? `${riassunto.inseguiti}/${riassunto.flotta}` : '—';
  q('#spia').classList.toggle('spento', inPanne);
  aggiornaEta();
}

setInterval(() => {
  const c = agenti.conta;
  q('#nAuto').textContent = c.auto;
  q('#nBici').textContent = `${c.bici} · ${c.patinete}`;
  q('#nPersone').textContent = c.pedone + c.parco;
  if (metro) q('#nMetro').textContent = metro.mostra ? metro.inVista : 'nascosti';
}, 1000);

/**
 * Quanto e' vecchio il dato. Si somma l'eta' che aveva quando il server l'ha
 * preso e il tempo passato da allora: due pezzi misurati, nessuno dedotto
 * dall'orologio del feed, che si e' gia' dimostrato inaffidabile.
 */
function aggiornaEta() {
  if (!ultimoDato) { q('#eta').textContent = '—'; return; }
  const daNoi = Math.round((Date.now() - ultimoDato) / 1000);
  const s = daNoi + (etaDati ?? 0);
  const testo = s < 15 ? 'adesso' : s < 90 ? `${s} s fa` : `${Math.round(s / 60)} min fa`;
  q('#eta').textContent = orologioStrano ? `${testo} *` : testo;
  q('#eta').title = orologioStrano
    ? 'il feed ha un orologio sfasato: eta stimata correggendo lo scarto'
    : '';
}
setInterval(aggiornaEta, 1000);

// ---------------------------------------------------------------------------
// il disegno
// ---------------------------------------------------------------------------
const tela = q('#sopra');
const ctx = tela.getContext('2d');

function misura() {
  const dpr = window.devicePixelRatio || 1;
  const r = viewer.element.getBoundingClientRect();
  tela.width = Math.round(r.width * dpr);
  tela.height = Math.round(r.height * dpr);
  tela.style.width = `${r.width}px`;
  tela.style.height = `${r.height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  notte.misura(r.width, r.height, dpr);
}
addEventListener('resize', misura);
viewer.addHandler('open', misura);

/** pixel di mappa -> pixel nella finestra. */
function suSchermo(x, y) {
  const vp = viewer.viewport.imageToViewportCoordinates(x, y);
  return viewer.viewport.viewportToViewerElementCoordinates(vp);
}

/** quanti pixel di finestra vale un pixel di mappa, adesso. */
function scala() {
  const a = suSchermo(0, 0), b = suSchermo(1000, 0);
  return Math.hypot(b.x - a.x, b.y - a.y) / 1000;
}

const COLORE_LINEA = (linea) => {
  // tinta stabile per linea, cosi' la stessa linea ha sempre lo stesso colore
  let h = 0;
  for (const c of String(linea)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 72% 56%)`;
};

let ultimoFotogramma = 0;
function disegna() {
  if (!viewer.world.getItemCount()) { requestAnimationFrame(disegna); return; }
  const w = tela.width / (window.devicePixelRatio || 1);
  const h = tela.height / (window.devicePixelRatio || 1);
  ctx.clearRect(0, 0, w, h);

  const s = scala();
  const adesso = Date.now();
  if (mostraGrafo) { disegnaGrafo(ctx, grafo, suSchermo, w, h, s, visibilita); traffico.disegna(ctx, suSchermo(0, 0), s, visibilita); }

  // la citta': un passo di simulazione per fotogramma, poi il disegno
  const dt = ultimoFotogramma ? (adesso - ultimoFotogramma) / 1000 : 0;
  ultimoFotogramma = adesso;
  notte.aggiorna(adesso, dt);
  agenti.sfasamento = notte.sfasamento;
  agenti.passo(dt, adesso);
  agenti.disegna(ctx, suSchermo, w, h, s, visibilita, adesso);
  // un bus e' lungo 12 m = 120 px di mappa. Sotto una certa scala e' un punto.
  const lungo = 120 * s;
  const grande = lungo > 9;
  const fari = agenti.fari;

  for (const { v, p, d } of transit.inMovimento(adesso)) {
    if (p.x < 0 || p.y < 0 || p.x >= geo.W || p.y >= geo.H) continue;
    const e = suSchermo(p.x, p.y);
    if (e.x < -60 || e.y < -60 || e.x > w + 60 || e.y > h + 60) continue;

    const vis = visibilita(p.x, p.y, d);
    if (vis <= 0) continue;                       // fuori dalla mappa disegnata
    ctx.globalAlpha = vis;
    { const ang = transit.verso(v, adesso);       // fari: mezzo bus = 6 m
      if (ang !== null && vis > 0.5) fari.push(e.x, e.y, Math.cos(ang) * 60 * s, Math.sin(ang) * 60 * s, 1); }
    const col = COLORE_LINEA(v.linea);
    const r = Math.max(3.2, Math.min(9, lungo * 0.42));
    const ang = transit.verso(v, adesso);
    const pxM = 10 * s;

    if (pxM >= 2.2 && ang !== null) {
      // da vicino il bus e' un volume come le auto, con sopra il numero della linea
      const dir = sagome.dirDaSchermo(Math.cos(ang), Math.sin(ang));
      sagome.dipingi(ctx, 'bus', col, dir, e.x, e.y, pxM);
      if (grande && vis > 0.5) {
        ctx.font = '600 11px ui-sans-serif,system-ui,sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 3; ctx.strokeStyle = '#17140fdd';
        ctx.strokeText(v.linea, e.x, e.y - 14 - pxM * 3.2);
        ctx.fillStyle = '#efe7db';
        ctx.fillText(v.linea, e.x, e.y - 14 - pxM * 3.2);
      }
      ctx.globalAlpha = 1;
      continue;
    }

    // alone, perche' sul disegno caldo un punto saturo sparisce
    ctx.beginPath();
    ctx.arc(e.x, e.y, r + 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#17140f88';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#17140fcc';
    ctx.stroke();

    // direzione di marcia
    if (ang !== null && grande && vis > 0.5) {
      // l'angolo e' in pixel di mappa: la vista non ruota, sullo schermo e' lo stesso
      const a2 = ang;
      ctx.beginPath();
      ctx.moveTo(e.x + Math.cos(a2) * (r + 2), e.y + Math.sin(a2) * (r + 2));
      ctx.lineTo(e.x + Math.cos(a2) * (r + 9), e.y + Math.sin(a2) * (r + 9));
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    if (grande && vis > 0.5) {
      ctx.font = '600 11px ui-sans-serif,system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#17140fdd';
      ctx.strokeText(v.linea, e.x, e.y - r - 10);
      ctx.fillStyle = '#efe7db';
      ctx.fillText(v.linea, e.x, e.y - r - 10);
    }
    ctx.globalAlpha = 1;
  }
  metro?.disegna(ctx, suSchermo, w, h, s, visibilita, notte.tempo(adesso),
    { sagome, fari, W: geo.W, H: geo.H });
  punti.disegna(ctx, suSchermo, w, h, s, visibilita);
  notte.disegna(w, h, suSchermo(0, 0), s, visibilita, fari);
  requestAnimationFrame(disegna);
}

// se la mappa si e' gia' aperta mentre il resto si preparava, si parte subito
let partito = false;
const parti = () => { if (partito) return; partito = true; misura(); requestAnimationFrame(disegna); };
viewer.addHandler('open', parti);
if (viewer.world.getItemCount()) parti();

await chiediBus();
setInterval(chiediBus, 20_000);

// Aggancio per ispezionare dal browser: a che pixel sta un bus, dove guarda la
// vista, cosa ha risposto il feed. Serve a verificare, non al funzionamento.
window.app = { punti, metro, traffico, notte, rete, agenti, grafo, mostraGrafo: (v) => { mostraGrafo = v; }, viewer, transit, geo, suolo, suSchermo, scala, chiediBus, profonditaScena, visibilita };
