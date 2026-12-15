/**
 * agenti.js — auto, bici, patinetes e persone sul grafo stradale.
 *
 * Un solo sistema, quattro tipi. Ogni agente e' la stessa cosa: un arco, un
 * verso, quanti metri ha fatto su quell'arco, una velocita'. I tipi cambiano
 * solo i parametri: quale rete possono usare, quanto vanno veloci, quanto
 * sono grandi, da che lato della strada stanno. Quattro sistemi separati
 * sarebbero quattro posti dove correggere lo stesso errore.
 *
 * Cosa e' simulato, apposta poco:
 *   - le auto stanno nella rete percorribile in tondo e rispettano i sensi;
 *     a un incrocio scelgono un'uscita a caso, preferendo andare dritte, ed
 *     evitano i tratti ad accesso limitato;
 *   - le auto non si compenetrano: sulla stessa corsia si seguono, e non
 *     entrano in un arco il cui imbocco e' occupato;
 *   - le auto si fermano ai semafori veri (149 incroci). Il ciclo pero' non e'
 *     quello reale, che il comune non pubblica: 70 s, due fasi per asse;
 *   - bici e patinetes rispettano i sensi solo dove circolano le auto, in
 *     zona pedonale vanno dove vogliono; le persone vanno ovunque, sui
 *     marciapiedi ai lati della carreggiata;
 *   - chi arriva al bordo della mappa esce; la popolazione si rinnova da sola
 *     verso un obiettivo che segue l'ora di Valencia.
 *
 * Cosa NON e' simulato: destinazioni (e' un cammino casuale, non un traffico
 * con origini e mete), cambi di corsia, precedenze agli incroci senza
 * semaforo, attraversamenti pedonali. Per una mappa vista dall'alto, dove
 * conta che la citta' si muova in modo plausibile, e' il compromesso giusto.
 */

const MADRID = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });

/** quanto e' piena la citta' a quest'ora, da 0 a 1, per tipo. Curve a occhio, non misurate. */
const CURVE = {
  auto:     [.12, .08, .06, .05, .06, .12, .35, .80, 1.0, .85, .75, .80, .85, .80, .75, .80, .90, 1.0, 1.0, .90, .70, .50, .35, .20],
  bici:     [.08, .05, .03, .02, .03, .08, .25, .70, .90, .70, .60, .65, .70, .65, .60, .70, .85, 1.0, 1.0, .85, .60, .40, .25, .12],
  patinete: [.12, .08, .05, .03, .03, .06, .20, .60, .80, .65, .60, .65, .75, .70, .65, .75, .90, 1.0, 1.0, .95, .75, .55, .35, .20],
  pedone:   [.15, .10, .06, .04, .04, .06, .15, .40, .60, .70, .85, .95, 1.0, 1.0, .90, .85, .90, 1.0, 1.0, .95, .85, .70, .45, .25],
};

/*
 * Le quote sono il massimo, all'ora di punta. 1.300 auto su 39,5 km di rete
 * circolare = un'auto ogni ~30 m, la densita' di un centro urbano trafficato.
 * La prima taratura (320) dava un'auto ogni 160 m: in un'inquadratura da
 * 250 m spesso non se ne vedeva nessuna, e la citta' sembrava vuota.
 * Le persone: 6.000 su 100 km di strade = una ogni ~17 m. Con 2.600 (una
 * ogni 40 m) il centro storico a mezzogiorno sembrava deserto, anche perche'
 * a 45 gradi ne resta visibile poco piu' di un terzo.
 */
export const TIPI = {
  auto:     { quota: 1300, v: [8.5, 13.5], len: 4.4, larg: 1.85,
              colori: ['#f2efe8', '#f2efe8', '#d6d2c8', '#2a2a2a', '#2a2a2a', '#5d6872', '#8e2b22', '#2f4a6d', '#c9b48a', '#b7bbbf'] },
  bici:     { quota: 280, v: [3.8, 5.6], len: 1.8, larg: 0.7, colori: ['#1f5f8b', '#2b8a6e', '#c0502d', '#3b3b3b'] },
  patinete: { quota: 220, v: [5.0, 6.8], len: 1.1, larg: 0.55, colori: ['#333333', '#4c7a4c', '#3d5a80'] },
  pedone:   { quota: 6000, v: [1.0, 1.55], len: 0.55, larg: 0.55,
              colori: ['#2b2420', '#4a3b30', '#7a3b2e', '#2e4057', '#6b6b6b', '#c7b299', '#8a5a44', '#1d3b2a'] },
};

