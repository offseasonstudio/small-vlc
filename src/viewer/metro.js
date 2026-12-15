/**
 * metro.js — metro e tram di Metrovalencia sulla mappa.
 *
 * Non c'e' un feed in tempo reale delle posizioni: c'e' l'orario (GTFS), che
 * metro-cli.mjs ha gia' ritagliato sulla mappa e proiettato in pixel. Qui si
 * fa quello che farebbe un orologio di stazione: a quest'ora (l'ora di
 * Valencia, o quella simulata dal tasto T) ogni corsa in servizio sta fra due
 * fermate, a una frazione nota del tragitto. I treni frenano e ripartono:
 * fra due fermate la velocita' sale, resta e scende (profilo a trapezio), e in
 * stazione si fermano una ventina di secondi anche quando l'orario da' arrivo
 * e partenza uguali.
 *
 * Le linee in galleria si disegnano a livello della strada, tratteggiate, e i
 * treni li' sono "ai raggi X": semitrasparenti e senza occlusione, perche'
 * sotto terra non c'e' niente che li nasconda e niente che li mostri. Alla
 * profondita' vera (20 m sotto) la proiezione a 45 gradi li sposterebbe di
 * 20 m dalla strada che seguono, e sembrerebbero passare sotto le case.
 *
 * Il tram 4 invece e' in superficie: da vicino e' un convoglio di carrozze,
 * ognuna un volume come i bus, ognuna girata lungo la curva; si nasconde
 * dietro i palazzi e accende i fari.
 */

const SOSTA = 20;                  // secondi minimi in stazione
const LUNGO = { metro: 600, tram: 320 };   // lunghezza del convoglio, px di mappa (0,1 m/px)
const CARROZZE = 4, CARROZZA = 7.6;       // il tram 3800: quattro casse da ~7,6 m
const ROSSO = '#DB372B';           // il colore di Metrovalencia
const R = 7;                       // raggio del segnale di stazione, px di schermo

