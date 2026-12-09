/**
 * graph.mjs — la rete stradale come grafo, dai dati del comune.
 *
 * E' la fondazione di tutto quello che si muove: bus, auto, bici, patinetes e
 * persone camminano su questi archi. Per questo si costruisce offline, una
 * volta, e il browser riceve un grafo gia' pronto: quote, pixel di mappa e
 * profondita' calcolati qui, con la stessa catena che ha disegnato la mappa.
 *
 * Fonte: geoportale di Valencia, CC BY 4.0.
 *   - "Eixos de carrer" (UrbanismoEInfraestructuras/223): 2.554 assi nel chunk.
 *     Sono le centraline dell'indirizzario, non un grafo navigabile, ma sono
 *     pulite: il 96% degli estremi combacia al centimetro. Il resto sono assi
 *     tagliati dal bordo del chunk, piu' 52 incroci a T non spezzati.
 *   - "Sentidos de circulacion" (Trafico/201): frecce puntuali, digitalizzate
 *     SUGLI assi (distanza mediana 0,0 m). L'angolo e' aritmetico, antiorario
 *     da est: misurato, per i tipi 1-8 il 97-99% e' parallelo all'asse.
 *     Il campo `tipo` non e' documentato; dedotto da strade di regime noto:
 *       0   PEDONALE. Ce l'hanno via Don Juan de Austria, pl. de la Reina,
 *           pl. de la Verge, pl. del Mercat, San Fernando, passeig de Russafa:
 *           tutte pedonalizzate. Il suo angolo infatti non segue la strada.
 *           (Prima ipotesi, sbagliata: "doppio senso". Dava 92 km carrabili su
 *           100 in Ciutat Vella, che e' impossibile.)
 *       1,4 traffico generale. Il doppio senso NON ha un tipo suo: e' una via
 *           con frecce nei due versi (G.V. Marques del Turia: 15 + 18).
 *       2,3 corsie riservate (Xativa, Germanies, pl. Ajuntament): bus e taxi.
 *       7,8 accesso limitato: vicoli del centro storico, pl. del Mercat.
 *   - Semafori (Trafico/182): 187 punti, raggruppati per incrocio (codcruce).
 *
 * Una deduzione che fa molto lavoro: il comune mette le frecce dove circolano
 * i veicoli. Un tratto senza frecce, e senza una via con frecce da cui
 * ereditarle, in Ciutat Vella e' quasi sempre pedonale o d'accesso. Li' le
 * auto non entrano; persone e bici si'.
 */

import { utm30ToWgs84, wgs84ToEcef, worldFromEcef, mapFromLatLon } from './viewer/geo.js';

const SALDATURA_M = 0.5;          // estremi piu' vicini di cosi' sono lo stesso nodo
const FRECCIA_M = 3;              // una freccia vale per l'arco entro questa distanza

export const CLS = { AUTO: 1, BICI: 2, PIEDI: 4, AUTO_RETE: 8, BUS: 16, LIMITATO: 32 };
const VIE_CARRABILI = new Set(['AVINGUDA', 'GRAN VIA', 'PASSEIG', 'CAMÍ VELL']);