/** metri di rete per tipo su cui le quote sono state tarate (Ciutat Vella, dicembre 2026) */
const RETE_TARATURA_M = { auto: 47956, bici: 100211, patinete: 100211, pedone: 100211 };

// tutti i colori in un elenco solo: nel disegno si raggruppa per indice, non per stringa
const PALETTE = [...new Set(Object.values(TIPI).flatMap((T) => T.colori))];
const INDICE_COLORE = new Map(PALETTE.map((c, i) => [c, i]));
const GENERE = { pedone: 0, auto: 1, bici: 2, patinete: 3 };
const GENERI = ['pedone', 'auto', 'bici', 'patinete'];
const LIVELLI = [1, 0.55, 0.25];

const DA_SAGOME = 2.2;     // pixel per metro da cui auto e bici diventano volumi
const DA_SAGOME_P = 3.2;   // le persone sono piccole: servono piu' pixel

const CICLO_S = 70;
const NASCITA_MS = 1200;            // dissolvenza in entrata/uscita
const PASSO_MAX = 0.1;              // secondi: oltre, il passo si spezza

export class Agenti {
  constructor(rete, { scalaPopolazione = 1, aree = [], traffico = null, sagome = null } = {}) {
    this.sagome = sagome;                // volumi illustrati, da vicino (sagome.js)
    this.traffico = traffico;            // stato vero dei tratti, dal comune (traffico.js)
    this.rete = rete;
    this.C = rete.C;
    this.scala = scalaPopolazione;
    this.lista = [];
    this.conta = { auto: 0, bici: 0, patinete: 0, pedone: 0, parco: 0 };
    this.seme = 12345;
    this._p = {};

    // semafori: vertice -> sfasamento del ciclo, stabile per incrocio
    this.luci = new Map();
    for (const l of rete.g.luci) {
      let h = 0; for (const c of String(l.cruce ?? l.v)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      this.luci.set(l.v, h % CICLO_S);
    }
    this._gruppo = new Map();

    // dove possono nascere, pesato per lunghezza
    this.nidi = {};
    for (const tipo of Object.keys(TIPI)) {
      const archi = [], cum = []; let tot = 0;
      for (let e = 0; e < rete.n; e++) {
        if (!this._ammessoArco(tipo, e)) continue;
        tot += rete.len(e); archi.push(e); cum.push(tot);
      }
      this.nidi[tipo] = { archi, cum, tot };
    }
    // Le quote di TIPI sono tarate sulla rete di Ciutat Vella: sono una
    // DENSITA', non un numero. Su una mappa piu' grande si scalano con i
    // metri di rete percorribili da ciascun tipo, o la citta' si svuota.
    this.scalaRete = Object.fromEntries(Object.keys(TIPI).map((t) => [t, this.nidi[t].tot / RETE_TARATURA_M[t]]));
    this.ripesaAuto();
    const nomi = rete.g.nomi;
    this.largo = rete.g.archi.nome.map((i) => /^(AVINGUDA|GRAN VIA|PASSEIG)/.test(nomi[i] ?? ''));
    this.W = rete.g.W; this.H = rete.g.H;

    // piazze e parchi: chi passeggia fuori dalle strade (vedi aree-cli.mjs)
    this.aree = aree.map((a) => {
      const P = a.anello; let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity;
      for (let i = 0; i < P.length; i += 2) { e0 = Math.min(e0, P[i]); e1 = Math.max(e1, P[i]); n0 = Math.min(n0, P[i + 1]); n1 = Math.max(n1, P[i + 1]); }
      return { ...a, box: [e0, n0, e1, n1] };
    });
    this.mqAree = this.aree.reduce((s, a) => s + a.mq, 0);
    this.passanti = [];
  }

  /**
   * Le auto nascono piu' volentieri dove il comune dice che c'e' traffico, e
   * mai in un tratto chiuso. Si rifa' a ogni aggiornamento dello stato.
   */
  ripesaAuto() {
    const archi = [], cum = []; let tot = 0;
    for (let e = 0; e < this.rete.n; e++) {
      if (!this._ammessoArco('auto', e)) continue;
      const w = this.rete.len(e) * (this.traffico ? this.traffico.nascita(e) : 1);
      if (w <= 0) continue;
      tot += w; archi.push(e); cum.push(tot);
    }
    this.nidi.auto = { archi, cum, tot };
  }

  rnd() { this.seme = (this.seme * 16807) % 2147483647; return this.seme / 2147483647; }

  _ammessoArco(tipo, e) {
    const c = this.rete.cls(e), C = this.C;
    if (tipo === 'auto') return !!(c & C.AUTO_RETE);
    if (tipo === 'pedone') return !!(c & C.PIEDI);
    return !!(c & C.BICI);
  }

  ammesso(tipo, e, verso) {
    if (!this._ammessoArco(tipo, e)) return false;
    const r = this.rete, d = r.g.archi.dir[e];
    if (tipo === 'pedone') return true;
    if (tipo === 'auto') return d === 0 || d === verso;
    // bici e patinetes: i sensi valgono dove circolano le auto
    return !(r.cls(e) & this.C.AUTO) || d === 0 || d === verso;
  }

  /** obiettivo di popolazione per tipo, adesso */
  obiettivi(adesso = new Date()) {
    const [h, m] = MADRID.format(adesso).split(':').map(Number);
    const out = {};
    for (const [tipo, T] of Object.entries(TIPI)) {
      const c = CURVE[tipo], f = c[h] + (c[(h + 1) % 24] - c[h]) * (m / 60);
      out[tipo] = Math.round(T.quota * f * this.scala * this.scalaRete[tipo]);
    }
    // nelle aree verdi: una persona ogni ~200 m2 all'ora di punta, con la curva dei pedoni
    { const c = CURVE.pedone, f = c[h] + (c[(h + 1) % 24] - c[h]) * (m / 60);
      out.parco = Math.round((this.mqAree ?? 0) / 200 * f * this.scala); }
    return out;
  }

  // ---------------------------------------------------------------------------
  // nascita e scelta della strada
  // ---------------------------------------------------------------------------
  nasci(tipo, adesso) {
    const nido = this.nidi[tipo];
    if (!nido.archi.length) return null;
    const x = this.rnd() * nido.tot;
    let lo = 0, hi = nido.cum.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (nido.cum[m] < x) lo = m + 1; else hi = m; }
    const e = nido.archi[lo];
    const versi = [1, -1].filter((v) => this.ammesso(tipo, e, v));
    if (!versi.length) return null;
    const T = TIPI[tipo];
    const a = {
      tipo, e, verso: versi[Math.floor(this.rnd() * versi.length)],
      s: this.rnd() * this.rete.len(e),
      vmax: T.v[0] + this.rnd() * (T.v[1] - T.v[0]),
      v: 0, off: 0, lato: this.rnd() < 0.5 ? 1 : -1,
      col: T.colori[Math.floor(this.rnd() * T.colori.length)], ci: 0,
      nato: adesso, muore: 0, attesa: 0,
    };
    a.v = a.vmax * 0.6;
    a.ci = INDICE_COLORE.get(a.col);
    this._corsia(a);
    this.lista.push(a);
    this.conta[tipo]++;
    return a;
  }

