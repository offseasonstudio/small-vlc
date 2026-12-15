/**
 * lineebus.js — il tracciato di ogni linea EMT, come rete orientata.
 *
 * Arriva da linee-bus-cli.mjs: per ogni linea, i tratti fra due fermate, nel
 * verso di marcia, con i punti in pianta (metri) e in mappa (pixel). Due
 * servizi, gli stessi della rete stradale ma ristretti alla linea:
 *   - candidati(): i tratti della linea vicini a un punto del feed;
 *   - strada():    il cammino lungo la linea fra due osservazioni.
 *
 * Seguire la linea invece della strada piu' breve risolve i due difetti del
 * grafo stradale: il bus non prende scorciatoie che la linea non fa, e non si
 * aggancia alla carreggiata del verso opposto, perche' il tratto di andata e
 * quello di ritorno sono distinti e orientati.
 */

const CELLA = 30;          // metri, indice spaziale
const RAGGIO = 40;         // oltre, l'osservazione non sta sulla linea (deviazione, deposito)
const PESO = 1.5;          // metri di percorso che vale un metro di distanza dal tracciato

export class LineeBus {
  constructor(dati) {
    this.linee = new Map();
    for (const [nome, lista] of Object.entries(dati?.linee ?? {})) {
      const tratti = lista.map((t) => {
        const n = t.en.length / 2, cum = new Float64Array(n);
        for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(t.en[2 * i] - t.en[2 * i - 2], t.en[2 * i + 1] - t.en[2 * i - 1]);
        return { ...t, n, cum, L: cum[n - 1] };
      });
      const dopo = new Map();            // punto -> tratti che partono da li'
      tratti.forEach((t, i) => { if (!dopo.has(t.da)) dopo.set(t.da, []); dopo.get(t.da).push(i); });
      const indice = new Map();
      tratti.forEach((t, i) => {
        for (let k = 1; k < t.n; k++) {
          const x0 = Math.min(t.en[2 * k - 2], t.en[2 * k]), x1 = Math.max(t.en[2 * k - 2], t.en[2 * k]);
          const y0 = Math.min(t.en[2 * k - 1], t.en[2 * k + 1]), y1 = Math.max(t.en[2 * k - 1], t.en[2 * k + 1]);
          for (let gx = Math.floor(x0 / CELLA); gx <= Math.floor(x1 / CELLA); gx++)
            for (let gy = Math.floor(y0 / CELLA); gy <= Math.floor(y1 / CELLA); gy++) {
              const c = gx + ',' + gy; if (!indice.has(c)) indice.set(c, []); indice.get(c).push(i * 4096 + k);
            }
        }
      });
      this.linee.set(nome, { tratti, dopo, indice });
    }
  }

  ha(linea) { return this.linee.has(linea); }

