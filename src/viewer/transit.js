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
 * Quello che NON fa ancora, scritto perche' il buco si veda:
 *   - non segue il tracciato della strada, interpola in retta, quindi in curva
 *     taglia. I tracciati per linea stanno nel geoportale (layer Ruta).
 *   - non si nasconde dietro gli edifici: serve il passaggio depth nel browser.
 */

import { utm30ToWgs84, mapFromLatLon, wgs84ToEcef, worldFromEcef } from './geo.js';

const VELOCITA_MAX = 22;        // m/s, ~80 km/h: oltre, non e' lo stesso bus
const DIMENTICA_MS = 150_000;   // senza notizie per 2,5 minuti, il bus sparisce
const ANIMAZIONE_MS = 30_000;   // quanto dura la camminata verso il punto nuovo

export class Transit {
  /**
   * @param frame  il frame serializzato (geo.json)
   * @param suolo  funzione (est, nord) -> quota del suolo in metri, o null
   */
  constructor(frame, suolo) {
    this.frame = frame;
    this.suolo = suolo;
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
    return { mx: q.x, my: q.y, depth: q.depth, lat, lon };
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
      nuovi.push({ linea: b.linea, verso: b.verso, ux: b.x, uy: b.y, ...p });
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
      const qui = this.posizione(v, adesso);
      v.da = qui;                            // riparte da dove sta ADESSO sullo schermo
      v.daDepth = this.profondita(v, adesso);
      v.a = { x: n.mx, y: n.my };
      v.aDepth = n.depth;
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
        da: { x: n.mx, y: n.my }, a: { x: n.mx, y: n.my },
        daDepth: n.depth, aDepth: n.depth,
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

  /** dove si disegna il veicolo a questo istante: pixel di mappa. */
  posizione(v, adesso = Date.now()) {
    const t = Math.min(1, Math.max(0, (adesso - v.t0) / ANIMAZIONE_MS));
    const k = t * t * (3 - 2 * t);   // partenza e arrivo morbidi
    return { x: v.da.x + (v.a.x - v.da.x) * k, y: v.da.y + (v.a.y - v.da.y) * k };
  }

  /**
   * Profondita' del veicolo nell'istante disegnato: la distanza dalla camera
   * lungo fwd. Serve a confrontarla con quella scritta dal render in quel
   * pixel, e sapere se c'e' un palazzo di mezzo.
   */
  profondita(v, adesso = Date.now()) {
    const t = Math.min(1, Math.max(0, (adesso - v.t0) / ANIMAZIONE_MS));
    const k = t * t * (3 - 2 * t);
    return v.daDepth + (v.aDepth - v.daDepth) * k;
  }

  /** direzione di marcia in radianti sullo schermo, o null se e' fermo. */
  verso(v) {
    const dx = v.a.x - v.da.x, dy = v.a.y - v.da.y;
    return Math.hypot(dx, dy) < 4 ? null : Math.atan2(dy, dx);
  }

  *inMovimento(adesso = Date.now()) {
    for (const v of this.veicoli.values()) {
      yield { v, p: this.posizione(v, adesso), d: this.profondita(v, adesso) };
    }
  }
}