export function buildGraph({ assi, sensi, semafori, frame, suolo, onStep = () => {},
  senso = 'angolo', busEsclude = false, traffico = null } = {}) {
  // ------------------------------------------------------------------
  // 1. polilinee in UTM
  // ------------------------------------------------------------------
  const linee = [];
  for (const f of assi) {
    for (const p of f.geometry?.paths ?? []) {
      if (p.length < 2) continue;
      linee.push({
        pts: p.map(([x, y]) => [x, y]),
        nome: [f.attributes.tipcalle, f.attributes.nomcalle].filter(Boolean).join(' '),
        tipo: f.attributes.tipcalle,
        codvia: f.attributes.codvia,
      });
    }
  }
  onStep(`${linee.length} polilinee`);

  // indice spaziale dei segmenti, ricostruibile
  const C = 20;
  const indiceSegmenti = () => {
    const g = new Map();
    linee.forEach((l, li) => {
      for (let i = 1; i < l.pts.length; i++) {
        const a = l.pts[i - 1], b = l.pts[i];
        for (let gx = Math.floor(Math.min(a[0], b[0]) / C); gx <= Math.floor(Math.max(a[0], b[0]) / C); gx++)
          for (let gy = Math.floor(Math.min(a[1], b[1]) / C); gy <= Math.floor(Math.max(a[1], b[1]) / C); gy++) {
            const k = gx + ',' + gy; if (!g.has(k)) g.set(k, []); g.get(k).push([li, i]);
          }
      }
    });
    return g;
  };
  const proietta = (p, a, b) => {
    const vx = b[0] - a[0], vy = b[1] - a[1], L = vx * vx + vy * vy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L)) : 0;
    return { t, d: Math.hypot(a[0] + t * vx - p[0], a[1] + t * vy - p[1]) };
  };

  // ------------------------------------------------------------------
  // 2. incroci a T: un estremo che tocca un altro asse a meta' segmento
  //    diventa un vertice anche di quell'asse
  // ------------------------------------------------------------------
  let g = indiceSegmenti();
  const inserimenti = new Map();   // li -> [{i, t, p}]
  linee.forEach((l, li) => {
    for (const p of [l.pts[0], l.pts[l.pts.length - 1]]) {
      const gx = Math.floor(p[0] / C), gy = Math.floor(p[1] / C);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
        for (const [lj, i] of g.get((gx + dx) + ',' + (gy + dy)) ?? []) {
          if (lj === li) continue;
          const a = linee[lj].pts[i - 1], b = linee[lj].pts[i];
          const { t, d } = proietta(p, a, b);
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (d < SALDATURA_M && t * L > SALDATURA_M && (1 - t) * L > SALDATURA_M) {
            if (!inserimenti.has(lj)) inserimenti.set(lj, []);
            inserimenti.get(lj).push({ i, t, p: [p[0], p[1]] });
          }
        }
    }
  });
  let nT = 0;
  for (const [lj, ins] of inserimenti) {
    const l = linee[lj];
    ins.sort((x, y) => y.i - x.i || y.t - x.t);        // dal fondo, cosi' gli indici restano validi
    const visti = new Set();
    for (const { i, p } of ins) {
      const k = `${i}:${p[0].toFixed(2)},${p[1].toFixed(2)}`;
      if (visti.has(k)) continue; visti.add(k);
      l.pts.splice(i, 0, p); nT++;
    }
  }
  onStep(`incroci a T spezzati: ${nT}`);

  // ------------------------------------------------------------------
  // 3. vertici saldati: stesso punto entro mezzo metro = stesso vertice
  // ------------------------------------------------------------------
  const vx = [], vy = [];
  const griglia = new Map();
  const vertice = (x, y) => {
    const cx = Math.floor(x / SALDATURA_M), cy = Math.floor(y / SALDATURA_M);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
      for (const v of griglia.get((cx + dx) + ',' + (cy + dy)) ?? [])
        if (Math.hypot(vx[v] - x, vy[v] - y) < SALDATURA_M) return v;
    const v = vx.length; vx.push(x); vy.push(y);
    const k = cx + ',' + cy; if (!griglia.has(k)) griglia.set(k, []); griglia.get(k).push(v);
    return v;
  };
  for (const l of linee) {
    l.v = l.pts.map(([x, y]) => vertice(x, y));
    l.v = l.v.filter((v, i) => i === 0 || v !== l.v[i - 1]);   // vertici doppi consecutivi
  }

  // un vertice e' un nodo se e' un estremo o se lo usa piu' di una linea
  const usi = new Map();
  for (const l of linee) for (const v of new Set(l.v)) usi.set(v, (usi.get(v) ?? 0) + 1);
  const eNodo = new Set();
  for (const l of linee) {
    if (l.v.length < 2) continue;
    eNodo.add(l.v[0]); eNodo.add(l.v[l.v.length - 1]);
    for (const v of l.v) if (usi.get(v) > 1) eNodo.add(v);
  }

  // ------------------------------------------------------------------
  // 4. archi: tratti di linea fra due nodi
  // ------------------------------------------------------------------
  const archi = [];
  const giaVisti = new Map();
  for (const l of linee) {
    if (l.v.length < 2) continue;
    let inizio = 0;
    for (let i = 1; i < l.v.length; i++) {
      if (!eNodo.has(l.v[i])) continue;
      const pv = l.v.slice(inizio, i + 1);
      inizio = i;
      let len = 0;
      for (let k = 1; k < pv.length; k++) len += Math.hypot(vx[pv[k]] - vx[pv[k - 1]], vy[pv[k]] - vy[pv[k - 1]]);
      if (len < 0.3) continue;
      const a = pv[0], b = pv[pv.length - 1];
      const chiave = a < b ? `${a}-${b}` : `${b}-${a}`;
      const prima = giaVisti.get(chiave);
      if (prima !== undefined && Math.abs(archi[prima].len - len) < 2) continue;  // assi sovrapposti
      giaVisti.set(chiave, archi.length);
      archi.push({ pv, a, b, len, nome: l.nome, tipo: l.tipo, codvia: l.codvia,
        voti: { av: 0, in: 0, ped: 0, lim: 0, bus: 0 }, regime: null, dir: null });
    }
  }
  onStep(`${eNodo.size} nodi, ${archi.length} archi`);

  // ------------------------------------------------------------------
  // 5. sensi di marcia dalle frecce
  // ------------------------------------------------------------------
  const ga = new Map();
  archi.forEach((e, ei) => {
    for (let k = 1; k < e.pv.length; k++) {
      const a = e.pv[k - 1], b = e.pv[k];
      for (let gx = Math.floor(Math.min(vx[a], vx[b]) / C); gx <= Math.floor(Math.max(vx[a], vx[b]) / C); gx++)
        for (let gy = Math.floor(Math.min(vy[a], vy[b]) / C); gy <= Math.floor(Math.max(vy[a], vy[b]) / C); gy++) {
          const kk = gx + ',' + gy; if (!ga.has(kk)) ga.set(kk, []); ga.get(kk).push([ei, k]);
        }
    }
  });
  let agganciate = 0;
  for (const s of sensi) {
    const p = [s.geometry.x, s.geometry.y];
    let best = null;
    const gx = Math.floor(p[0] / C), gy = Math.floor(p[1] / C);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
      for (const [ei, k] of ga.get((gx + dx) + ',' + (gy + dy)) ?? []) {
        const e = archi[ei], a = e.pv[k - 1], b = e.pv[k];
        const { d } = proietta(p, [vx[a], vy[a]], [vx[b], vy[b]]);
        if (d < FRECCIA_M && (!best || d < best.d)) best = { d, ei, a, b };
      }
    if (!best) continue;
    agganciate++;
    const e = archi[best.ei];
    const tipo = String(s.attributes.tipo);
    if (tipo === '0') { e.voti.ped++; continue; }
    if (tipo === '7' || tipo === '8') e.voti.lim++;
    else if (tipo === '2' || tipo === '3') e.voti.bus++;
    if (senso === 'tipo') { if (tipo === '1') e.voti.av++; else if (tipo === '4') e.voti.in++; continue; }
    // il senso lo portano tutte le frecce tranne lo 0: anche quelle dei
    // vicoli ad accesso limitato e delle corsie bus sono allineate all'asse
    const rotta = Math.atan2(vy[best.b] - vy[best.a], vx[best.b] - vx[best.a]) * 180 / Math.PI;
    const diff = Math.abs(((s.attributes.angulo - rotta) % 360 + 540) % 360 - 180);
    if (diff < 30) e.voti.av++; else if (diff > 150) e.voti.in++;
  }
  // il regime di un arco: vince il tipo di freccia piu' numeroso
  for (const e of archi) {
    const { av, in: ind, ped, lim, bus } = e.voti;
    const traffico = av + ind - lim - bus;     // av/in contano tutte le frecce col senso
    const max = Math.max(traffico, ped, lim, busEsclude ? bus : 0);
    if (!max && !bus) continue;
    const senso = av && ind ? 0 : av ? 1 : ind ? -1 : 0;
    if (traffico > 0 && traffico === max) { e.regime = 'auto'; e.dir = senso; }
    else if (ped && ped === max) e.regime = 'pedonale';
    else if (lim && lim === max) { e.regime = 'limitato'; e.dir = senso; }
    else { e.regime = 'bus'; e.dir = senso; }
  }
  const conta = {}; for (const e of archi) conta[e.regime ?? 'ignoto'] = (conta[e.regime ?? 'ignoto'] ?? 0) + 1;
  onStep(`frecce agganciate ${agganciate}/${sensi.length}; regime misurato: ${JSON.stringify(conta)}`);

  // ------------------------------------------------------------------
  // 6. propagazione lungo la stessa via: un tratto senza freccia eredita il
  //    senso dal tratto contiguo della stessa via, se la via prosegue senza
  //    biforcarsi
  // ------------------------------------------------------------------
  const incidenti = new Map();
  archi.forEach((e, ei) => {
    for (const n of [e.a, e.b]) { if (!incidenti.has(n)) incidenti.set(n, []); incidenti.get(n).push(ei); }
  });
  let ereditati = 0;
  for (let giro = 0; giro < 50; giro++) {
    let cambiati = 0;
    archi.forEach((e1) => {
      if (e1.regime === null) return;
      for (const n of [e1.a, e1.b]) {
        const stessaVia = incidenti.get(n).filter((j) => archi[j] !== e1 && archi[j].codvia === e1.codvia);
        if (stessaVia.length !== 1) continue;
        const e2 = archi[stessaVia[0]];
        if (e2.regime !== null) continue;
        e2.regime = e1.regime;
        if (e1.regime === 'pedonale') { /* niente senso da copiare */ }
        else if (e1.dir === 0) e2.dir = 0;
        else {
          const entra = (e1.b === n && e1.dir === 1) || (e1.a === n && e1.dir === -1);
          e2.dir = entra ? (e2.a === n ? 1 : -1) : (e2.b === n ? 1 : -1);
        }
        cambiati++;
      }
    });
    ereditati += cambiati;
    if (!cambiati) break;
  }
  const conta2 = {}; for (const e of archi) conta2[e.regime ?? 'ignoto'] = (conta2[e.regime ?? 'ignoto'] ?? 0) + 1;
  onStep(`regimi ereditati lungo la via: ${ereditati} -> ${JSON.stringify(conta2)}`);

  // ------------------------------------------------------------------
  // 7. classi d'uso
  // ------------------------------------------------------------------
  // senza frecce ne' via da cui ereditarle: in Ciutat Vella e' quasi sempre
  // un vicolo pedonale o d'accesso, salvo i grandi viali
  for (const e of archi) {
    e.cls = CLS.PIEDI | CLS.BICI;
    if (e.regime === null && VIE_CARRABILI.has(e.tipo)) { e.regime = 'auto'; e.dir = 0; }
    if (e.regime === 'auto') e.cls |= CLS.AUTO | CLS.BUS;
    // ad accesso limitato le auto entrano davvero (residenti, carico e
    // scarico): sono archi carrabili, che gli agenti evitano se possono
    if (e.regime === 'limitato') e.cls |= CLS.AUTO | CLS.LIMITATO;
    if (e.regime === 'bus') e.cls |= CLS.BUS;
    if (e.dir === null) e.dir = 0;
  }

  // ------------------------------------------------------------------
  // 7-bis. dove il comune misura il traffico, passano le auto.
  //    Alcuni grandi viali (Albereda, Oest, General Elío, i ponti) hanno nel
  //    layer dei sensi solo le frecce della corsia bus: senza questo passo
  //    risultavano vietati alle auto. Il layer "Estado del tráfico" e' la
  //    prova contraria, e dice anche il verso: i tratti sono disegnati nel
  //    verso di marcia (verificato sulle coppie andata/ritorno, coseno -1).
  //    Un verso solo misurato -> senso unico; i due versi -> doppio senso.
  //    Non tocca gli archi con frecce pedonali, ne' quelli gia' carrabili:
  //    le frecce, dove ci sono, restano la fonte migliore.
  // ------------------------------------------------------------------
  if (traffico) {
    const pezzi = [];          // [ax, ay, bx, by] in UTM, nel verso di marcia
    for (const f of traffico) {
      if ((f.attributes?.estado ?? 0) >= 5) continue;      // sotterranei: non si vedono
      for (const p of f.geometry?.paths ?? []) for (let i = 1; i < p.length; i++) pezzi.push([p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]]);
    }
    let promossi = 0, kmPromossi = 0;
    for (const e of archi) {
      if (e.regime === 'pedonale' || e.regime === 'auto' || e.regime === 'limitato') continue;
      // campioni ogni ~8 m lungo l'arco, con la direzione locale a->b
      const camp = [];
      for (let k = 1; k < e.pv.length; k++) {
        const ax = vx[e.pv[k - 1]], ay = vy[e.pv[k - 1]], bx = vx[e.pv[k]], by = vy[e.pv[k]];
        const L = Math.hypot(bx - ax, by - ay); if (L < 0.5) continue;
        const n = Math.max(1, Math.round(L / 8));
        for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; camp.push([ax + (bx - ax) * t, ay + (by - ay) * t, (bx - ax) / L, (by - ay) / L]); }
      }
      if (!camp.length) continue;
      let avanti = 0, indietro = 0;
      for (const [x, y, tx, ty] of camp) {
        let dMin = 12, segno = 0;
        for (const [ax, ay, bx, by] of pezzi) {
          const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
          const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
          const d = Math.hypot(x - ax - u * dx, y - ay - u * dy);
          if (d >= dMin) continue;
          const cos = (tx * dx + ty * dy) / Math.sqrt(L2);
          if (Math.abs(cos) < 0.8) continue;
          dMin = d; segno = cos > 0 ? 1 : -1;
        }
        if (segno > 0) avanti++; else if (segno < 0) indietro++;
      }
      if (avanti + indietro < camp.length / 2) continue;
      // un verso conta se copre almeno un quarto dei campioni: evita che un
      // tratto dell'altra carreggiata, a pochi metri, inventi un doppio senso
      const fw = avanti >= camp.length / 4, bw = indietro >= camp.length / 4;
      e.dir = fw && bw ? 0 : fw ? 1 : -1;
      e.regime = 'auto';
      e.cls |= CLS.AUTO | CLS.BUS;
      e.daTraffico = true;
      promossi++; kmPromossi += e.len;
    }
    onStep(`archi resi carrabili dal layer del traffico: ${promossi} (${(kmPromossi / 1000).toFixed(1)} km)`);
  }

  // ------------------------------------------------------------------
  // 8. quote e pixel di mappa, con la stessa catena della mappa
  // ------------------------------------------------------------------
  const usati = new Set(); for (const e of archi) for (const v of e.pv) usati.add(v);
  const px = new Float32Array(vx.length), py = new Float32Array(vx.length);
  const pz = new Float32Array(vx.length), pd = new Float32Array(vx.length);
  const pe = new Float32Array(vx.length), pn = new Float32Array(vx.length);   // pianta, metri nel frame locale
  let senzaSuolo = 0;
  for (const v of usati) {
    const { lat, lon } = utm30ToWgs84(vx[v], vy[v]);
    const w = worldFromEcef(frame, wgs84ToEcef(lat, lon, 0));
    let z = suolo(w[0], w[1]);
    if (z === null) { z = 62; senzaSuolo++; }
    const q = mapFromLatLon(frame, lat, lon, z);
    px[v] = q.x; py[v] = q.y; pz[v] = z; pd[v] = q.depth; pe[v] = w[0]; pn[v] = w[1];
  }
  onStep(`vertici quotati ${usati.size}, fuori dalla griglia del suolo ${senzaSuolo}`);

  // ------------------------------------------------------------------
  // 8-bis. la rete delle auto deve essere percorribile in tondo, cosi' un'auto
  //    non resta mai intrappolata. Due cose la rendono tale nella realta' e
  //    vanno modellate, altrimenti il calcolo dice il falso:
  //    - IL BORDO. Il chunk e' un ritaglio di 2 km di una citta' piena di sensi
  //      unici: una via che entra nel ritaglio da fuori non si raggiunge da
  //      dentro. Misurato: senza bordo aperto solo il 42% della rete risulta
  //      percorribile. I nodi di bordo si collegano a un nodo virtuale, "il
  //      resto di Valencia": li' le auto entrano ed escono.
  //    - I VICOLI CIECHI. In fondo a un vicolo si fa inversione.
  // ------------------------------------------------------------------
  const ESTERNO = -1;
  const MARGINE_PX = 400;                               // 40 m oltre il bordo del disegno
  const fuori = (v) => px[v] < MARGINE_PX || py[v] < MARGINE_PX || px[v] > frame.W - MARGINE_PX || py[v] > frame.H - MARGINE_PX;
  const succ = new Map();
  const arco = (da, a) => { if (!succ.has(da)) succ.set(da, []); succ.get(da).push(a); };
  const gradoAuto = new Map();
  for (const e of archi) {
    if (!(e.cls & CLS.AUTO)) continue;
    if (e.dir >= 0) arco(e.a, e.b);
    if (e.dir <= 0) arco(e.b, e.a);
    for (const n of [e.a, e.b]) gradoAuto.set(n, (gradoAuto.get(n) ?? 0) + 1);
  }
  let bordo = 0, ciechi = 0;
  const nodiBordo = new Set();
  for (const [n, k] of gradoAuto) {
    if (fuori(n) && k <= 2) { arco(n, ESTERNO); arco(ESTERNO, n); nodiBordo.add(n); bordo++; }
    else if (k === 1) ciechi++;                          // l'inversione la fa l'agente: qui serve solo a contare
  }
  // un vicolo cieco e' percorribile avanti e indietro: per la connettivita'
  // equivale a un doppio senso sul suo ultimo tratto
  for (const e of archi) {
    if (!(e.cls & CLS.AUTO) || e.dir === 0) continue;
    if (gradoAuto.get(e.a) === 1 && !nodiBordo.has(e.a)) arco(e.a, e.b), arco(e.b, e.a);
    if (gradoAuto.get(e.b) === 1 && !nodiBordo.has(e.b)) arco(e.a, e.b), arco(e.b, e.a);
  }
  const comp = sccTarjan(succ);
  const principale = comp.get(ESTERNO);
  let inRete = 0, kmAuto = 0, kmRete = 0, auto = 0;
  for (const e of archi) {
    if (!(e.cls & CLS.AUTO)) continue;
    auto++; kmAuto += e.len;
    if (comp.get(e.a) === principale && comp.get(e.b) === principale) { e.cls |= CLS.AUTO_RETE; inRete++; kmRete += e.len; }
  }
  onStep(`bordo aperto su ${bordo} nodi, ${ciechi} vicoli ciechi; rete percorribile in tondo ${(kmRete / 1000).toFixed(1)}/${(kmAuto / 1000).toFixed(1)} km = ${(100 * kmRete / kmAuto).toFixed(0)}%`);
  const ingressi = [...nodiBordo].filter((n) => (succ.get(n) ?? []).some((m) => m !== ESTERNO));
  const uscite = [...nodiBordo].filter((n) => [...succ.entries()].some(([da, l]) => da !== ESTERNO && l.includes(n)));

  // si tengono gli archi che toccano la mappa
  const dentro = (v) => px[v] >= -200 && py[v] >= -200 && px[v] <= frame.W + 200 && py[v] <= frame.H + 200;
  const tenuti = archi.filter((e) => e.pv.some(dentro));
  onStep(`archi dentro la mappa: ${tenuti.length}/${archi.length}`);

  // ------------------------------------------------------------------
  // 9. semafori: ognuno al nodo-incrocio piu' vicino
  // ------------------------------------------------------------------
  const nodiIncrocio = [...incidenti.entries()].filter(([, l]) => l.length >= 3).map(([n]) => n);
  const luci = [];
  let agganciati = 0;
  for (const s of semafori) {
    const p = [s.geometry.x, s.geometry.y];
    let best = null, bd = 25;
    for (const n of nodiIncrocio) { const d = Math.hypot(vx[n] - p[0], vy[n] - p[1]); if (d < bd) { bd = d; best = n; } }
    if (best === null) continue;
    agganciati++;
    luci.push({ nodo: best, cruce: s.attributes.codcruce, desc: s.attributes.descripcion });
  }
  onStep(`semafori agganciati a un incrocio: ${agganciati}/${semafori.length}`);

  return { vx, vy, px, py, pz, pd, pe, pn, archi: tenuti, luci, ingressi, uscite };
}