  /** i tratti della linea entro RAGGIO da (est, nord): [{ t, s, dist }], dal piu' vicino */
  candidati(linea, est, nord, quanti = 4) {
    const L = this.linee.get(linea);
    if (!L) return [];
    const migliori = new Map();
    const r = Math.ceil(RAGGIO / CELLA), gx = Math.floor(est / CELLA), gy = Math.floor(nord / CELLA);
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      for (const cod of L.indice.get((gx + dx) + ',' + (gy + dy)) ?? []) {
        const i = Math.floor(cod / 4096), k = cod % 4096, t = L.tratti[i], en = t.en;
        const ax = en[2 * k - 2], ay = en[2 * k - 1], vx = en[2 * k] - ax, vy = en[2 * k + 1] - ay, L2 = vx * vx + vy * vy;
        const u = L2 ? Math.max(0, Math.min(1, ((est - ax) * vx + (nord - ay) * vy) / L2)) : 0;
        const d = Math.hypot(ax + u * vx - est, ay + u * vy - nord);
        if (d > RAGGIO || (migliori.get(i)?.dist ?? Infinity) <= d) continue;
        migliori.set(i, { t: i, s: t.cum[k - 1] + u * (t.cum[k] - t.cum[k - 1]), dist: d });
      }
    }
    return [...migliori.values()].sort((a, b) => a.dist - b.dist).slice(0, quanti);
  }

  /** metri lungo la linea da `da` = {t, s} ad `a`, o null oltre maxM */
  _cammino(L, da, a, maxM) {
    if (da.t === a.t && a.s >= da.s) return { metri: a.s - da.s, tratti: [[da.t, da.s, a.s]] };
    // Dijkstra sui tratti: il costo e' quanto si e' percorso alla FINE del tratto
    const T = L.tratti, costo = new Map(), prec = new Map();
    const coda = [[T[da.t].L - da.s, da.t]];
    costo.set(da.t, coda[0][0]);
    while (coda.length) {
      coda.sort((x, y) => y[0] - x[0]);
      const [c, i] = coda.pop();
      if (c > (costo.get(i) ?? Infinity)) continue;
      if (c > maxM + T[a.t].L) break;
      for (const j of L.dopo.get(T[i].a) ?? []) {
        if (j === a.t) {
          const metri = c + a.s;
          if (metri > maxM) continue;
          // ricostruzione
          const tratti = [[a.t, 0, a.s]];
          for (let k = i; k !== undefined; k = prec.get(k)) tratti.push([k, k === da.t ? da.s : 0, T[k].L]);
          if (tratti[tratti.length - 1][0] !== da.t) continue;
          return { metri, tratti: tratti.reverse() };
        }
        const cc = c + T[j].L;
        if (cc < (costo.get(j) ?? Infinity) && cc <= maxM) { costo.set(j, cc); prec.set(j, i); coda.push([cc, j]); }
      }
    }
    return null;
  }

  /**
   * La strada lungo la linea fra due osservazioni, scegliendo fra i
   * candidati. `usato` e' il punto dove il bus disegnato sta ora.
   * @returns { pl: [{x, y, d, m}], a, metri } o null
   */
  strada(linea, usato, prima, dopo, metriAria) {
    const L = this.linee.get(linea);
    if (!L || !dopo.length) return null;
    const partenze = [];
    if (usato) partenze.push({ c: usato, costo: 0 });
    for (const c of prima) if (!usato || c.t !== usato.t) partenze.push({ c, costo: 5 + PESO * c.dist });
    if (!partenze.length) return null;
    const maxM = Math.max(250, metriAria * 2.5 + 150);
    let best = null;
    for (const p of partenze) for (const a of dopo) {
      // fermo, o un saltello del GPS all'indietro: resta dov'e'
      if (p.c.t === a.t && a.s < p.c.s && p.c.s - a.s < 20) {
        const costo = p.costo + PESO * a.dist;
        if (!best || costo < best.costo) best = { costo, cammino: { metri: 0, tratti: [[p.c.t, p.c.s, p.c.s]] }, a: p.c };
        continue;
      }
      const r = this._cammino(L, p.c, a, maxM);
      if (!r) continue;
      const costo = r.metri + p.costo + PESO * a.dist;
      if (!best || costo < best.costo) best = { costo, cammino: r, a };
    }
    if (!best) return null;
    return { pl: this._polilinea(L, best.cammino.tratti), a: best.a, metri: best.cammino.metri };
  }

  /** i pezzi di tratto come polilinea in mappa, con m in metri */
  _polilinea(L, pezzi) {
    const out = [];
    let m = 0, prima = null;
    const metti = (t, s) => {
      const p = punto(t, s);
      if (prima) m += Math.hypot(p.e - prima.e, p.n - prima.n);
      prima = p;
      out.push({ x: p.x, y: p.y, d: p.d, m });
    };
    for (const [i, s0, s1] of pezzi) {
      const t = L.tratti[i];
      metti(t, s0);
      for (let k = 1; k < t.n - 1; k++) if (t.cum[k] > s0 && t.cum[k] < s1) metti(t, t.cum[k]);
      metti(t, s1);
    }
    return out;
  }
}

/** il punto a s metri lungo il tratto: pianta e mappa */
function punto(t, s) {
  s = Math.max(0, Math.min(t.L, s));
  let k = 1;
  while (k < t.n - 1 && t.cum[k] < s) k++;
  const u = t.cum[k] > t.cum[k - 1] ? (s - t.cum[k - 1]) / (t.cum[k] - t.cum[k - 1]) : 0;
  const lerp = (arr, i, j) => arr[i] + (arr[j] - arr[i]) * u;
  return {
    e: lerp(t.en, 2 * k - 2, 2 * k), n: lerp(t.en, 2 * k - 1, 2 * k + 1),
    x: lerp(t.px, 2 * k - 2, 2 * k), y: lerp(t.px, 2 * k - 1, 2 * k + 1), d: lerp(t.d, k - 1, k),
  };
}
