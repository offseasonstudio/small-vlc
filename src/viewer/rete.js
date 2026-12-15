/**
 * rete.js — la rete stradale come struttura navigabile, nel browser.
 *
 * Tre servizi, usati da tutto quello che si muove:
 *   - punto(e, s):  dove sta, in mappa e in pianta, chi e' a s metri lungo l'arco
 *   - aggancia():   l'arco piu' vicino a un punto della pianta (per i bus)
 *   - percorso():   la strada piu' breve fra due punti della rete (per i bus)
 *
 * Le distanze sono METRI sul terreno, mai pixel: la vista obliqua schiaccia il
 * nord-sud, e un'auto a 30 km/h deve andare a 30 km/h sulla strada.
 *
 * Il verso: +1 percorre l'arco da a verso b, -1 al contrario. Un arco con
 * dir = 0 si percorre nei due versi, con dir = +1/-1 solo in quello.
 */

export class Rete {
  constructor(g, frame) {
    this.g = g;
    this.f = frame;
    this.C = g.classi;
    const A = g.archi;
    this.n = A.a.length;
    this.uscite = new Map();                       // vertice -> [[arco, verso]]
    const agg = (v, e, verso) => { if (!this.uscite.has(v)) this.uscite.set(v, []); this.uscite.get(v).push([e, verso]); };
    for (let e = 0; e < this.n; e++) { agg(A.a[e], e, +1); agg(A.b[e], e, -1); }

    // indice spaziale dei segmenti, in pianta
    this.CELLA = 25;
    this.indice = new Map();
    const V = g.vertici;
    for (let e = 0; e < this.n; e++) {
      for (let k = 1; k < A.pn[e]; k++) {
        const va = g.punti[A.p0[e] + k - 1], vb = g.punti[A.p0[e] + k];
        const x0 = Math.min(V.e[va], V.e[vb]), x1 = Math.max(V.e[va], V.e[vb]);
        const y0 = Math.min(V.n[va], V.n[vb]), y1 = Math.max(V.n[va], V.n[vb]);
        for (let gx = Math.floor(x0 / this.CELLA); gx <= Math.floor(x1 / this.CELLA); gx++)
          for (let gy = Math.floor(y0 / this.CELLA); gy <= Math.floor(y1 / this.CELLA); gy++) {
            const c = gx + ',' + gy; if (!this.indice.has(c)) this.indice.set(c, []); this.indice.get(c).push(e * 64 + k);
          }
      }
    }
    // la mappa lineare pianta -> schermo, per spostare un punto di qualche
    // metro (la corsia, il marciapiede) senza ripassare da lat/lon
    const { right, camUp, fwd } = frame.camera;
    this.J = { r0: right[0], r1: right[1], c0: camUp[0], c1: camUp[1], f0: fwd[0], f1: fwd[1], mpp: frame.mpp };
    this._p = { x: 0, y: 0, d: 0, e: 0, n: 0, te: 1, tn: 0 };
  }

  len(e) { return this.g.archi.len[e]; }
  cls(e) { return this.g.archi.cls[e]; }
  /** vertice in cui si arriva percorrendo e nel verso dato */
  arrivo(e, verso) { return verso > 0 ? this.g.archi.b[e] : this.g.archi.a[e]; }
  partenza(e, verso) { return verso > 0 ? this.g.archi.a[e] : this.g.archi.b[e]; }

  /** si puo' percorrere e nel verso dato, con questa maschera di classi? */
  ammesso(e, verso, maschera, senso = true) {
    if (!(this.g.archi.cls[e] & maschera)) return false;
    if (!senso) return true;
    const d = this.g.archi.dir[e];
    return d === 0 || d === verso;
  }

  /**
   * Il punto a s metri da `a` lungo l'arco e. Restituisce un oggetto RIUSATO
   * (copiarlo se serve tenerlo): x,y,d in mappa, e,n in pianta, te,tn la
   * direzione a->b del segmento in pianta, unitaria.
   */
  punto(e, s, out = this._p) {
    const g = this.g, A = g.archi, V = g.vertici;
    const p0 = A.p0[e], pn = A.pn[e];
    s = Math.max(0, Math.min(A.len[e], s));
    let k = 1;
    while (k < pn - 1 && g.cum[p0 + k] < s) k++;
    const va = g.punti[p0 + k - 1], vb = g.punti[p0 + k];
    const ca = g.cum[p0 + k - 1], cb = g.cum[p0 + k];
    const t = cb > ca ? (s - ca) / (cb - ca) : 0;
    out.x = V.x[va] + (V.x[vb] - V.x[va]) * t;
    out.y = V.y[va] + (V.y[vb] - V.y[va]) * t;
    out.d = V.d[va] + (V.d[vb] - V.d[va]) * t;
    out.e = V.e[va] + (V.e[vb] - V.e[va]) * t;
    out.n = V.n[va] + (V.n[vb] - V.n[va]) * t;
    const de = V.e[vb] - V.e[va], dn = V.n[vb] - V.n[va], L = Math.hypot(de, dn) || 1;
    out.te = de / L; out.tn = dn / L;
    return out;
  }