  /** scostamento laterale in metri (+ = a destra del verso di marcia) */
  _corsia(a) {
    const r = this.rete, e = a.e, doppio = r.g.archi.dir[e] === 0, largo = this.largo[e];
    const carrabile = !!(r.cls(e) & this.C.AUTO);
    const j = (k) => (this.rnd() - 0.5) * k;
    switch (a.tipo) {
      case 'auto': a.off = doppio ? (largo ? 3.4 : 1.6) + j(0.3) : (largo ? j(4) : j(0.4)); break;
      case 'bici': case 'patinete': a.off = carrabile ? (doppio ? (largo ? 5.5 : 3.0) : (largo ? 4.5 : 2.0)) + j(0.4) : j(3); break;
      default: a.off = carrabile ? a.lato * ((largo ? 10 : 5) + this.rnd() * 1.5) : j(6);
    }
  }

  /** direzione di marcia in pianta all'inizio o alla fine di (e, verso) */
  _capo(e, verso, fine) {
    const g = this.rete.g, A = g.archi, V = g.vertici;
    const p0 = A.p0[e], pn = A.pn[e];
    // fine + verso+  -> ultimo segmento a->b ; fine + verso- -> primo segmento, al contrario
    let i, j;
    if (fine === (verso > 0)) { i = g.punti[p0 + pn - 2]; j = g.punti[p0 + pn - 1]; }
    else { i = g.punti[p0]; j = g.punti[p0 + 1]; }
    let de = V.e[j] - V.e[i], dn = V.n[j] - V.n[i];
    if (verso < 0) { de = -de; dn = -dn; }
    const L = Math.hypot(de, dn) || 1;
    return [de / L, dn / L];
  }