/** Componenti fortemente connesse, Tarjan iterativo (il ricorsivo sfonda lo stack). */
function sccTarjan(succ) {
  const indice = new Map(), basso = new Map(), sulloStack = new Set(), stack = [], comp = new Map();
  let i = 0, c = 0;
  const nodi = new Set(succ.keys()); for (const l of succ.values()) for (const n of l) nodi.add(n);
  for (const r of nodi) {
    if (indice.has(r)) continue;
    const lavoro = [[r, 0]];
    while (lavoro.length) {
      const top = lavoro[lavoro.length - 1];
      const [v, k] = top;
      if (k === 0) { indice.set(v, i); basso.set(v, i); i++; stack.push(v); sulloStack.add(v); }
      const vicini = succ.get(v) ?? [];
      if (k < vicini.length) {
        top[1]++;
        const w = vicini[k];
        if (!indice.has(w)) lavoro.push([w, 0]);
        else if (sulloStack.has(w)) basso.set(v, Math.min(basso.get(v), indice.get(w)));
        continue;
      }
      if (basso.get(v) === indice.get(v)) {
        let w; do { w = stack.pop(); sulloStack.delete(w); comp.set(w, c); } while (w !== v);
        c++;
      }
      lavoro.pop();
      if (lavoro.length) { const u = lavoro[lavoro.length - 1][0]; basso.set(u, Math.min(basso.get(u), basso.get(v))); }
    }
  }
  return comp;
}

