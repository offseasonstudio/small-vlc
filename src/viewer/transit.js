/**
 * transit.js — i bus di EMT, vivi, sopra il disegno.
 *
 * Il feed del comune da' la posizione di ogni bus in EPSG:25830, con linea,
 * verso e ora, e si rinfresca ogni ~30 secondi. Non da' un identificativo di
 * veicolo. Mancano quindi due cose, e sono il mestiere di questo file:
 *
 *   IDENTITA'. Fra un refresh e l'altro bisogna capire quale punto nuovo e'
 *   quale punto vecchio, altrimenti ogni 30 secondi la citta' si svuota e si
 *   ripopola di bus diversi. Si insegue: per ogni veicolo noto si cerca il
 *   punto nuovo piu' vicino FRA QUELLI DELLA STESSA LINEA E VERSO, entro la
 *   distanza che un autobus puo' davvero aver percorso nel tempo trascorso.
 *   L'abbinamento e' goloso, dalla coppia piu' stretta in giu': con due bus
 *   della stessa linea vicini, assegnare prima la coppia piu' stretta e' quasi
 *   sempre giusto, e quando sbaglia scambia due veicoli identici.
 *
 *   MOVIMENTO. Un punto ogni 30 secondi salta. Il bus disegnato cammina verso
 *   l'ultima posizione nota nell'arco del refresh successivo, cosi' si muove
 *   sempre invece di teletrasportarsi. E' una bugia onesta -- la posizione
 *   disegnata e' indietro di qualche secondo sul vero -- e l'alternativa,
 *   estrapolare in avanti, mente di piu': inventa posizioni dove il bus non
 *   e' ancora stato, e alla curva lo manda dritto dentro un palazzo.
 *
 *   STRADA. Fra due osservazioni il bus non va in retta: si aggancia ogni
 *   osservazione al grafo stradale e si cammina lungo il percorso piu' breve
 *   che rispetta i sensi di marcia. Quando arriva un'osservazione nuova il bus
 *   disegnato sta ancora camminando verso la precedente: il tragitto nuovo e'
 *   il RESTO di quello vecchio piu' il percorso dalla precedente alla nuova,
 *   cosi' non salta mai. Se il percorso non c'e', o e' assurdamente piu' lungo
 *   della linea d'aria (un aggancio sulla via sbagliata), si torna alla retta:
 *   meglio tagliare un angolo che fare un giro dell'isolato inventato.
 *
 *   LINEA. Prima della strada piu' breve si prova il tracciato della linea
 *   (layer Ruta del geoportale, vedi lineebus.js): e' la strada che il bus fa
 *   davvero. Sui bus simulati lungo i tracciati veri, dentro il ritaglio, la
 *   strada piu' breve finiva in retta il 30% delle volte e sbagliava strada
 *   un altro 11%; il tracciato della linea va bene il 98,7%. Il grafo resta
 *   per le linee senza tracciato e per i bus fuori linea (deviazioni).
 */

import { utm30ToWgs84, mapFromLatLon, wgs84ToEcef, worldFromEcef } from './geo.js';
import { lungoPolilinea } from './rete.js';

const VELOCITA_MAX = 22;        // m/s, ~80 km/h: oltre, non e' lo stesso bus
const DIMENTICA_MS = 150_000;   // senza notizie per 2,5 minuti, il bus sparisce
const ANIMAZIONE_MS = 30_000;   // quanto dura la camminata verso il punto nuovo
const AGGANCIO_M = 40;          // oltre, l'osservazione non sta su una strada che conosciamo
const PESO_AGGANCIO = 1.5;      // metri di percorso che vale un metro di distanza dalla strada
const DEVIAZIONE_MAX = 2.5;     // percorso / linea d'aria oltre cui il percorso e' sospetto

export class Transit {
  /**
   * @param frame  il frame serializzato (geo.json)
   * @param suolo  funzione (est, nord) -> quota del suolo in metri, o null
   */
  constructor(frame, suolo, rete = null, linee = null) {
    this.frame = frame;
    this.suolo = suolo;
    this.rete = rete;
    this.linee = linee;              // i tracciati delle linee (lineebus.js), se ci sono
    this.statistica = { sullaLinea: 0, sullaStrada: 0, inRetta: 0, senzaStrada: 0, senzaPercorso: 0 };
    this.veicoli = new Map();
    this.prossimo = 1;
    this.ultimo = 0;
    this.fuoriMappa = 0;
  }

  /** punto grezzo del feed -> pixel di mappa, passando per la quota del suolo. */
  _proietta(b) {
    const { lat, lon } = utm30ToWgs84(b.x, b.y);
    const w = worldFromEcef(this.frame, wgs84ToEcef(lat, lon, 0));
    const z = this.suolo(w[0], w[1]);
    if (z === null) return null;                 // fuori dall'area coperta
    const q = mapFromLatLon(this.frame, lat, lon, z);
    let candidati = [];
    if (this.rete) {
      const C = this.rete.C;
      candidati = this.rete.agganciaTutti(w[0], w[1], C.AUTO | C.BUS, AGGANCIO_M);
    }
    return { mx: q.x, my: q.y, depth: q.depth, lat, lon, e: w[0], n: w[1], candidati, aggancio: candidati[0] ?? null };
  }