  _scegli(a) {
    const r = this.rete, n = r.arrivo(a.e, a.verso);
    const [ie, inn] = this._capo(a.e, a.verso, true);
    const scelte = []; let tot = 0;
    for (const [e, verso] of r.uscite.get(n) ?? []) {
      if (e === a.e) continue;
      if (!this.ammesso(a.tipo, e, verso)) continue;
      const [oe, on] = this._capo(e, verso, false);
      const cos = ie * oe + inn * on;
      let w = a.tipo === 'pedone' ? 1 + 0.4 * cos : 0.25 + (1 + cos) / 2;
      if (a.tipo === 'auto' && (r.cls(e) & this.C.LIMITATO)) w *= 0.05;
      if (a.tipo === 'auto' && this.traffico?.chiuso(e, verso)) continue;      // chiuso dal comune: non si entra
      scelte.push([e, verso, w]); tot += w;
    }
    if (!scelte.length) {
      // vicolo cieco: inversione, se si puo'
      return this.ammesso(a.tipo, a.e, -a.verso) ? [a.e, -a.verso] : null;
    }
    let x = this.rnd() * tot;
    for (const [e, verso, w] of scelte) { x -= w; if (x <= 0) return [e, verso]; }
    const u = scelte[scelte.length - 1]; return [u[0], u[1]];
  }

  _fuori(v) {
    const V = this.rete.g.vertici;
    return V.x[v] < 0 || V.y[v] < 0 || V.x[v] > this.W || V.y[v] > this.H;
  }

  // ---------------------------------------------------------------------------
  // semafori
  // ---------------------------------------------------------------------------
  /** il semaforo in fondo a (e, verso) e' rosso per chi arriva adesso? */
  rosso(e, verso, t) {
    const n = this.rete.arrivo(e, verso);
    const sfasa = this.luci.get(n);
    if (sfasa === undefined) return false;
    const chiave = e * 2 + (verso > 0 ? 1 : 0);
    let gr = this._gruppo.get(chiave);
    if (gr === undefined) {
      const [de, dn] = this._capo(e, verso, true);
      const ang = ((Math.atan2(dn, de) * 180 / Math.PI) % 180 + 180) % 180;
      gr = ang >= 45 && ang < 135 ? 1 : 0;
      this._gruppo.set(chiave, gr);
    }
    const tt = (t / 1000 + sfasa) % CICLO_S;
    // gruppo 0: verde 0-30, giallo 30-33; gruppo 1: verde 35-65, giallo 65-68
    return gr === 0 ? !(tt < 33) : !(tt >= 35 && tt < 68);
  }

