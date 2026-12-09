/**
 * notte.js — il giorno e la notte sulla mappa, all'ora vera di Valencia.
 *
 * Tre pezzi, dal basso verso l'alto:
 *   1. la mappa e la citta' che si muove, come di giorno;
 *   2. una TINTA che le moltiplica (mix-blend-mode: multiply): bianca di
 *      giorno, calda al tramonto, blu scura di notte. Moltiplica anche auto e
 *      persone, cosi' di notte non restano colorate come a mezzogiorno;
 *   3. le LUCI, su un canvas a parte sopra la tinta e in modalita' screen:
 *      lampioni lungo le strade e fari dei veicoli. Stanno sopra apposta, se
 *      no la tinta le spegnerebbe.
 *
 * Il limite da sapere: le ombre sono dipinte nella mappa, con il sole di un
 * pomeriggio. Si possono scurire, non spostare. Di notte non si vedono quasi
 * piu'; al tramonto restano quelle del disegno.
 *
 * Per vedere un'altra ora senza aspettarla: ?ora=21:30 nell'indirizzo, oppure
 * il tasto T, che fa scorrere un giorno in due minuti.
 */
import { sole, luce } from './sole.js';
import { trovaFinestre } from './finestre.js';

const MADRID = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const LAPSO = 720;                                  // un giorno in due minuti

export class Notte {
  constructor(rete, { tinta, luci, ora = null, finestre = null }) {
    this.fin = finestre;                            // { frame, dmeta, depth, suolo } per trovaFinestre
    this.rete = rete;
    this.tinta = tinta;
    this.tela = luci;
    this.ctx = luci.getContext('2d');
    this.sfasamento = 0;                            // ms da aggiungere all'ora vera
    this.lapso = false;
    if (ora) this.vaiAlle(ora);
    this._lampioni();
    this._sprite = {
      lampione: this._alone([255, 196, 120]),
      faro: this._alone([255, 244, 214]),
      stop: this._alone([255, 60, 40]),
    };
    this.CALORI = [[255, 246, 226], [255, 226, 160], [255, 198, 116], [246, 170, 96]];
    this.stato = this.aggiorna(Date.now());
  }