/** ora di Madrid: { data: 'YYYYMMDD', sec } da un istante in ms */
const MADRID = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const scarti = new Map();
function madrid(t) {
  const k = Math.floor(t / 900000);           // lo scarto cambia solo all'ora legale
  let off = scarti.get(k);
  if (off === undefined) {
    const p = Object.fromEntries(MADRID.formatToParts(k * 900000).map((x) => [x.type, x.value]));
    off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - k * 900000;
    scarti.set(k, off);
  }
  const loc = new Date(t + off);
  const data = `${loc.getUTCFullYear()}${String(loc.getUTCMonth() + 1).padStart(2, '0')}${String(loc.getUTCDate()).padStart(2, '0')}`;
  return { data, sec: (loc.getUTCHours() * 3600 + loc.getUTCMinutes() * 60 + loc.getUTCSeconds()) + (t % 1000) / 1000 };
}
const ieri = (data) => {
  const d = new Date(Date.UTC(+data.slice(0, 4), +data.slice(4, 6) - 1, +data.slice(6, 8)) - 86400000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
};

/** profilo a trapezio: accelera nel primo quarto, frena nell'ultimo */
function profilo(u) {
  const f = 0.25, v = 1 / (1 - f);
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (u < f) return 0.5 * v * u * u / f;
  if (u > 1 - f) return 1 - 0.5 * v * (1 - u) * (1 - u) / f;
  return v * (u - f / 2);
}

export class Metro {
  constructor(dati) {
    this.linee = dati.linee;
    this.stazioni = dati.stazioni;
    this.bocche = dati.bocche;
    this.calendario = dati.calendario;
    this.mostra = true;
    this.aperta = null;
    this.inVista = 0;
    this._schermo = new Float32Array(this.stazioni.length * 3);
    this._giorno = null;

    // i percorsi: lunghezza cumulata lungo il tracciato, per trovare un punto
    // a una distanza data con una ricerca binaria
    this.percorsi = dati.percorsi.map((P) => {
      const n = P.pts.length / 2, cum = new Float64Array(n);
      for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(P.pts[2 * i] - P.pts[2 * i - 2], P.pts[2 * i + 1] - P.pts[2 * i - 1]);
      const L = this.linee[P.linea];
      return { ...P, cum, n, tram: !!L?.tram, colore: L?.colore ?? '#888' };
    });
    // le corse, come numeri: [percorso, servizio, a0, p0, a1, p1, ...]
    this.corse = dati.corse.map((c) => ({ p: this.percorsi[c[0]], s: String(c[1]), t: c.slice(2) }));

    // un solo tracciato per linea e forma, per disegnare le linee senza
    // ripassare dieci volte lo stesso tratto
    this.tracciati = new Map();
    for (const P of this.percorsi) {
      const k = `${P.linea}|${P.pts[0]},${P.pts[1]}|${P.pts[P.pts.length - 2]},${P.pts[P.pts.length - 1]}`;
      const k2 = `${P.linea}|${P.pts[P.pts.length - 2]},${P.pts[P.pts.length - 1]}|${P.pts[0]},${P.pts[1]}`;
      if (!this.tracciati.has(k) && !this.tracciati.has(k2)) this.tracciati.set(k, P);
    }

    scheda(this);
  }

  /** le corse dei servizi attivi oggi (e ieri, per quelle oltre mezzanotte) */
  _corseDi(data) {
    if (this._giorno?.data === data) return this._giorno.lista;
    const oggi = new Set(this.calendario[data] ?? []), prima = new Set(this.calendario[ieri(data)] ?? []);
    const lista = [];
    for (const c of this.corse) {
      if (oggi.has(c.s)) lista.push({ c, sposta: 0 });
      // una corsa di ieri alle 25:10 e' oggi all'1:10
      if (prima.has(c.s) && c.t[c.t.length - 1] >= 86400) lista.push({ c, sposta: 86400 });
    }
    this._giorno = { data, lista };
    return lista;
  }

  /** dove sta una corsa al secondo `T`: { dist } lungo il percorso, o null */
  _dove(c, T) {
    const t = c.t, n = t.length / 2, P = c.p;
    const arr = (k) => t[2 * k], par = (k) => t[2 * k + 1];
    // finestra di sosta in ogni fermata: almeno SOSTA secondi, centrata sull'orario
    const da = (k) => Math.min(arr(k), (arr(k) + par(k)) / 2 - SOSTA / 2);
    const a = (k) => Math.max(par(k), (arr(k) + par(k)) / 2 + SOSTA / 2);
    if (T < da(0) || T > a(n - 1)) return null;
    for (let k = 0; k < n; k++) {
      if (T <= a(k)) {
        if (T >= da(k)) return { dist: P.dist[k], fermo: true };
        // in viaggio fra k-1 e k
        const t0 = a(k - 1), t1 = da(k);
        const u = t1 > t0 ? (T - t0) / (t1 - t0) : 1;
        return { dist: P.dist[k - 1] + (P.dist[k] - P.dist[k - 1]) * profilo(u), fermo: false };
      }
    }
    return null;
  }

  /** punto a distanza `s` lungo il percorso: [x, y, d, angolo] */
  _punto(P, s) {
    const cum = P.cum, pts = P.pts;
    s = Math.max(0, Math.min(cum[P.n - 1], s));
    let lo = 0, hi = P.n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const seg = cum[hi] - cum[lo] || 1, u = (s - cum[lo]) / seg;
    const x0 = pts[2 * lo], y0 = pts[2 * lo + 1], x1 = pts[2 * hi], y1 = pts[2 * hi + 1];
    return [x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, P.d[lo] + (P.d[hi] - P.d[lo]) * u, Math.atan2(y1 - y0, x1 - x0)];
  }

  /** il pezzo di tracciato fra s0 e s1, in pixel di mappa */
  _pezzo(P, s0, s1) {
    const out = [];
    const a = this._punto(P, s0), b = this._punto(P, s1);
    out.push(a[0], a[1]);
    for (let i = 0; i < P.n; i++) if (P.cum[i] > s0 && P.cum[i] < s1) out.push(P.pts[2 * i], P.pts[2 * i + 1]);
    out.push(b[0], b[1]);
    return out;
  }

  /** i treni in servizio adesso: [{ P, dist, fermo, linea }] */
  treni(tempo) {
    const { data, sec } = madrid(tempo);
    const out = [];
    for (const { c, sposta } of this._corseDi(data)) {
      const T = sec + sposta;
      if (T < c.t[0] - SOSTA || T > c.t[c.t.length - 1] + SOSTA) continue;
      const q = this._dove(c, T);
      if (q) out.push({ P: c.p, ...q });
    }
    return out;
  }

  /** le prossime partenze da una stazione, per linea e direzione */
  partenze(st, tempo, quante = 3) {
    const { data, sec } = madrid(tempo);
    const gruppi = new Map();
    for (const { c, sposta } of this._corseDi(data)) {
      const k = c.p.fermate.indexOf(st.id);
      if (k < 0 || k === c.p.fermate.length - 1) continue;      // al capolinea non si parte
      const T = c.t[2 * k + 1] - sposta;
      if (T < sec - 20) continue;
      const g = `${c.p.linea}|${c.p.verso}`;
      if (!gruppi.has(g)) gruppi.set(g, { linea: c.p.linea, verso: c.p.verso, tra: [] });
      gruppi.get(g).tra.push(T - sec);
    }
    return [...gruppi.values()]
      .map((g) => ({ ...g, tra: g.tra.sort((a, b) => a - b).slice(0, quante) }))
      .sort((a, b) => a.tra[0] - b.tra[0]);
  }

  // -------------------------------------------------------------------------
  // disegno
  // -------------------------------------------------------------------------
  disegna(ctx, suSchermo, w, h, s, visibilita, tempo, { sagome, fari, W, H }) {
    this._schermo.fill(0);
    this.inVista = 0;
    if (!this.mostra) return;
    const pxM = 10 * s;
    const o = suSchermo(0, 0);
    const sx = (x) => o.x + x * s, sy = (y) => o.y + y * s;
    const dentro = (x, y) => x >= 0 && y >= 0 && x < W && y < H;

    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';

    // --- le linee ---
    const largo = Math.max(1.6, Math.min(5, 1.4 * pxM));
    for (const P of this.tracciati.values()) {
      // dove la mappa non e' disegnata (il nero attorno ai tile) la linea si
      // interrompe: una volta sola, la maschera non cambia
      P.su ??= Uint8Array.from({ length: P.n }, (_, i) => visibilita(P.pts[2 * i], P.pts[2 * i + 1], P.d[i]) > 0);
      ctx.beginPath();
      let su = false;
      for (let i = 0; i < P.n; i++) {
        if (!P.su[i]) { su = false; continue; }
        const x = sx(P.pts[2 * i]), y = sy(P.pts[2 * i + 1]);
        su ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        su = true;
      }
      if (P.tram) {
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.32; ctx.lineWidth = largo * 0.8; ctx.strokeStyle = P.colore; ctx.stroke();
      } else {
        // la galleria: un'ombra scura continua e sopra il tratteggio colorato
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.22; ctx.lineWidth = largo + 3; ctx.strokeStyle = '#17140f'; ctx.stroke();
        ctx.setLineDash([largo * 2.4, largo * 2]);
        ctx.globalAlpha = 0.6; ctx.lineWidth = largo; ctx.strokeStyle = P.colore; ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // --- i treni ---
    const treni = this.treni(tempo);
    const vagoni = [];                    // le carrozze del tram, da dipingere in ordine
    for (const t of treni) {
      const P = t.P, L = P.tram ? LUNGO.tram : LUNGO.metro;
      // il convoglio va dal muso (dist) all'indietro; si disegna se un pezzo e' in mappa
      const testa = this._punto(P, t.dist);
      const mezzo = this._punto(P, t.dist - L / 2);
      if (!dentro(mezzo[0], mezzo[1]) || visibilita(mezzo[0], mezzo[1], mezzo[2]) <= 0) continue;
      const e = { x: sx(mezzo[0]), y: sy(mezzo[1]) };
      if (e.x < -80 || e.y < -80 || e.x > w + 80 || e.y > h + 80) continue;
      this.inVista++;

      if (P.tram) {
        const vis = visibilita(mezzo[0], mezzo[1], mezzo[2]);
        if (vis <= 0) continue;
        if (vis > 0.5) {
          const ang = testa[3];
          fari.push(sx(testa[0]), sy(testa[1]), Math.cos(ang) * 60 * s, Math.sin(ang) * 60 * s, 1);
        }
        if (pxM >= 2.2) {
          for (let k = 0; k < CARROZZE; k++) {
            const c = this._punto(P, t.dist - (k + 0.5) * (L / CARROZZE));
            const v = visibilita(c[0], c[1], c[2]);
            if (v <= 0) continue;
            const dir = sagome.dirDaSchermo(Math.cos(c[3]), Math.sin(c[3]));
            vagoni.push({ x: sx(c[0]), y: sy(c[1]), dir, v, col: P.colore });
          }
          continue;
        }
        ctx.globalAlpha = vis;
        this._serpente(ctx, P, t.dist, L, sx, sy, Math.max(3.5, 2.6 * pxM), P.colore);
        ctx.globalAlpha = 1;
        continue;
      }
      // metro, sotto terra: ai raggi X
      ctx.globalAlpha = 0.82;
      this._serpente(ctx, P, t.dist, L, sx, sy, Math.max(4, 2.8 * pxM), P.colore);
      ctx.globalAlpha = 1;
    }
    // le carrozze del tram: prima le lontane (in alto sullo schermo)
    vagoni.sort((a, b) => a.y - b.y);
    for (const c of vagoni) {
      ctx.globalAlpha = c.v;
      sagome.dipingi(ctx, 'tram', c.col, c.dir, c.x, c.y, pxM);
    }
    ctx.globalAlpha = 1;

    // --- gli accessi, da vicino ---
    if (pxM > 1.6) {
      for (const b of this.bocche) {
        if (visibilita(b.x, b.y, b.d) <= 0) continue;
        const x = sx(b.x), y = sy(b.y);
        if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
        ctx.fillStyle = ROSSO; ctx.strokeStyle = '#17140fcc'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.roundRect(x - 4.5, y - 4.5, 9, 9, 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = '700 7px ui-sans-serif,system-ui,sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('m', x, y + 0.3);
      }
    }

    // --- le stazioni ---
    const S = this._schermo;
    ctx.textBaseline = 'middle';
    this.stazioni.forEach((st, i) => {
      if (visibilita(st.x, st.y, st.d) <= 0) return;
      const x = sx(st.x), y = sy(st.y);
      if (x < -60 || y < -30 || x > w + 60 || y > h + 30) return;
      S[i * 3] = x; S[i * 3 + 1] = y; S[i * 3 + 2] = 1;
      const su = this.sotto === st || this.aperta === st;
      const r = su ? R + 2 : R;
      ctx.fillStyle = ROSSO; ctx.strokeStyle = '#17140f'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(x - r, y - r, 2 * r, 2 * r, r * 0.35); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = `700 ${Math.round(r * 1.35)}px ui-sans-serif,system-ui,sans-serif`;
      ctx.textAlign = 'center'; ctx.fillText('m', x, y + 0.5);
      // i pallini delle linee sotto il segnale
      const ln = st.linee, dx = 7;
      ln.forEach((l, j) => {
        const cx = x + (j - (ln.length - 1) / 2) * dx;
        ctx.beginPath(); ctx.arc(cx, y + r + 6, 3, 0, Math.PI * 2);
        ctx.fillStyle = this.linee[l]?.colore ?? '#888'; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = '#17140fcc'; ctx.stroke();
      });
      if (pxM > 0.9 || su) {
        ctx.font = '600 11.5px ui-sans-serif,system-ui,sans-serif';
        ctx.textAlign = 'left';
        ctx.lineWidth = 3; ctx.strokeStyle = '#17140fdd';
        ctx.strokeText(st.nome, x + r + 5, y);
        ctx.fillStyle = '#efe7db'; ctx.fillText(st.nome, x + r + 5, y);
      }
    });
    ctx.restore();

    // la scheda aperta si aggiorna da sola, come un tabellone
    if (this.aperta && tempo - this._resa > 10000) this.apri(this.aperta, tempo);
  }

  /** il convoglio come un tratto spesso che segue la curva */
  _serpente(ctx, P, dist, L, sx, sy, spesso, col) {
    const pz = this._pezzo(P, dist - L, dist);
    ctx.beginPath();
    for (let i = 0; i < pz.length; i += 2) { const x = sx(pz[i]), y = sy(pz[i + 1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.lineWidth = spesso + 3; ctx.strokeStyle = '#17140fcc'; ctx.stroke();
    ctx.lineWidth = spesso; ctx.strokeStyle = col; ctx.stroke();
    // il muso, chiaro: dice dove va
    const t = this._punto(P, dist);
    ctx.beginPath(); ctx.arc(sx(t[0]), sy(t[1]), spesso * 0.32, 0, Math.PI * 2);
    ctx.fillStyle = '#fff6e0'; ctx.fill();
  }

  // -------------------------------------------------------------------------
  // la scheda delle partenze
  // -------------------------------------------------------------------------
  colpito(x, y) {
    if (!this.mostra) return null;
    const S = this._schermo;
    let best = null, bestD = (R + 8) ** 2;
    for (let i = 0; i < this.stazioni.length; i++) {
      if (!S[i * 3 + 2]) continue;
      const d = (S[i * 3] - x) ** 2 + (S[i * 3 + 1] - y) ** 2;
      if (d < bestD) { bestD = d; best = this.stazioni[i]; }
    }
    return best;
  }

  apri(st, tempo) {
    this.aperta = st;
    this._resa = tempo;
    const el = this.el;
    // le direzioni che partono nelle prossime due ore; se non ce n'e' nessuna
    // (di notte) le prime che ripartono, con l'orario invece dei minuti
    const tutte = this.partenze(st, tempo);
    const vicine = tutte.filter((r) => r.tra[0] < 7200).map((r) => ({ ...r, tra: r.tra.filter((x) => x < 7200) }));
    const righe = vicine.length ? vicine : tutte.slice(0, 4);
    const ORA = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' });
    const quando = (s) => s < 45 ? 'ora' : s < 3600 ? `${Math.round(s / 60)}′` : ORA.format(tempo + s * 1000);
    const tram = st.linee.every((l) => this.linee[l]?.tram);
    el.innerHTML = `
      <button data-chiudi aria-label="chiudi">&times;</button>
      <h2>${esc(st.nome)}</h2>
      <div class="specie"><i style="background:${ROSSO}"></i>${tram ? 'fermata del tram' : 'stazione della metro'}
        ${st.linee.map((l) => `<b class="linea" style="background:${this.linee[l]?.colore};border-color:transparent;color:#fff">${l}</b>`).join('')}
      </div>
      ${righe.length ? `<table class="partenze">${righe.map((r) => `
        <tr><td><b class="linea" style="background:${this.linee[r.linea]?.colore}">${r.linea}</b></td>
        <td>${esc(r.verso)}</td><td>${r.tra.map(quando).join(' · ')}</td></tr>`).join('')}</table>`
        : '<p class="muto">Nessuna partenza nelle prossime ore: il servizio è chiuso.</p>'}
      <div class="piede"><span>orario di Metrovalencia (GTFS)</span><span>si aggiorna da sola</span></div>`;
    el.classList.add('visibile');
  }

  chiudi() { if (this.aperta) { this.aperta = null; this.el.classList.remove('visibile'); } }
}

function scheda(m) {
  m.el = document.querySelector('#scheda');
  // la crocetta la gestisce anche punti.js; qui basta smettere di aggiornarla
  m.el.addEventListener('click', (ev) => { if (ev.target.closest('[data-chiudi]')) m.aperta = null; });
}
function esc(t) { return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