  // ---------------------------------------------------------------------------
  // il passo della simulazione
  // ---------------------------------------------------------------------------
  passo(dtTot, adesso = Date.now()) {
    dtTot = Math.min(dtTot, 0.5);
    this._passeggia(dtTot);
    while (dtTot > 1e-4) {
      const dt = Math.min(PASSO_MAX, dtTot);
      this._passo(dt, adesso);
      dtTot -= dt;
    }
    this._popolazione(adesso);
  }

  _passo(dt, adesso) {
    const r = this.rete;
    // corsie delle auto: chi c'e', in ordine di avanzamento
    const corsie = new Map();
    for (const a of this.lista) {
      if (a.tipo !== 'auto') continue;
      const k = a.e * 2 + (a.verso > 0 ? 1 : 0);
      let l = corsie.get(k); if (!l) corsie.set(k, (l = []));
      l.push(a);
    }
    const imbocco = new Map();
    for (const [k, l] of corsie) {
      l.sort((x, y) => y.s - x.s);
      imbocco.set(k, l[l.length - 1].s);
      for (let i = 0; i < l.length; i++) l[i]._davanti = i ? l[i - 1] : null;
    }

    for (const a of this.lista) {
      const len = r.len(a.e);
      if (a.tipo === 'auto') {
        let spazio = Infinity;
        if (a._davanti) spazio = a._davanti.s - a.s - 4.4;
        if (this.rosso(a.e, a.verso, adesso)) {
          const linea = len - 3 - a.s;
          if (linea > -0.5) spazio = Math.min(spazio, linea);     // gia' oltre la linea: passa
        }
        let vmax = a.vmax;
        if (r.cls(a.e) & this.C.LIMITATO) vmax *= 0.4;
        if (this.traffico) vmax *= this.traffico.velocita(a.e, a.verso);          // denso, congestionato: piu' piano
        const vt = Math.min(vmax, Math.max(0, spazio - 2) * 0.9);
        const dv = vt - a.v;
        a.v += dv > 0 ? Math.min(dv, 2.4 * dt) : Math.max(dv, -8 * dt);
        if (a.v < 0) a.v = 0;
      } else {
        a.v += (a.vmax - a.v) * Math.min(1, dt);
      }
      a.s += a.v * dt;

      // fine dell'arco
      let giri = 0;
      while (a.s >= r.len(a.e) && giri++ < 4) {
        const n = r.arrivo(a.e, a.verso);
        if (this._fuori(n)) { a.muore = a.muore || adesso; a.s = r.len(a.e); a.v = 0; break; }
        if (!a.prossimo) a.prossimo = this._scegli(a);
        if (!a.prossimo) { a.muore = a.muore || adesso; a.s = r.len(a.e); break; }
        const [e2, v2] = a.prossimo;
        if (a.tipo === 'auto') {
          const occ = imbocco.get(e2 * 2 + (v2 > 0 ? 1 : 0));
          if (occ !== undefined && occ < 6) { a.s = r.len(a.e); a.v = 0; a.attesa += dt; break; }
        }
        a.s -= r.len(a.e);
        a.e = e2; a.verso = v2; a.prossimo = null; a.attesa = 0;
        this._corsia(a);
      }
      // un'auto bloccata da troppo (incastro in un incrocio): esce di scena
      if (a.attesa > 40 && !a.muore) a.muore = adesso;
    }
  }

  _popolazione(adesso) {
    const ob = this.obiettivi(new Date(adesso + (this.sfasamento ?? 0)));   // l'ora della mappa, che si puo' spostare
    // via i morti, finita la dissolvenza
    const vivi = [];
    for (const a of this.lista) {
      if (a.muore && adesso - a.muore > NASCITA_MS) { this.conta[a.tipo]--; continue; }
      vivi.push(a);
    }
    this.lista = vivi;
    for (const tipo of Object.keys(TIPI)) {
      const vivi = this.conta[tipo];
      if (vivi < ob[tipo]) {
        const n = Math.min(ob[tipo] - vivi, this._iniziato ? 6 : ob[tipo]);   // all'inizio tutti, poi pochi per passo
        for (let i = 0; i < n; i++) this.nasci(tipo, this._iniziato ? adesso : adesso - NASCITA_MS);
      } else if (vivi > ob[tipo] * 1.05) {
        // troppi: se ne congeda qualcuno, con calma
        for (const a of this.lista) if (a.tipo === tipo && !a.muore && this.rnd() < 0.002) a.muore = adesso;
      }
    }
    this._popolaAree(adesso, ob.parco);
    this._iniziato = true;
  }