  /**
   * Riceve l'elenco grezzo di un refresh e aggiorna la flotta.
   * Restituisce un riassunto, utile per capire se l'inseguimento tiene.
   */
  aggiorna(elenco, adesso = Date.now()) {
    const nuovi = [];
    let scartati = 0;
    for (const b of elenco) {
      const p = this._proietta(b);
      if (!p) { scartati++; continue; }
      const lc = this.linee?.candidati(b.linea, p.e, p.n) ?? [];
      nuovi.push({ linea: b.linea, verso: b.verso, ux: b.x, uy: b.y, ...p, lc });
    }
    this.fuoriMappa = scartati;

    // --- abbinamento goloso fra veicoli noti e punti nuovi ---
    const coppie = [];
    for (const [chiave, v] of this.veicoli) {
      const dt = Math.max(1, (adesso - v.visto) / 1000);
      const raggio = Math.min(VELOCITA_MAX * dt, 2000);
      for (let i = 0; i < nuovi.length; i++) {
        const n = nuovi[i];
        if (n.linea !== v.linea || n.verso !== v.verso) continue;
        const d = Math.hypot(n.ux - v.ux, n.uy - v.uy);   // metri veri, in UTM
        if (d <= raggio) coppie.push({ chiave, i, d });
      }
    }
    coppie.sort((a, b) => a.d - b.d);

    const veicoloPreso = new Set(), puntoPreso = new Set();
    for (const c of coppie) {
      if (veicoloPreso.has(c.chiave) || puntoPreso.has(c.i)) continue;
      veicoloPreso.add(c.chiave); puntoPreso.add(c.i);
      const v = this.veicoli.get(c.chiave), n = nuovi[c.i];
      v.pl = this._tragitto(v, n, c.d, adesso);     // sceglie anche v.aggancio fra i candidati
      v.candidati = n.candidati;
      v.lc = n.lc;
      v.ux = n.ux; v.uy = n.uy;
      v.depth = n.depth;
      v.t0 = adesso;
      v.visto = adesso;
      v.percorso = c.d;
    }

    // --- i punti non abbinati sono bus nuovi ---
    let entrati = 0;
    for (let i = 0; i < nuovi.length; i++) {
      if (puntoPreso.has(i)) continue;
      const n = nuovi[i];
      const chiave = `v${this.prossimo++}`;
      this.veicoli.set(chiave, {
        chiave, linea: n.linea, verso: n.verso,
        ux: n.ux, uy: n.uy, depth: n.depth,
        pl: [{ x: n.mx, y: n.my, d: n.depth, m: 0 }],
        aggancio: n.aggancio, candidati: n.candidati, lAgg: n.lc[0] ?? null, lc: n.lc,
        t0: adesso, visto: adesso, nato: adesso, percorso: 0,
      });
      entrati++;
    }

    // --- chi non si vede da troppo, sparisce ---
    let usciti = 0;
    for (const [chiave, v] of this.veicoli) {
      if (adesso - v.visto > DIMENTICA_MS) { this.veicoli.delete(chiave); usciti++; }
    }

    this.ultimo = adesso;
    return { flotta: this.veicoli.size, inseguiti: veicoloPreso.size, entrati, usciti, fuoriMappa: scartati };
  }

  /**
   * Il tragitto da animare dopo un'osservazione nuova: il resto di quello in
   * corso, poi la strada dall'osservazione precedente alla nuova.
   */
  _tragitto(v, n, metriAria, adesso) {
    const vecchio = v.pl;
    const tot = vecchio[vecchio.length - 1].m;
    const mOra = tot * this._avanzamento(v, adesso);
    const resto = [lungoPolilinea(vecchio, mOra)];
    for (const p of vecchio) if (p.m > mOra) resto.push(p);
    const base = resto[0].m;
    const out = resto.map((p) => ({ x: p.x, y: p.y, d: p.d, m: p.m - base }));
    let m = out[out.length - 1].m;

    // prima il tracciato della linea: e' la strada che il bus fa davvero
    const lungo = this.linee?.strada(v.linea, v.lAgg, v.lc ?? [], n.lc ?? [], metriAria);
    if (lungo) {
      this.statistica.sullaLinea++;
      v.lAgg = lungo.a;
      v.aggancio = n.aggancio;
      // dal punto in cui il bus disegnato sta ora all'inizio del cammino c'e'
      // al piu' lo scarto fra due agganci: un tratto corto, si accoda
      for (const q of lungo.pl) out.push({ x: q.x, y: q.y, d: q.d, m: m + q.m });
      this._ricuci(out, m);
      v.t0 = adesso;
      return out;
    }
    v.lAgg = n.lc?.[0] ?? null;

    let strada = null;
    const scelta = this.rete ? scegliStrada(this.rete, v.aggancio, v.candidati ?? [], n.candidati ?? [], metriAria) : null;
    if (scelta) {
      strada = this.rete.polilinea(scelta.tratti);
      v.aggancio = scelta.a;
    } else {
      v.aggancio = n.aggancio;
      // perche' e' tornato in retta: il punto non sta su nessuna strada, o
      // nessuna strada lecita porta da li' a qui
      const perche = n.candidati?.length ? 'senzaPercorso' : 'senzaStrada';
      this.statistica[perche] = (this.statistica[perche] ?? 0) + 1;
    }
    if (strada) {
      this.statistica.sullaStrada++;
      for (const q of strada) out.push({ x: q.x, y: q.y, d: q.d, m: m + q.m });
    } else {
      this.statistica.inRetta++;
      out.push({ x: n.mx, y: n.my, d: n.depth, m: m + Math.max(1, metriAria) });
    }
    v.t0 = adesso;
    return out;
  }

