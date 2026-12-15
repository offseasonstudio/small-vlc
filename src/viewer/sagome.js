/**
 * sagome.js — auto, bus, bici, patinetes e persone disegnati come volumi.
 *
 * Da vicino un'auto non puo' restare un trattino: la mappa e' illustrata a
 * mano e un rettangolo colorato ci sta male. Ma nemmeno serve disegnare
 * un'automobile: basta un PARALLELEPIPEDO proiettato con la stessa camera che
 * ha prodotto la mappa, e l'occhio ci legge un'auto. Costruirlo cosi' invece
 * che disegnarlo a mano ha tre vantaggi: sta nella stessa prospettiva del
 * disegno, gira correttamente a ogni angolo di marcia, e un bus e' la stessa
 * cosa piu' grande.
 *
 * Proiezione (la stessa di geo.js, scritta come mappa lineare):
 *   un punto a (oe, on) metri in pianta e h metri di quota, rispetto al centro
 *   del veicolo a terra, si sposta sullo schermo di
 *     dx = (oe·r0 + on·r1) / mpp
 *     dy = -(oe·c0 + on·c1) / mpp - 0,7071·h / mpp
 *   in pixel di mappa. La quota muove solo in verticale: e' una proiezione
 *   ortografica, non prospettica.
 *
 * Le facce si dipingono dal fondo in avanti, ordinate per profondita', con tre
 * toni: tetto chiaro, lato illuminato, lato in ombra. Il sole e' quello del
 * disegno (pomeriggio da sud-ovest), non quello dell'ora corrente: le ombre
 * della mappa sono dipinte e non si possono spostare, e un'auto illuminata da
 * un'altra parte si noterebbe.
 *
 * Le sagome si cuociono una volta per 16 direzioni di marcia e per colore, e
 * poi si copiano. A 16 direzioni il passo e' 22 gradi: su un'auto lunga 4 m
 * sono 8 cm di scarto sulla coda, invisibili.
 */

const REF = 16;            // pixel per metro delle sagome cotte
export const DIR = 16;     // direzioni di marcia
const SOLE = [-0.6, -0.8]; // da dove viene la luce, in pianta (est, nord)

/** i volumi: [lunghezza, larghezza, da quota, a quota, scostamento in lungo, vetro] */
const VOLUMI = {
  auto: [[4.3, 1.80, 0, 0.78, 0, 0], [2.3, 1.68, 0.78, 1.45, -0.2, 0.55]],
  bus: [[12, 2.30, 0, 0.55, 0, 0], [12, 2.55, 0.55, 3.15, 0, 0.5]],
  // una cassa del tram (serie 3800): il convoglio e' fatto di quattro, ognuna girata sulla curva
  tram: [[7.4, 2.30, 0.25, 0.9, 0, 0], [7.4, 2.40, 0.9, 3.3, 0, 0.55]],
  bici: [[1.7, 0.42, 0.2, 1.05, 0, 0], [0.5, 0.42, 1.05, 1.72, -0.1, 0]],
  patinete: [[1.1, 0.36, 0.1, 0.95, 0, 0], [0.45, 0.42, 0.95, 1.72, 0, 0]],
  pedone: [[0.42, 0.46, 0, 1.42, 0, 0], [0.26, 0.26, 1.42, 1.70, 0, 0]],
};