  // ---------------------------------------------------------------------------
  // piazze e parchi
  // ---------------------------------------------------------------------------
  _dentro(a, e, n) {
    const P = a.anello; let ok = false;
    for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) {
      if ((P[i + 1] > n) !== (P[j + 1] > n) && e < (P[j] - P[i]) * (n - P[i + 1]) / (P[j + 1] - P[i + 1]) + P[i]) ok = !ok;
    }
    return ok;
  }

  /** un punto a caso nell'area; vicino a (e, n) se dato, con il cammino dritto dentro l'area */
  _meta(a, e, n) {
    const [e0, n0, e1, n1] = a.box;
    for (let k = 0; k < 20; k++) {
      let pe, pn;
      if (e === undefined) { pe = e0 + this.rnd() * (e1 - e0); pn = n0 + this.rnd() * (n1 - n0); }
      else { const r = 8 + this.rnd() * 35, t = this.rnd() * Math.PI * 2; pe = e + r * Math.cos(t); pn = n + r * Math.sin(t); }
      if (!this._dentro(a, pe, pn)) continue;
      if (e !== undefined && !this._dentro(a, (pe + e) / 2, (pn + n) / 2)) continue;
      return [pe, pn];
    }
    return null;
  }

  _popolaAree(adesso, obiettivo) {
    this.passanti = this.passanti.filter((a) => !(a.muore && adesso - a.muore > NASCITA_MS));
    this.conta.parco = this.passanti.length;
    if (!this.aree.length) return;
    const manca = obiettivo - this.passanti.length;
    if (manca > 0) {
      const n = this._iniziato ? Math.min(manca, 6) : manca;
      const T = TIPI.pedone;
      for (let i = 0; i < n; i++) {
        let x = this.rnd() * this.mqAree, a = this.aree[0];
        for (const b of this.aree) { x -= b.mq; if (x <= 0) { a = b; break; } }
        const m = this._meta(a); if (!m) continue;
        this.passanti.push({ area: a, e: m[0], n: m[1], meta: null, sosta: this.rnd() * 6,
          v: T.v[0] * 0.8 + this.rnd() * 0.4, ci: INDICE_COLORE.get(T.colori[Math.floor(this.rnd() * T.colori.length)]),
          nato: this._iniziato ? adesso : adesso - NASCITA_MS, muore: 0 });
      }
    } else if (manca < -obiettivo * 0.05) {
      for (const a of this.passanti) if (!a.muore && this.rnd() < 0.002) a.muore = adesso;
    }
    this.conta.parco = this.passanti.length;
  }

  _passeggia(dt) {
    for (const a of this.passanti) {
      if (a.sosta > 0) { a.sosta -= dt; continue; }
      if (!a.meta) { a.meta = this._meta(a.area, a.e, a.n); if (!a.meta) { a.sosta = 3; continue; } }
      const de = a.meta[0] - a.e, dn = a.meta[1] - a.n, L = Math.hypot(de, dn), passo = a.v * dt;
      if (L <= passo) {
        a.e = a.meta[0]; a.n = a.meta[1]; a.meta = null;
        // qualcuno si ferma: a guardare, a parlare, su una panchina
        if (this.rnd() < 0.35) a.sosta = 2 + this.rnd() * 20;
      } else { a.e += de / L * passo; a.n += dn / L * passo; }
    }
  }

  // ---------------------------------------------------------------------------
  // il disegno
  // ---------------------------------------------------------------------------
  /**
   * @param visibilita (x, y, depth) -> 0..1, dall'occlusione
   * @param scala      pixel di finestra per pixel di mappa
   */
  disegna(ctx, suSchermo, w, h, scala, visibilita, adesso = Date.now()) {
    /*
     * Il ciclo caldo: decine di migliaia di agenti al secondo. Tre regole,
     * imparate misurando (prima costava 18-54 ms a fotogramma):
     *   - niente allocazioni per agente: niente stringhe come chiavi, niente
     *     array temporanei, niente oggetti restituiti;
     *   - la vista e' un'affine senza rotazione: origine e scala una volta per
     *     fotogramma, invece di due chiamate a OpenSeadragon per agente;
     *   - quello che a questa scala e' piu' piccolo di un pixel non si disegna:
     *     le persone compaiono da 0,8 px per metro, bici e patinetes da 0,5.
     */
    const r = this.rete, p = this._p, J = r.J;
    const pxM = 10 * scala;                         // pixel di finestra per metro, circa
    const persone = pxM > 0.8, biciVisibili = pxM > 0.5;
    // da vicino ogni agente diventa un volume: si raccolgono qui e si
    // dipingono in fondo, dal piu' lontano al piu' vicino
    const S = this.sagome && pxM >= DA_SAGOME ? this.sagome : null;
    const volumi = S ? (this._volumi ??= []) : null;
    if (volumi) volumi.length = 0;
    const DIR = S ? S.dir : 16;
    const o = suSchermo(0, 0), ox = o.x, oy = o.y;
    const lotti = this._lotti ??= new Map();
    for (const l of lotti.values()) l.length = 0;
    const fari = this.fari ??= [];
    fari.length = 0;
    const lotto = (k) => { let l = lotti.get(k); if (!l) lotti.set(k, (l = [])); return l; };

    for (const a of this.lista) {
      const g = GENERE[a.tipo];
      if (g === 0 ? !persone : g !== 1 && !biciVisibili) continue;
      const sa = a.verso > 0 ? a.s : r.len(a.e) - a.s;
      r.punto(a.e, sa, p);
      const he = p.te * a.verso, hn = p.tn * a.verso;
      r.sposta(p, hn * a.off, -he * a.off);         // a destra del verso di marcia
      const qx = ox + p.x * scala, qy = oy + p.y * scala;
      if (qx < -20 || qy < -20 || qx > w + 20 || qy > h + 20) continue;

      let alfa = Math.min(1, (adesso - a.nato) / NASCITA_MS);
      if (a.muore) alfa = Math.min(alfa, Math.max(0, 1 - (adesso - a.muore) / NASCITA_MS));
      alfa *= visibilita(p.x, p.y, p.d);
      if (alfa < 0.05) continue;
      const liv = alfa > 0.7 ? 0 : alfa > 0.35 ? 1 : 2;
      if (S && (g !== 0 || pxM >= DA_SAGOME_P)) {
        const dir = (Math.round(Math.atan2(hn, he) / (Math.PI * 2) * DIR) % DIR + DIR) % DIR;
        volumi.push(qy, qx, S.prendi(a.tipo, PALETTE[a.ci], g === 0 ? 0 : dir), alfa);
        if (g !== 0 && alfa > 0.5) {
          const m = TIPI[a.tipo].len / 2, de = he * m, dn = hn * m;
          fari.push(qx, qy, (de * J.r0 + dn * J.r1) / J.mpp * scala, -(de * J.c0 + dn * J.c1) / J.mpp * scala, g === 1 ? 1 : 2);
        }
        continue;
      }
      const l = lotto((g * 64 + a.ci) * 4 + liv);
      if (g === 0) { l.push(qx, qy); continue; }
      // mezzo veicolo in avanti, da metri di pianta a pixel di finestra
      const m = TIPI[a.tipo].len / 2, de = he * m, dn = hn * m;
      const vx = (de * J.r0 + dn * J.r1) / J.mpp * scala, vy = -(de * J.c0 + dn * J.c1) / J.mpp * scala;
      l.push(qx - vx, qy - vy, qx + vx, qy + vy);
      if (alfa > 0.5) fari.push(qx, qy, vx, vy, g === 1 ? 1 : 2);
    }

    if (persone) {
      for (const a of this.passanti) {
        const R = a.area.rif;
        p.x = R.x; p.y = R.y; p.d = R.d;
        r.sposta(p, a.e - R.e, a.n - R.n);
        const qx = ox + p.x * scala, qy = oy + p.y * scala;
        if (qx < -20 || qy < -20 || qx > w + 20 || qy > h + 20) continue;
        let alfa = Math.min(1, (adesso - a.nato) / NASCITA_MS);
        if (a.muore) alfa = Math.min(alfa, Math.max(0, 1 - (adesso - a.muore) / NASCITA_MS));
        alfa *= visibilita(p.x, p.y, p.d);
        if (alfa < 0.05) continue;
        if (S && pxM >= DA_SAGOME_P) { volumi.push(qy, qx, S.prendi('pedone', PALETTE[a.ci], 0), alfa); continue; }
        lotto(a.ci * 4 + (alfa > 0.7 ? 0 : alfa > 0.35 ? 1 : 2)).push(qx, qy);
      }
    }

    ctx.save();
    // una persona vista dall'alto e' larga mezzo metro: a scala vera sparisce, la si disegna un po' piu' grande
    const rr = Math.max(1.4, 0.45 * pxM), quadrati = rr < 2.5;   // sotto i 5 px un quadrato e un cerchio non si distinguono
    for (const [k, l] of lotti) {
      if (!l.length) continue;
      const liv = k & 3, ci = (k >> 2) & 63, g = k >> 8;
      const col = PALETTE[ci];
      ctx.globalAlpha = LIVELLI[liv];
      if (g === 0) {
        ctx.fillStyle = col;
        ctx.beginPath();
        if (quadrati) for (let i = 0; i < l.length; i += 2) ctx.rect(l[i] - rr, l[i + 1] - rr, 2 * rr, 2 * rr);
        else for (let i = 0; i < l.length; i += 2) { ctx.moveTo(l[i] + rr, l[i + 1]); ctx.arc(l[i], l[i + 1], rr, 0, Math.PI * 2); }
        ctx.fill();
        continue;
      }
      const tipo = GENERI[g], T = TIPI[tipo];
      // contorno scuro sotto, colore sopra: sul disegno caldo un'auto chiara sparirebbe
      const larg = Math.max(g === 1 ? 1.6 : 1, T.larg * pxM);
      ctx.beginPath();
      for (let i = 0; i < l.length; i += 4) { ctx.moveTo(l[i], l[i + 1]); ctx.lineTo(l[i + 2], l[i + 3]); }
      // un'auto e' un rettangolo, non una pillola
      ctx.lineCap = g === 1 ? 'butt' : 'round';
      if (g === 1 && pxM > 0.6) { ctx.strokeStyle = '#1c1612'; ctx.lineWidth = larg + 1.4; ctx.stroke(); }
      ctx.strokeStyle = col; ctx.lineWidth = larg; ctx.stroke();
    }

    if (volumi && volumi.length) {
      /*
       * Ordine di disegno: dall'alto dello schermo verso il basso. In questa
       * camera un punto piu' in basso e' piu' vicino, quindi va sopra; cosi'
       * due auto accostate si sovrappongono nel verso giusto.
       */
      const n = volumi.length / 4, ordine = this._ordine ??= [];
      ordine.length = n;
      for (let i = 0; i < n; i++) ordine[i] = i;
      ordine.sort((a, b) => volumi[a * 4] - volumi[b * 4]);
      const sc = pxM / S.ref;
      for (let i = 0; i < n; i++) {
        const j = ordine[i] * 4, s = volumi[j + 2];
        ctx.globalAlpha = volumi[j + 3];
        ctx.drawImage(s.c, volumi[j + 1] - s.ax * sc, volumi[j] - s.ay * sc, s.w * sc, s.h * sc);
      }
    }
    ctx.restore();
  }
}