  /**
   * Il cammino si accoda al resto del vecchio, ma il suo primo punto puo'
   * stare qualche metro piu' in la' di dove finiva il vecchio: i metri del
   * cammino partono da zero li', e il salto va contato, o il bus accelera.
   */
  _ricuci(out, m) {
    const i = out.findIndex((p) => p.m >= m) + 1;          // il primo punto del cammino nuovo
    if (i <= 0 || i >= out.length) return;
    const a = out[i - 1], b = out[i];
    const salto = Math.hypot(b.x - a.x, b.y - a.y) * this.frame.mpp;   // pixel -> metri, abbastanza per pochi metri
    if (salto < 0.5) return;
    for (let k = i; k < out.length; k++) out[k].m += salto;
  }

  _avanzamento(v, adesso) {
    const t = Math.min(1, Math.max(0, (adesso - v.t0) / ANIMAZIONE_MS));
    return t * t * (3 - 2 * t);   // partenza e arrivo morbidi
  }

  /** dove si disegna il veicolo a questo istante: pixel di mappa e profondita'. */
  posizione(v, adesso = Date.now()) {
    const tot = v.pl[v.pl.length - 1].m;
    return lungoPolilinea(v.pl, tot * this._avanzamento(v, adesso));
  }

  /** profondita' nell'istante disegnato, per l'occlusione. */
  profondita(v, adesso = Date.now()) { return this.posizione(v, adesso).d; }

  /** direzione di marcia in radianti sullo schermo, o null se e' fermo. */
  verso(v, adesso = Date.now()) {
    const tot = v.pl[v.pl.length - 1].m;
    if (tot < 2) return null;
    const m = tot * this._avanzamento(v, adesso);
    const a = lungoPolilinea(v.pl, Math.max(0, m - 3)), b = lungoPolilinea(v.pl, Math.min(tot, m + 3));
    return Math.hypot(b.x - a.x, b.y - a.y) < 2 ? null : Math.atan2(b.y - a.y, b.x - a.x);
  }

  *inMovimento(adesso = Date.now()) {
    for (const v of this.veicoli.values()) {
      const p = this.posizione(v, adesso);
      yield { v, p, d: p.d };
    }
  }
}

/**
 * La strada fra due osservazioni, scegliendo fra i candidati di aggancio.
 *
 * Il punto del feed cade a qualche metro dalla strada, e su un viale a due
 * carreggiate a senso unico l'arco piu' vicino e' spesso quello del verso
 * opposto: da li' l'unico percorso lecito e' un giro dell'isolato, troppo
 * lungo, e il bus tornava in retta (uno su sei). Qui si provano tutte le
 * coppie (partenza, arrivo) e vince il percorso piu' corto, pesato con la
 * distanza dalla strada: la carreggiata giusta e' quella dove il bus puo'
 * davvero esserci andato.
 *
 * La partenza preferita e' quella gia' usata (il bus disegnato sta li'); le
 * altre candidate della volta scorsa pagano un piccolo pedaggio, ma servono
 * quando quella scelta allora, senza sapere dove andava il bus, era sbagliata.
 *
 * @returns { tratti, metri, a } o null
 */
export function scegliStrada(rete, usato, prima, dopo, metriAria) {
  if (!dopo.length) return null;
  const partenze = [];
  if (usato) partenze.push({ c: usato, costo: 0 });
  for (const c of prima) if (!usato || c.e !== usato.e) partenze.push({ c, costo: 5 + PESO_AGGANCIO * c.dist });
  if (!partenze.length) return null;
  const C = rete.C, maschera = C.AUTO | C.BUS;
  const maxM = Math.max(300, metriAria * DEVIAZIONE_MAX + 150);
  for (const senso of [true, false]) {     // le corsie bus a volte vanno contromano
    let best = null;
    for (const p of partenze) for (const a of dopo) {
      const r = rete.percorso(p.c, a, maschera, maxM, senso);
      if (!r || r.metri > maxM) continue;
      const costo = r.metri + p.costo + PESO_AGGANCIO * a.dist;
      if (!best || costo < best.costo) best = { costo, tratti: r.tratti, metri: r.metri, a };
    }
    if (best) return best;
  }
  return null;
}