/**
 * Il grafo nella forma che legge il browser. I vertici si rinumerano da zero
 * tenendo solo quelli usati; per ogni arco i punti e la lunghezza cumulata in
 * METRI veri (non in pixel: la vista obliqua schiaccia il nord-sud, e un'auto
 * deve andare a 30 km/h sul terreno, non sullo schermo).
 */
export function packGraph(gr, frame) {
  const mappa = new Map();
  const V = { x: [], y: [], z: [], d: [], e: [], n: [] };
  const id = (v) => {
    if (mappa.has(v)) return mappa.get(v);
    const n = V.x.length; mappa.set(v, n);
    V.x.push(+gr.px[v].toFixed(1)); V.y.push(+gr.py[v].toFixed(1));
    V.z.push(+gr.pz[v].toFixed(2)); V.d.push(+gr.pd[v].toFixed(2));
    V.e.push(+gr.pe[v].toFixed(2)); V.n.push(+gr.pn[v].toFixed(2));
    return n;
  };
  const nomi = [], idNome = new Map();
  const E = { a: [], b: [], dir: [], cls: [], len: [], nome: [], p0: [], pn: [] };
  const punti = [], cum = [];
  for (const e of gr.archi) {
    if (!idNome.has(e.nome)) { idNome.set(e.nome, nomi.length); nomi.push(e.nome); }
    E.a.push(id(e.a)); E.b.push(id(e.b));
    E.dir.push((e.cls & CLS.AUTO) ? e.dir : 0); E.cls.push(e.cls); E.len.push(+e.len.toFixed(2));
    E.nome.push(idNome.get(e.nome));
    E.p0.push(punti.length); E.pn.push(e.pv.length);
    let s = 0;
    e.pv.forEach((v, k) => {
      if (k) s += Math.hypot(gr.vx[v] - gr.vx[e.pv[k - 1]], gr.vy[v] - gr.vy[e.pv[k - 1]]);
      punti.push(id(v)); cum.push(+s.toFixed(2));
    });
  }
  const luci = gr.luci.filter((l) => mappa.has(l.nodo)).map((l) => ({ v: mappa.get(l.nodo), cruce: l.cruce, desc: l.desc }));
  return {
    versione: 1,
    fonte: 'Ajuntament de València, geoportal (CC BY 4.0): Eixos de carrer, Sentidos de circulación, Semáforos',
    classi: CLS,
    W: frame.W, H: frame.H,
    vertici: V, archi: E, punti, cum, nomi, luci,
  };
}