  /** sposta in pianta di (oe, on) metri un punto gia' calcolato, in mappa */
  sposta(p, oe, on) {
    const J = this.J;
    p.x += (oe * J.r0 + on * J.r1) / J.mpp;
    p.y -= (oe * J.c0 + on * J.c1) / J.mpp;
    p.d += oe * J.f0 + on * J.f1;
    p.e += oe; p.n += on;
    return p;
  }

  /** un vettore di pianta (metri) in pixel di mappa */
  vettore(oe, on) {
    const J = this.J;
    return [(oe * J.r0 + on * J.r1) / J.mpp, -(oe * J.c0 + on * J.c1) / J.mpp];
  }

  /** l'arco ammesso piu' vicino a (est, nord), entro maxM metri */
  aggancia(est, nord, maschera, maxM = 30) {
    const g = this.g, A = g.archi, V = g.vertici;
    let best = null;
    const r = Math.ceil(maxM / this.CELLA);
    const gx = Math.floor(est / this.CELLA), gy = Math.floor(nord / this.CELLA);
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      for (const cod of this.indice.get((gx + dx) + ',' + (gy + dy)) ?? []) {
        const e = Math.floor(cod / 64), k = cod % 64;
        if (!(A.cls[e] & maschera)) continue;
        const va = g.punti[A.p0[e] + k - 1], vb = g.punti[A.p0[e] + k];
        const ax = V.e[va], ay = V.n[va], bx = V.e[vb], by = V.n[vb];
        const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
        const t = L2 ? Math.max(0, Math.min(1, ((est - ax) * vx + (nord - ay) * vy) / L2)) : 0;
        const d = Math.hypot(ax + t * vx - est, ay + t * vy - nord);
        if (d <= maxM && (!best || d < best.dist)) {
          const ca = g.cum[A.p0[e] + k - 1], cb = g.cum[A.p0[e] + k];
          best = { e, s: ca + t * (cb - ca), dist: d };
        }
      }
    }
    return best;
  }

  /**
   * Gli archi ammessi entro maxM da (est, nord), il punto piu' vicino di
   * ciascuno, dal piu' vicino: al massimo `quanti`. Su un viale a due
   * carreggiate il piu' vicino e' spesso quella sbagliata, e solo chi ha le
   * alternative puo' accorgersene.
   */
  agganciaTutti(est, nord, maschera, maxM = 30, quanti = 4) {
    const g = this.g, A = g.archi, V = g.vertici;
    const migliori = new Map();
    const r = Math.ceil(maxM / this.CELLA);
    const gx = Math.floor(est / this.CELLA), gy = Math.floor(nord / this.CELLA);
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      for (const cod of this.indice.get((gx + dx) + ',' + (gy + dy)) ?? []) {
        const e = Math.floor(cod / 64), k = cod % 64;
        if (!(A.cls[e] & maschera)) continue;
        const va = g.punti[A.p0[e] + k - 1], vb = g.punti[A.p0[e] + k];
        const ax = V.e[va], ay = V.n[va], bx = V.e[vb], by = V.n[vb];
        const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
        const t = L2 ? Math.max(0, Math.min(1, ((est - ax) * vx + (nord - ay) * vy) / L2)) : 0;
        const d = Math.hypot(ax + t * vx - est, ay + t * vy - nord);
        if (d > maxM || (migliori.get(e)?.dist ?? Infinity) <= d) continue;
        const ca = g.cum[A.p0[e] + k - 1], cb = g.cum[A.p0[e] + k];
        migliori.set(e, { e, s: ca + t * (cb - ca), dist: d });
      }
    }
    return [...migliori.values()].sort((a, b) => a.dist - b.dist).slice(0, quanti);
  }

  /**
   * Percorso piu' breve da `da` = {e, s} ad `a` = {e, s}, rispettando i sensi.
   * Restituisce { metri, tratti: [{e, s0, s1}] } o null. Ogni tratto va da s0
   * a s1 lungo il suo arco (s1 < s0 = si percorre contro a->b).
   */
  percorso(da, a, maschera, maxM = 4000, senso = true) {
    const A = this.g.archi;
    const ammesso = (e, v, m) => this.ammesso(e, v, m, senso);
    if (da.e === a.e) {
      const verso = a.s >= da.s ? 1 : -1;
      if (ammesso(da.e, verso, maschera)) return { metri: Math.abs(a.s - da.s), tratti: [{ e: da.e, s0: da.s, s1: a.s }] };
    }
    const dist = new Map(), prec = new Map();
    const heap = new Heap();
    for (const verso of [1, -1]) {
      if (!ammesso(da.e, verso, maschera)) continue;
      const n = this.arrivo(da.e, verso);
      const c = verso > 0 ? A.len[da.e] - da.s : da.s;
      if (c < (dist.get(n) ?? Infinity)) { dist.set(n, c); prec.set(n, { e: da.e, verso, inizio: true }); heap.push(c, n); }
    }
    // dove si puo' entrare nell'arco d'arrivo, e quanto manca da li'
    const entrate = [];
    if (ammesso(a.e, 1, maschera)) entrate.push({ n: A.a[a.e], resto: a.s, s0: 0 });
    if (ammesso(a.e, -1, maschera)) entrate.push({ n: A.b[a.e], resto: A.len[a.e] - a.s, s0: A.len[a.e] });
    if (!entrate.length) return null;
    let migliore = null;
    while (heap.size) {
      const [c, n] = heap.pop();
      if (c > (dist.get(n) ?? Infinity)) continue;
      if (c > maxM || (migliore && c >= migliore.metri)) break;
      for (const en of entrate) if (en.n === n && (!migliore || c + en.resto < migliore.metri)) migliore = { metri: c + en.resto, en };
      for (const [e, verso] of this.uscite.get(n) ?? []) {
        if (!ammesso(e, verso, maschera)) continue;
        const m = this.arrivo(e, verso), cc = c + A.len[e];
        if (cc < (dist.get(m) ?? Infinity)) { dist.set(m, cc); prec.set(m, { e, verso, da: n }); heap.push(cc, m); }
      }
    }
    if (!migliore) return null;
    // ricostruzione all'indietro
    const tratti = [{ e: a.e, s0: migliore.en.s0, s1: a.s }];
    let n = migliore.en.n;
    for (let guardia = 0; guardia < 5000; guardia++) {
      const p = prec.get(n);
      if (p.inizio) { tratti.push({ e: p.e, s0: da.s, s1: p.verso > 0 ? A.len[p.e] : 0 }); break; }
      tratti.push({ e: p.e, s0: p.verso > 0 ? 0 : A.len[p.e], s1: p.verso > 0 ? A.len[p.e] : 0 });
      n = p.da;
    }
    tratti.reverse();
    return { metri: migliore.metri, tratti };
  }

  /**
   * Un percorso come polilinea densa: [{x, y, d, m}] con m i metri cumulati.
   * Serve ad animare un veicolo lungo la strada invece che in retta.
   */
  polilinea(tratti) {
    const g = this.g, A = g.archi;
    const out = [];
    let m = 0, prima = null;
    const metti = (e, s) => {
      const p = this.punto(e, s);
      if (prima) m += Math.hypot(p.e - prima.e, p.n - prima.n);
      prima = { e: p.e, n: p.n };
      out.push({ x: p.x, y: p.y, d: p.d, m });
    };
    for (const { e, s0, s1 } of tratti) {
      metti(e, s0);
      const p0 = A.p0[e], pn = A.pn[e];
      const interni = [];
      for (let k = 1; k < pn - 1; k++) { const c = g.cum[p0 + k]; if (c > Math.min(s0, s1) && c < Math.max(s0, s1)) interni.push(c); }
      if (s1 < s0) interni.reverse();
      for (const c of interni) metti(e, c);
      metti(e, s1);
    }
    return out;
  }
}

/** coda di priorita' minima, minimale */
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(k, v) {
    const a = this.a; a.push([k, v]);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

/** posizione lungo una polilinea densa a m metri dall'inizio */
export function lungoPolilinea(pl, m) {
  if (m <= 0) return pl[0];
  const ult = pl[pl.length - 1];
  if (m >= ult.m) return ult;
  let lo = 0, hi = pl.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pl[mid].m < m) lo = mid; else hi = mid; }
  const a = pl[lo], b = pl[hi], t = b.m > a.m ? (m - a.m) / (b.m - a.m) : 0;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, d: a.d + (b.d - a.d) * t, m };
}