const chiaro = (c, k) => mix(c, [255, 252, 244], k);
const scuro = (c, k) => mix(c, [26, 20, 16], k);
function mix(a, b, k) { return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * k)); }
function rgb(c, a = 1) { return a >= 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${a})`; }

export function leggiColore(css) {
  if (css[0] === '#') {
    const h = css.length === 4 ? css.slice(1).split('').map((c) => c + c).join('') : css.slice(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const m = css.match(/-?\d+\.?\d*/g).map(Number);
  if (css.startsWith('hsl')) return hslRgb(m[0], m[1] / 100, m[2] / 100);
  return m.slice(0, 3);
}
function hslRgb(h, s, l) {
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}

export class Sagome {
  /** @param J la mappa lineare di Rete: { r0, r1, c0, c1, mpp } */
  constructor(J) {
    this.J = J;
    this.cache = new Map();
    this.ref = REF;
  }

  /**
   * La direzione (0..DIR-1) di chi si muove di (dx, dy) pixel SULLO SCHERMO.
   * Le sagome si girano con la direzione in pianta (est, nord), non con
   * l'angolo sullo schermo: a 45 gradi di inclinazione i due differiscono, e
   * un veicolo girato con l'angolo dello schermo va di traverso.
   */
  dirDaSchermo(dx, dy) {
    const J = this.J;
    // dx = (oe·r0 + on·r1)/mpp, dy = -(oe·c0 + on·c1)/mpp: si inverte la 2x2
    const a = J.r0, b = J.r1, c = -J.c0, d = -J.c1, det = a * d - b * c;
    const oe = (d * dx - b * dy) / det, on = (-c * dx + a * dy) / det;
    return (Math.round(Math.atan2(on, oe) / (Math.PI * 2) * DIR) % DIR + DIR) % DIR;
  }

  /** (oe, on, h) in metri -> pixel della sagoma */
  _p(oe, on, h) {
    const J = this.J, k = REF * J.mpp;          // da pixel di mappa a pixel della sagoma
    return [(oe * J.r0 + on * J.r1) / J.mpp * k, (-(oe * J.c0 + on * J.c1) / J.mpp - 0.7071 * h / J.mpp) * k];
  }

  /** la sagoma di `tipo` nel colore `col`, girata di `dir` (0..DIR-1); { c, ax, ay } */
  prendi(tipo, col, dir) {
    const k = `${tipo}|${col}|${dir}`;
    let s = this.cache.get(k);
    if (!s) this.cache.set(k, (s = this._cuoci(tipo, col, dir)));
    return s;
  }

  /**
   * Dipinge la sagoma subito, senza cuocerla. Serve per i bus: ogni linea ha
   * il suo colore, e cuocere 16 direzioni per ogni linea riempirebbe la
   * memoria di sagome grandi usate una volta sola. In vista ce ne sono venti.
   */
  dipingi(ctx, tipo, col, dir, x, y, pxM) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(pxM / REF, pxM / REF);
    this._vernicia(ctx, tipo, dir, leggiColore(col));
    ctx.restore();
  }

  /** la geometria delle facce, che dipende solo dal tipo e dalla direzione */
  _facce(tipo, dir) {
    const k = `${tipo}|${dir}`;
    let g = this.geom?.get(k);
    if (g) return g;
    (this.geom ??= new Map());
    const ang = dir / DIR * Math.PI * 2;
    const fe = Math.cos(ang), fn = Math.sin(ang);       // avanti, in pianta
    const le = -fn, ln = fe;                            // sinistra
    const facce = [];
    const pt = (e, w, h) => this._p(fe * e + le * w, fn * e + ln * w, h);
    // profondita' di un punto: la sua componente lungo fwd, che vale
    // (-0,5; +0,5; -0,7071). Piu' grande = piu' lontano dalla camera.
    const prof = (e, w, h) => {
      const oe = fe * e + le * w, on = fn * e + ln * w;
      return -0.5 * oe + 0.5 * on - 0.7071 * h;
    };
    VOLUMI[tipo].forEach(([L, Wd, h0, h1, off, vetro]) => {
      const sopra = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [off + a * L / 2, b * Wd / 2]);
      facce.push({ p: sopra.map(([e, w]) => pt(e, w, h1)), tetto: true, vetro, d: prof(off, 0, h1) });
      for (let i = 0; i < 4; i++) {
        const [e1, w1] = sopra[i], [e2, w2] = sopra[(i + 1) % 4];
        // normale della faccia, in pianta: in largo se i due punti hanno lo
        // stesso scostamento laterale, in lungo altrimenti
        const nl = (w1 === w2) ? 0 : Math.sign(e1 - off), nw = (w1 === w2) ? Math.sign(w1) : 0;
        const nor = [nl * fe + nw * le, nl * fn + nw * ln];
        facce.push({ p: [pt(e1, w1, h1), pt(e2, w2, h1), pt(e2, w2, h0), pt(e1, w1, h0)], tetto: false, vetro, nor,
          d: prof((e1 + e2) / 2, (w1 + w2) / 2, (h0 + h1) / 2) });
      }
    });
    // pittore: prima le facce lontane, poi quelle vicine sopra
    facce.sort((a, b) => b.d - a.d);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const f of facce) for (const [x, y] of f.p) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const lungo = Math.max(...VOLUMI[tipo].map(([L]) => L));
    g = { facce, box: [x0, y0, x1, y1], lungo, fe, fn, le, ln };
    this.geom.set(k, g);
    return g;
  }

  /** dipinge le facce nel riferimento della sagoma (REF pixel per metro) */
  _vernicia(x, tipo, dir, base) {
    const { facce, lungo, fe, fn, le, ln } = this._facce(tipo, dir);

    // ombra a terra, dalla parte opposta al sole del disegno
    const om = this._p(-SOLE[0] * 0.45, -SOLE[1] * 0.45, 0);
    const o1 = this._p(fe * lungo / 2, fn * lungo / 2, 0), o2 = this._p(le * 0.9, ln * 0.9, 0);
    x.save(); x.translate(om[0], om[1]);
    x.beginPath();
    for (let i = 0; i <= 16; i++) {
      const t = i / 16 * Math.PI * 2;
      const px = Math.cos(t) * o1[0] + Math.sin(t) * o2[0], py = Math.cos(t) * o1[1] + Math.sin(t) * o2[1];
      i ? x.lineTo(px, py) : x.moveTo(px, py);
    }
    x.fillStyle = 'rgba(28,20,14,0.28)'; x.fill(); x.restore();

    x.lineJoin = 'round';
    x.lineWidth = Math.max(0.8, REF * 0.055);
    x.strokeStyle = rgb(scuro(base, 0.72), 0.85);
    for (const f of facce) {
      const luce = f.tetto ? 1 : Math.max(0, f.nor[0] * SOLE[0] + f.nor[1] * SOLE[1]);
      let col = f.tetto ? chiaro(base, 0.22) : luce > 0.35 ? base : scuro(base, 0.34);
      if (f.vetro > 0) col = mix(col, scuro(col, 0.6), f.tetto ? f.vetro * 0.3 : f.vetro);   // finestrini
      x.beginPath();
      f.p.forEach(([px, py], i) => (i ? x.lineTo(px, py) : x.moveTo(px, py)));
      x.closePath();
      x.fillStyle = rgb(col); x.fill(); x.stroke();
    }
  }

  _cuoci(tipo, col, dir) {
    const { box: [x0, y0, x1, y1], lungo } = this._facce(tipo, dir);
    const mg = 2 + REF * lungo * 0.25;                                 // spazio per l'ombra
    const c = document.createElement('canvas');
    c.width = Math.ceil(x1 - x0 + 2 * mg); c.height = Math.ceil(y1 - y0 + 2 * mg);
    const ax = -x0 + mg, ay = -y0 + mg;                                 // dove cade il centro a terra
    const x = c.getContext('2d');
    x.translate(ax, ay);
    this._vernicia(x, tipo, dir, leggiColore(col));
    return { c, ax, ay, w: c.width, h: c.height };
  }
}
