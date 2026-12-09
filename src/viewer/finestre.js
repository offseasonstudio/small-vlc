/**
 * finestre.js — le finestre accese di notte.
 *
 * La mappa e' un'immagine dipinta: non sappiamo dove siano le finestre vere.
 * Ma sappiamo dove sono i MURI, e basta.
 *
 * Nella proiezione obliqua ortografica che ha disegnato la mappa, un punto del
 * mondo e' u·right + v·camUp + d·fwd. Con camera a 45 gradi, camUp e fwd hanno
 * componente verticale +0,7071 e -0,7071, quindi z = 0,7071·(v - d). Da qui:
 *   - su una superficie ORIZZONTALE (tetto, asfalto) z e' costante, quindi
 *     scendendo di una riga sullo schermo la profondita' DIMINUISCE;
 *   - su una superficie VERTICALE (facciata) la posizione in pianta e'
 *     costante, cioe' v + d e' costante, e la profondita' AUMENTA.
 * Il segno del gradiente separa i due casi. Verificato sulla griglia vera: il
 * valore piu' frequente e' esattamente -1,2 m (il passo della griglia) sui
 * tetti e +1,2 m sui muri.
 *
 * Le finestre sono messe a caso, come chiesto, ma non sparse a caso: la
 * posizione viene quantizzata a 3 m in pianta e a 3,2 m in altezza, cosi' le
 * luci si allineano in file per piano e l'edificio si legge come un edificio.
 * Quali siano accese lo decide un hash della posizione: stabile tra una sera e
 * l'altra, come le abitudini di chi ci abita.
 */

const S = 0.7071067811865475;
const PASSO_PIANTA = 3;        // metri: larghezza tipica di una campata
const PASSO_PIANO = 3.2;       // metri: altezza di un piano
const H_MIN = 4, H_MAX = 60;   // dal primo piano in su; sopra i 60 m non c'e' niente qui
// Quota di finestre accese nelle ore di punta. Tenuta bassa apposta: a 0,42
// il quartiere sembrava un albero di Natale, perche' in una vista a 45 gradi
// si vedono TUTTE le facciate rivolte verso di noi, e in Ciutat Vella sono
// 188.000 campate.
const ACCESE = 0.15;
const DINAMICHE = 1 / 25;      // quante si accendono e si spengono mentre guardi

const hash = (a, b, c) => {
  let h = (a * 374761393 + b * 668265263 + c * 2246822519) >>> 0;
  h = (h ^ (h >>> 13)) * 1274126177 >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
};

/**
 * @param suolo   (est, nord) -> quota del terreno, o null
 * @param dmeta   l'intestazione di depth.json
 * @param depth   la griglia di depth.bin
 * @returns {x, y, d, calore, dinamica} in pixel di mappa
 */
export function trovaFinestre({ frame, dmeta, depth, suolo }) {
  const { cols, rows, stepPx, baseM, unitsPerMeter } = dmeta;
  const { uMin, vMax, mpp } = frame;
  const dep = (gx, gy) => { const v = depth[gy * cols + gx]; return v ? v / unitsPerMeter + baseM : null; };
  const viste = new Map();
  for (let gy = 0; gy < rows - 1; gy++) {
    const v = vMax - gy * stepPx * mpp;
    for (let gx = 0; gx < cols; gx++) {
      const d = dep(gx, gy); if (d === null) continue;
      const d2 = dep(gx, gy + 1); if (d2 === null) continue;
      if (d2 - d < stepPx * mpp * 0.5) continue;              // non e' un muro ma un tetto o la strada
      const u = uMin + gx * stepPx * mpp;
      const e = S * u - 0.5 * v - 0.5 * d, n = S * u + 0.5 * v + 0.5 * d, z = S * (v - d);
      const terra = suolo(e, n); if (terra === null) continue;
      const alt = z - terra;
      if (alt < H_MIN || alt > H_MAX) continue;
      // una finestra per campata e per piano: piu' celle della griglia cadono
      // sulla stessa finestra, e devono accendersi insieme
      const qe = Math.floor(e / PASSO_PIANTA), qn = Math.floor(n / PASSO_PIANTA), qz = Math.floor(alt / PASSO_PIANO);
      const k = `${qe},${qn},${qz}`;
      let f = viste.get(k);
      if (!f) viste.set(k, (f = { x: 0, y: 0, d: 0, n: 0, h: hash(qe + 4096, qn + 4096, qz) }));
      f.x += gx * stepPx; f.y += gy * stepPx; f.d += d; f.n++;
    }
  }
  const x = [], y = [], dd = [], calore = [], dinamica = [];
  for (const f of viste.values()) {
    const r = (f.h & 0xffff) / 0xffff;
    if (r > ACCESE) continue;
    x.push(f.x / f.n); y.push(f.y / f.n); dd.push(f.d / f.n);
    calore.push((f.h >>> 16) & 3);                            // quattro tinte: dal bianco freddo all'arancio
    dinamica.push(r < ACCESE * DINAMICHE ? 1 : 0);
  }
  return { x: Float32Array.from(x), y: Float32Array.from(y), d: Float32Array.from(dd),
    calore: Uint8Array.from(calore), dinamica: Uint8Array.from(dinamica), campate: viste.size };
}