  /*
   * I lampioni non si muovono: si disegnano UNA volta su un'immagine della
   * mappa a 1 pixel per metro, con l'occlusione gia' applicata, e a ogni
   * fotogramma si copia solo quella. Ridisegnarli uno per uno costava 22 ms a
   * mappa intera; cosi' e' una sola drawImage. Gli aloni sono sfumati, quindi
   * la risoluzione bassa da vicino non si nota.
   */
  _creaStrato(visibilita) {
    const K = 0.1;                                  // pixel dello strato per pixel di mappa (1 px = 1 m)
    const c = document.createElement('canvas');
    c.width = Math.ceil(this.rete.g.W * K); c.height = Math.ceil(this.rete.g.H * K);
    const x = c.getContext('2d'), L = this.lamp, spr = this._sprite.lampione, R = 7;
    x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < L.x.length; i++) {
      // dietro un palazzo la pozza non si vede, ma un po' di luce sale sui muri;
      // fuori dalla mappa disegnata (visibilita' 0) non c'e' niente da illuminare
      const v = visibilita(L.x[i], L.y[i], L.d[i]);
      if (v <= 0) continue;
      x.globalAlpha = v < 0.5 ? 0.25 : 1;
      x.drawImage(spr, L.x[i] * K - R, L.y[i] * K - R, 2 * R, 2 * R);
    }
    this._strato = c; this._K = K;
    return c;
  }

  /** porta l'orologio della mappa alle HH:MM di oggi, ora di Madrid */
  vaiAlle(testo) {
    const [hh, mm = 0] = String(testo).split(':').map(Number);
    if (!Number.isFinite(hh)) return;
    const [h, m] = MADRID.format(new Date()).split(':').map(Number);
    this.sfasamento = ((hh * 60 + mm) - (h * 60 + m)) * 60000;
  }

  tempo(adesso = Date.now()) { return adesso + this.sfasamento; }

  /** chiamato a ogni fotogramma: fa avanzare il time-lapse e aggiorna la tinta */
  aggiorna(adesso, dt = 0) {
    if (this.lapso) this.sfasamento += dt * 1000 * (LAPSO - 1);
    const t = new Date(this.tempo(adesso));
    const s = sole(t), l = luce(s.alt);
    const [r, g, b] = l.colore;
    const css = l.notte === 0 && r === 255 && g === 255 && b === 255 ? 'transparent' : `rgb(${r},${g},${b})`;
    if (css !== this._css) { this.tinta.style.background = css; this._css = css; }
    this.stato = { ...l, alt: s.alt, az: s.az, ora: MADRID.format(t) };
    return this.stato;
  }

  // ---------------------------------------------------------------------------
  // lampioni: uno ogni 20-25 m, ai due lati delle vie carrabili, al centro dei
  // vicoli. Non e' il censimento vero (il comune lo ha, ma non e' aperto): e'
  // la densita' tipica di un centro storico, e di notte da' la forma alle vie.
  // ---------------------------------------------------------------------------
  _lampioni() {
    const r = this.rete, A = r.g.archi, C = r.C, p = {};
    const xs = [], ys = [], ds = [];
    const largo = A.nome.map((i) => /^(AVINGUDA|GRAN VIA|PASSEIG)/.test(r.g.nomi[i] ?? ''));
    let lato = 1;
    for (let e = 0; e < r.n; e++) {
      const len = r.len(e), carr = !!(r.cls(e) & C.AUTO);
      const passo = carr ? (largo[e] ? 28 : 24) : 20;
      for (let s = passo / 2; s < len; s += passo) {
        r.punto(e, s, p);
        const off = carr ? lato * (largo[e] ? 11 : 5) : 0;
        lato = -lato;
        r.sposta(p, p.tn * off, -p.te * off);
        if (p.x < 0 || p.y < 0 || p.x > r.g.W || p.y > r.g.H) continue;
        xs.push(p.x); ys.push(p.y); ds.push(p.d);
      }
    }
    this.lamp = { x: Float32Array.from(xs), y: Float32Array.from(ys), d: Float32Array.from(ds) };
  }

  /** uno sprite di alone, disegnato una volta e poi solo copiato: costa meno di un gradiente a fotogramma */
  _alone([r, g, b]) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d');
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, `rgba(${r},${g},${b},1)`);
    gr.addColorStop(0.18, `rgba(${r},${g},${b},0.75)`);
    gr.addColorStop(0.45, `rgba(${r},${g},${b},0.22)`);
    gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    return c;
  }

  /*
   * Le finestre: 79.000 punti. Disegnarli uno per uno a ogni fotogramma non si
   * puo', quindi si cuociono anche loro, su uno strato a 1,5 px per metro: le
   * finestre distano 3 m, cioe' 4,5 px, e restano distinte. Da vicino lo strato
   * si ingrandisce e sfuma, il che per una luce accesa va benissimo. Le poche
   * centinaia che si accendono e si spengono mentre guardi sono escluse dallo
   * strato e disegnate a parte, nitide.
   */
  _creaFinestre(visibilita) {
    const K = 0.15;
    const F = this._finestre = trovaFinestre(this.fin);
    const c = document.createElement('canvas');
    c.width = Math.ceil(this.rete.g.W * K); c.height = Math.ceil(this.rete.g.H * K);
    const x = c.getContext('2d');
    x.globalCompositeOperation = 'lighter';
    const vive = [];
    for (let i = 0; i < F.x.length; i++) {
      // una facciata e' sempre girata verso di noi: se e' coperta da un altro
      // edificio, la finestra non si vede
      if (visibilita(F.x[i], F.y[i], F.d[i]) < 0.9) continue;
      if (F.dinamica[i]) { vive.push(F.x[i], F.y[i], F.d[i], F.calore[i], (F.x[i] * 7 + F.y[i] * 13) % 997); continue; }
      const [r, g, b] = this.CALORI[F.calore[i]];
      x.fillStyle = `rgb(${r},${g},${b})`;
      x.globalAlpha = 0.55 + 0.45 * ((F.calore[i] * 97) % 7) / 7;   // non tutte accese allo stesso modo
      x.fillRect(F.x[i] * K - 0.8, F.y[i] * K - 0.8, 1.6, 1.6);
    }
    this._vive = Float32Array.from(vive);
    this._strFin = c; this._KF = K;
    return c;
  }

  /** quante finestre sono accese a quest'ora: il quartiere va a dormire */
  _quotaFinestre(ora) {
    const [h, m] = ora.split(':').map(Number), t = h + m / 60;
    const C = [.25, .12, .06, .04, .04, .06, .18, .40, .45, .35, .30, .30, .30, .30, .30, .32, .45, .70, .95, 1, 1, 1, .85, .55];
    const a = C[Math.floor(t) % 24], b = C[(Math.floor(t) + 1) % 24];
    return a + (b - a) * (t % 1);
  }

  misura(w, h, dpr) {
    this.tela.width = Math.round(w * dpr); this.tela.height = Math.round(h * dpr);
    this.tela.style.width = `${w}px`; this.tela.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /**
   * @param o, s     origine e scala della trasformazione mappa -> finestra (la
   *                 vista e' un'affine senza rotazione: calcolarla una volta per
   *                 fotogramma risparmia migliaia di chiamate a OpenSeadragon)
   * @param fari     [x, y, hx, hy, tipo] in pixel di finestra: centro e mezzo
   *                 veicolo verso il davanti
   */
  disegna(w, h, o, s, visibilita, fari) {
    const ctx = this.ctx, n = this.stato.notte;
    ctx.clearRect(0, 0, w, h);
    if (n <= 0.02) return;
    const pxM = 10 * s;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // lampioni: l'alone e' la pozza di luce a terra, ~7 m di raggio
    const strato = this._strato ?? this._creaStrato(visibilita);
    ctx.globalAlpha = n * (pxM < 0.25 ? 0.45 : pxM < 0.6 ? 0.65 : 0.8);   // da lontano migliaia di aloni si impastano
    ctx.drawImage(strato, o.x, o.y, strato.width / this._K * s, strato.height / this._K * s);

    // finestre accese
    if (this.fin) {
      const str = this._strFin ?? this._creaFinestre(visibilita);
      ctx.globalAlpha = n * this._quotaFinestre(this.stato.ora) * 0.6;
      ctx.drawImage(str, o.x, o.y, str.width / this._KF * s, str.height / this._KF * s);
      // quelle che si accendono e si spengono mentre guardi
      const V = this._vive, q = this.stato.ora, t = Date.now() / 1000, rr = Math.max(1, 0.45 * pxM);
      for (let i = 0; i < V.length; i += 5) {
        // ognuna ha il suo ritmo: un ciclo di qualche minuto, con la sua fase
        if (Math.sin(t / 90 + V[i + 4]) < 0.15) continue;
        const x = o.x + V[i] * s, y = o.y + V[i + 1] * s;
        if (x < 0 || y < 0 || x > w || y > h) continue;
        const [cr, cg, cb] = this.CALORI[V[i + 3]];
        ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
        ctx.globalAlpha = n * this._quotaFinestre(q) * 0.8;
        ctx.fillRect(x - rr, y - rr, 2 * rr, 2 * rr);
      }
    }

    // fari davanti, luci rosse dietro
    if (pxM > 0.25) {
      const sf = this._sprite.faro, ss = this._sprite.stop;
      const rf = Math.max(1.6, 2.6 * pxM), rs = Math.max(1.1, 1.1 * pxM);
      for (let i = 0; i < fari.length; i += 5) {
        const x = fari[i], y = fari[i + 1], hx = fari[i + 2], hy = fari[i + 3], tipo = fari[i + 4];
        const k = Math.hypot(hx, hy) || 1;
        if (tipo === 2) {                      // bici e patinetes: una lucina bianca davanti
          ctx.globalAlpha = n * 0.8;
          ctx.drawImage(sf, x + hx - rs, y + hy - rs, 2 * rs, 2 * rs);
          continue;
        }
        // la pozza dei fari sta ~4 m davanti al muso
        const avanti = 1 + (4 * pxM) / k;
        // in 'lighter' le auto in coda sommano i fari: tenerli bassi evita la macchia bianca
        ctx.globalAlpha = n * 0.5;
        ctx.drawImage(sf, x + hx * avanti - rf, y + hy * avanti - rf, 2 * rf, 2 * rf);
        ctx.globalAlpha = n * 0.85;
        ctx.drawImage(ss, x - hx * 1.05 - rs, y - hy * 1.05 - rs, 2 * rs, 2 * rs);
      }
    }
    ctx.restore();
  }
}
