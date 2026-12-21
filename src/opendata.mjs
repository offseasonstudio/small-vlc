/**
 * opendata.mjs — la base 3D dai dati pubblici (Fase 1-bis), al posto dei
 * Photorealistic 3D Tiles di Google.
 *
 * Tre sorgenti, tutte gratuite e con derivati permessi:
 *   - Catasto, WFS INSPIRE degli edifici: l'impronta di ogni corpo di fabbrica
 *     (BuildingPart) e il suo numero di piani fuori terra.
 *   - IGN, WCS INSPIRE del modello digitale del terreno: quote ortometriche
 *     su griglia di 5 m, in metri interi.
 *   - IGN, WMS dell'ortofoto PNOA: strade, piazze e tetti come li vede l'aereo.
 *
 * Il prodotto e' una scena che la pagina di render (page/scene.mjs) costruisce
 * in three.js nello stesso frame locale dei 3D Tiles: x=est, y=nord, z=su, in
 * metri, con l'origine sull'ancora. Tutta la catena a valle (Gemini,
 * cucitura, viewer) resta quella di prima.
 *
 * Quello che i dati NON dicono, e qui si stima:
 *   - l'altezza vera degli edifici: piani x ALTEZZA_PIANO, piu' un coronamento.
 *     Campanili e cupole escono bassi: il Catasto conta i piani, non i metri.
 *   - la quota ellissoidica: l'MDT e' sul geoide, il frame sull'ellissoide.
 *     Si somma l'ondulazione del geoide, tarata contro il suolo di Google.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { utm30ToWgs84, wgs84ToUtm30 } from './viewer/geo.js';
import { wgs84ToEcef, worldFromEcef, ecefFromWorld, ecefToWgs84, planeFromMap } from './geo.mjs';

const UA = { 'User-Agent': 'small-vlc/0.1 (mappa illustrata)' };

export const ALTEZZA_PIANO = 3.3;   // m: i palazzi di Ciutat Vella hanno piani alti
export const CORONAMENTO = 0.9;     // m: parapetto o cornicione sopra l'ultimo piano
export const GEOIDE_N = 49.6;       // m: ondulazione del geoide a Valencia (EGM08), da tarare

// ---------------------------------------------------------------------------
// l'area a terra che una serie di tile inquadra
// ---------------------------------------------------------------------------

/**
 * Per ogni angolo del rettangolo di mappa di ogni tile, il raggio della camera
 * incontra il suolo a quote diverse secondo cosa c'e': si prende l'intervallo
 * zLo..zHi (quote del frame) e si tiene tutto. Torna il bbox UTM, con margine.
 */
export function bboxUtmDeiTile(frame, tiles, { zLo = 40, zHi = 160, margine = 40 } = {}) {
  const { fwd, right, camUp } = frame.camera;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const t of tiles) {
    const r = t.rect;
    for (const [px, py] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
      const { u, v } = planeFromMap(frame, { x: px, y: py });
      for (const z of [zLo, zHi]) {
        const z0 = u * right[2] + v * camUp[2];
        const tt = (z - z0) / fwd[2];
        const w = [0, 1, 2].map((k) => u * right[k] + v * camUp[k] + tt * fwd[k]);
        const g = ecefToWgs84(ecefFromWorld(frame, w));
        const { easting, northing } = wgs84ToUtm30(g.lat, g.lon);
        x0 = Math.min(x0, easting); x1 = Math.max(x1, easting);
        y0 = Math.min(y0, northing); y1 = Math.max(y1, northing);
      }
    }
  }
  return [x0 - margine, y0 - margine, x1 + margine, y1 + margine].map((v) => Math.round(v));
}

/** bbox UTM di un rettangolo in pianta del frame (est, nord in metri) */
export function bboxUtmDaPianta(frame, [e0, e1], [n0, n1], margine = 20) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const e of [e0, e1]) for (const n of [n0, n1]) {
    const g = ecefToWgs84(ecefFromWorld(frame, [e, n, 60]));
    const { easting, northing } = wgs84ToUtm30(g.lat, g.lon);
    x0 = Math.min(x0, easting); x1 = Math.max(x1, easting); y0 = Math.min(y0, northing); y1 = Math.max(y1, northing);
  }
  return [x0 - margine, y0 - margine, x1 + margine, y1 + margine].map(Math.round);
}

/** UTM + quota ellissoidica -> mondo (metri nel frame locale) */
export function mondoDaUtm(frame, e, n, h) {
  const g = utm30ToWgs84(e, n);
  return worldFromEcef(frame, wgs84ToEcef(g.lat, g.lon, h));
}

// ---------------------------------------------------------------------------
// download, a celle: i servizi hanno limiti di area e di pixel
// ---------------------------------------------------------------------------

function celle([x0, y0, x1, y1], lato) {
  // allineate a multipli del lato: blocchi diversi chiedono le stesse celle
  x0 = Math.floor(x0 / lato) * lato; y0 = Math.floor(y0 / lato) * lato;
  const out = [];
  for (let y = y0; y < y1; y += lato)
    for (let x = x0; x < x1; x += lato)
      out.push([x, y, x + lato, y + lato]);
  return out;
}

async function scarica(url, { tentativi = 4 } = {}) {
  let errore;
  for (let i = 0; i < tentativi; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { errore = e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
  throw new Error(`${url.split('?')[0]}: ${errore.message}`);
}

async function inCache(file, crea) {
  try { return await fs.readFile(file); } catch {}
  const buf = await crea();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, buf);
  return buf;
}

// --- Catasto ---------------------------------------------------------------

/** Tutti i BuildingPart che toccano il bbox, senza doppioni fra celle. */
export async function edificiCatasto(bbox, cacheDir, onPasso = () => {}) {
  const parti = new Map();
  const cc = celle(bbox, 500);
  for (const [i, c] of cc.entries()) {
    const url = 'http://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx?service=WFS&version=2.0.0&request=GetFeature'
      + `&typenames=BU:BuildingPart&srsname=EPSG::25830&bbox=${c.join(',')}`;
    const buf = await inCache(path.join(cacheDir, 'catasto', `${c.join('_')}.gml`), () => scarica(url));
    const gml = buf.toString('latin1');
    if (/ExceptionReport/.test(gml.slice(0, 600))) throw new Error(`Catasto: ${gml.slice(0, 400)}`);
    for (const p of leggiParti(gml)) parti.set(p.id, p);
    onPasso(`catasto ${i + 1}/${cc.length}: ${parti.size} corpi di fabbrica`);
  }
  return [...parti.values()];
}

function leggiParti(gml) {
  const out = [];
  const blocchi = gml.split('<bu-ext2d:BuildingPart ').slice(1);
  for (const b of blocchi) {
    const id = /<base:localId>([^<]+)</.exec(b)?.[1];
    const piani = Number(/numberOfFloorsAboveGround>(\d+)</.exec(b)?.[1] ?? 0);
    const anelli = [];
    // esterno e buchi, nell'ordine in cui compaiono: il primo e' l'esterno
    const re = /<gml:(exterior|interior)>[\s\S]*?<gml:posList[^>]*>([^<]+)<\/gml:posList>/g;
    let m;
    while ((m = re.exec(b))) {
      const v = m[2].trim().split(/\s+/).map(Number);
      const anello = [];
      for (let i = 0; i + 1 < v.length; i += 2) anello.push([v[i], v[i + 1]]);
      // l'ultimo punto ripete il primo
      if (anello.length > 1) {
        const [a, z] = [anello[0], anello[anello.length - 1]];
        if (a[0] === z[0] && a[1] === z[1]) anello.pop();
      }
      if (anello.length >= 3) anelli.push({ tipo: m[1], punti: anello });
    }
    if (!id || !anelli.length || anelli[0].tipo !== 'exterior') continue;
    out.push({ id, piani, esterno: anelli[0].punti, buchi: anelli.slice(1).filter((a) => a.tipo === 'interior').map((a) => a.punti) });
  }
  return out;
}

// --- MDT -------------------------------------------------------------------

/** TIFF non compresso, una banda Int16: quello che il WCS dell'IGN restituisce */
function leggiTiffInt16(buf) {
  const le = buf.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const ifd = u32(4), n = u16(ifd);
  const tag = {};
  for (let i = 0; i < n; i++) {
    const o = ifd + 2 + i * 12, t = u16(o), tipo = u16(o + 2), cnt = u32(o + 4);
    tag[t] = { tipo, cnt, val: tipo === 3 && cnt === 1 ? u16(o + 8) : u32(o + 8) };
  }
  const W = tag[256].val, H = tag[257].val;
  if (tag[259] && tag[259].val !== 1) throw new Error('MDT: TIFF compresso, non previsto');
  if (tag[258].val !== 16) throw new Error(`MDT: ${tag[258].val} bit per campione, previsti 16`);
  const strips = tag[273], out = new Float32Array(W * H);
  // un solo strip o piu': gli offset sono in un array se cnt > 1
  const offs = strips.cnt === 1 ? [strips.val] : Array.from({ length: strips.cnt }, (_, i) => u32(strips.val + 4 * i));
  const conts = tag[279].cnt === 1 ? [tag[279].val] : Array.from({ length: tag[279].cnt }, (_, i) => u32(tag[279].val + 4 * i));
  let k = 0;
  for (let s = 0; s < offs.length; s++)
    for (let o = offs[s]; o < offs[s] + conts[s] && k < out.length; o += 2)
      out[k++] = le ? buf.readInt16LE(o) : buf.readInt16BE(o);
  return { W, H, z: out };
}

/**
 * Il terreno su una griglia di 5 m: quote ortometriche. I metri interi fanno
 * gradini di un metro, che sotto la luce radente sembrerebbero terrazze:
 * si levigano con due passate di media 5x5.
 */
export async function terrenoMdt(bbox, cacheDir) {
  const PASSO = 5;
  const [x0, y0] = [Math.floor(bbox[0] / PASSO) * PASSO, Math.floor(bbox[1] / PASSO) * PASSO];
  const [x1, y1] = [Math.ceil(bbox[2] / PASSO) * PASSO, Math.ceil(bbox[3] / PASSO) * PASSO];
  const url = 'https://servicios.idee.es/wcs-inspire/mdt?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage'
    + `&COVERAGEID=Elevacion25830_5&SUBSET=x(${x0},${x1})&SUBSET=y(${y0},${y1})&FORMAT=image/tiff`;
  const buf = await inCache(path.join(cacheDir, 'mdt', `${x0}_${y0}_${x1}_${y1}.tif`), () => scarica(url));
  let { W, H, z } = leggiTiffInt16(buf);
  for (let passata = 0; passata < 2; passata++) {
    const o = new Float32Array(z.length);
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      let s = 0, n = 0;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= H || cc >= W) continue;
        s += z[rr * W + cc]; n++;
      }
      o[r * W + c] = s / n;
    }
    z = o;
  }
  // riga 0 = nord (come ogni immagine)
  const cella = (x1 - x0) / W;
  const quota = (e, n) => {
    const fc = Math.min(W - 1.001, Math.max(0, (e - x0) / cella - 0.5));
    const fr = Math.min(H - 1.001, Math.max(0, (y1 - n) / cella - 0.5));
    const c = Math.floor(fc), r = Math.floor(fr), a = fc - c, b = fr - r;
    const q = (rr, cc) => z[rr * W + cc];
    return q(r, c) * (1 - a) * (1 - b) + q(r, c + 1) * a * (1 - b) + q(r + 1, c) * (1 - a) * b + q(r + 1, c + 1) * a * b;
  };
  return { x0, y0, x1, y1, W, H, cella, quota };
}

// --- ortofoto --------------------------------------------------------------

/**
 * L'ortofoto PNOA sul bbox, a `mpp` metri per pixel, cucita da celle di
 * 2048 px (il WMS dell'IGN non da' immagini piu' grandi).
 */
export async function ortofoto(bbox, cacheDir, { mpp = 0.25, onPasso = () => {} } = {}) {
  const lato = 2048 * mpp;
  const cc = celle(bbox, lato);
  // tela sulle celle intere, poi ritaglio al bbox
  const X0 = Math.min(...cc.map((c) => c[0])), Y1 = Math.max(...cc.map((c) => c[3]));
  const X1 = Math.max(...cc.map((c) => c[2])), Y0 = Math.min(...cc.map((c) => c[1]));
  const pezzi = [];
  for (const [i, c] of cc.entries()) {
    const url = 'https://www.ign.es/wms-inspire/pnoa-ma?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0'
      + `&LAYERS=OI.OrthoimageCoverage&STYLES=&CRS=EPSG:25830&BBOX=${c.join(',')}&WIDTH=2048&HEIGHT=2048&FORMAT=image/jpeg`;
    const buf = await inCache(path.join(cacheDir, 'pnoa', `${mpp}_${c.join('_')}.jpg`), () => scarica(url));
    pezzi.push({ input: buf, left: Math.round((c[0] - X0) / mpp), top: Math.round((Y1 - c[3]) / mpp) });
    onPasso(`ortofoto ${i + 1}/${cc.length}`);
  }
  const tela = await sharp({ create: { width: Math.round((X1 - X0) / mpp), height: Math.round((Y1 - Y0) / mpp), channels: 3,
    background: { r: 120, g: 110, b: 100 } }, limitInputPixels: false }).composite(pezzi).raw().toBuffer({ resolveWithObject: true });
  const left = Math.round((bbox[0] - X0) / mpp), top = Math.round((Y1 - bbox[3]) / mpp);
  const W = Math.round((bbox[2] - bbox[0]) / mpp), H = Math.round((bbox[3] - bbox[1]) / mpp);
  const img = await sharp(tela.data, { raw: tela.info, limitInputPixels: false })
    .extract({ left, top, width: W, height: H }).jpeg({ quality: 92 }).toBuffer();
  return { img, W, H, bbox: [bbox[0], bbox[3] - H * mpp, bbox[0] + W * mpp, bbox[3]], mpp };
}

// ---------------------------------------------------------------------------
// la scena
// ---------------------------------------------------------------------------

/**
 * Costruisce la scena nel frame locale.
 *   suolo:    griglia di vertici (mondo) e uv sull'ortofoto
 *   edifici:  per ciascuno l'anello esterno e i buchi in pianta (mondo x,y),
 *             la quota della base e della cima (mondo z), le uv dei vertici
 * La triangolazione dei tetti la fa la pagina, con ShapeUtils di three.
 */
export function costruisciScena(frame, { bbox, terreno, parti, orto, geoideN = GEOIDE_N, passoSuolo = 5 }) {
  const [x0, y0, x1, y1] = bbox;
  const uv = (e, n) => [(e - orto.bbox[0]) / (orto.bbox[2] - orto.bbox[0]), (n - orto.bbox[1]) / (orto.bbox[3] - orto.bbox[1])];
  const quotaEll = (e, n) => terreno.quota(e, n) + geoideN;

  // suolo
  const nx = Math.floor((x1 - x0) / passoSuolo) + 1, ny = Math.floor((y1 - y0) / passoSuolo) + 1;
  const pos = new Array(nx * ny * 3), uvs = new Array(nx * ny * 2);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const e = x0 + i * passoSuolo, n = y0 + j * passoSuolo;
    const w = mondoDaUtm(frame, e, n, quotaEll(e, n));
    const k = j * nx + i;
    pos[3 * k] = +w[0].toFixed(3); pos[3 * k + 1] = +w[1].toFixed(3); pos[3 * k + 2] = +w[2].toFixed(3);
    const [u, v] = uv(e, n); uvs[2 * k] = +u.toFixed(6); uvs[2 * k + 1] = +v.toFixed(6);
  }

  // edifici
  const edifici = [];
  let saltati = 0;
  for (const p of parti) {
    if (p.piani < 1) { saltati++; continue; }
    const tutti = [p.esterno, ...p.buchi].flat();
    if (!tutti.some(([e, n]) => e >= x0 && e <= x1 && n >= y0 && n <= y1)) continue;
    let zMin = Infinity;
    for (const [e, n] of tutti) zMin = Math.min(zMin, quotaEll(e, n));
    const hBase = zMin - 0.5;                                  // affonda mezzo metro: niente fessure
    const hCima = zMin + Math.max(p.piani * ALTEZZA_PIANO + CORONAMENTO, p.minimo ?? 0);
    const anello = (pts) => pts.map(([e, n]) => {
      const wb = mondoDaUtm(frame, e, n, hBase), wc = mondoDaUtm(frame, e, n, hCima);
      const [u, v] = uv(e, n);
      return [+wb[0].toFixed(3), +wb[1].toFixed(3), +wb[2].toFixed(3), +wc[2].toFixed(3), +u.toFixed(6), +v.toFixed(6)];
    });
    edifici.push({ id: p.id, piani: p.piani, chiesa: !!p.minimo, esterno: anello(p.esterno), buchi: p.buchi.map(anello) });
  }
  return { suolo: { nx, ny, pos, uv: uvs }, edifici, saltati, altezzaPiano: ALTEZZA_PIANO };
}

// ---------------------------------------------------------------------------
// OpenStreetMap: i volumi che il Catasto non sa descrivere
// ---------------------------------------------------------------------------

/**
 * Il Catasto conta i piani: la Cattedrale e' un corpo unico di 5.294 m2 "a un
 * piano", il Micalet non esiste come oggetto. OSM a Valencia ha un modello 3D
 * del centro fatto a mano: parti con altezza in metri, quota di partenza e
 * forma del tetto. Se ne prendono due cose (licenza ODbL, va attribuito):
 *   - volumi: le parti con `height` esplicita, cioe' torri, cupole, cimborri;
 *   - chiese: i contorni di chiese e cattedrali, per alzarne la navata.
 */
export async function osmMonumenti(bboxUtm, cacheDir) {
  const g0 = utm30ToWgs84(bboxUtm[0], bboxUtm[1]), g1 = utm30ToWgs84(bboxUtm[2], bboxUtm[3]);
  const bb = [g0.lat, g0.lon, g1.lat, g1.lon].map((v) => v.toFixed(5)).join(',');
  const q = `[out:json][timeout:90];(
    way["building:part"]["height"](${bb});
    way["building"]["height"](${bb});
    way["man_made"~"^(tower|bell_tower)$"]["height"](${bb});
    way["building"~"^(church|cathedral|chapel|basilica)$"](${bb});
    relation["building"~"^(church|cathedral|chapel|basilica)$"](${bb});
  );out geom tags;`;
  const buf = await inCache(path.join(cacheDir, 'osm', `${bboxUtm.join('_')}.json`), async () => {
    // Overpass e' gratuito e quindi spesso affollato: 429 e 504 sono normali,
    // si riprova su piu' server con attese crescenti
    const motivi = [];
    for (let giro = 0; giro < 3; giro++) {
      for (const srv of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
        try {
          const r = await fetch(srv, { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(120000) });
          const t = await r.text();
          if (r.ok && t.trim()[0] === '{') return Buffer.from(t);
          motivi.push(`${new URL(srv).host} ${r.status}`);
        } catch (e) { motivi.push(`${new URL(srv).host} ${e.name}`); }
      }
      await new Promise((r) => setTimeout(r, 20000 * (giro + 1)));
    }
    throw new Error(`Overpass non risponde: ${motivi.join(', ')}`);
  });
  const j = JSON.parse(buf.toString());
  const utm = (g) => { const u = wgs84ToUtm30(g.lat, g.lon); return [u.easting, u.northing]; };
  const anello = (geom) => {
    const P = geom.map(utm);
    if (P.length > 1 && P[0][0] === P.at(-1)[0] && P[0][1] === P.at(-1)[1]) P.pop();
    return P.length >= 3 ? P : null;
  };
  const metri = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
  const volumi = [], chiese = [];
  for (const e of j.elements) {
    const t = e.tags ?? {};
    const anelli = e.type === 'way' ? [e.geometry && anello(e.geometry)]
      : (e.members ?? []).filter((m) => m.role === 'outer' && m.geometry).map((m) => anello(m.geometry));
    for (const P of anelli.filter(Boolean)) {
      if (/^(church|cathedral|chapel|basilica)$/.test(t.building ?? '')) chiese.push(P);
      const h = metri(t.height);
      if (h == null || h < 3) continue;
      volumi.push({
        id: `osm${e.id}`, nome: t.name ?? null, P,
        min: metri(t.min_height) ?? 0, h,
        tetto: t['roof:shape'] ?? null, hTetto: metri(t['roof:height']),
        colore: t['building:colour'] ?? null, coloreTetto: t['roof:colour'] ?? null,
      });
    }
  }
  return { volumi, chiese };
}

const dentro = ([x, y], P) => {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const baricentro = (P) => [P.reduce((s, p) => s + p[0], 0) / P.length, P.reduce((s, p) => s + p[1], 0) / P.length];

// ---------------------------------------------------------------------------
// alberi dall'ortofoto
// ---------------------------------------------------------------------------

/**
 * Nell'ortofoto le chiome sono macchie verdi piatte: Gemini le disegna piatte.
 * Si cercano celle di 1 m verdi fuori dagli edifici, si raggruppano in celle
 * di 4 m, e dove una cella e' per meta' verde nasce una chioma. Il colore e'
 * quello medio della macchia, cosi' le palme restano chiare e i ficus scuri.
 */
export async function alberiDaOrto(orto, parti, { cella = 4, quota }) {
  const [x0, y0, x1, y1] = orto.bbox;
  const W = Math.round(x1 - x0), H = Math.round(y1 - y0);
  const { data } = await sharp(orto.img).resize(W, H, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  // maschera degli edifici, a 1 m
  const occ = new Uint8Array(W * H);
  for (const p of parti) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [e, n] of p.esterno) { a = Math.min(a, e); c = Math.max(c, e); b = Math.min(b, n); d = Math.max(d, n); }
    for (let n = Math.floor(b); n <= d; n++) for (let e = Math.floor(a); e <= c; e++) {
      const ci = e - x0, ri = Math.floor(y1 - n);
      if (ci < 0 || ri < 0 || ci >= W || ri >= H) continue;
      if (dentro([e + 0.5, n + 0.5], p.esterno)) occ[ri * W + ci] = 1;
    }
  }
  const alberi = [];
  for (let r = 0; r + cella <= H; r += cella) for (let c = 0; c + cella <= W; c += cella) {
    let v = 0, R = 0, G = 0, B = 0;
    for (let dr = 0; dr < cella; dr++) for (let dc = 0; dc < cella; dc++) {
      const k = (r + dr) * W + c + dc;
      if (occ[k]) { v = -99; continue; }
      const rr = data[3 * k], gg = data[3 * k + 1], bb = data[3 * k + 2];
      // verde: G domina e non e' un grigio; anche in ombra (scuro) conta
      if (gg > rr + 6 && gg > bb + 4 && rr + gg + bb < 520) { v++; R += rr; G += gg; B += bb; }
    }
    if (v < (cella * cella) / 2) continue;
    const e = x0 + c + cella / 2, n = y1 - r - cella / 2;
    alberi.push({ e, n, r: cella * 0.72, col: [R / v / 255, G / v / 255, B / v / 255], suolo: quota(e, n) });
  }
  return alberi;
}

/**
 * Le regole sopra al Catasto: navate delle chiese ad almeno ALTEZZA_CHIESA, e
 * i volumi di OSM come corpi in piu' (con la loro base, che per un cimborrio
 * sta a 21 m e non a terra).
 */
export const ALTEZZA_CHIESA = 16;
export function volumiExtra(frame, { osm, alberi, terreno, geoideN, bbox, orto }) {
  const [x0, y0, x1, y1] = bbox;
  const uv = (e, n) => [(e - orto.bbox[0]) / (orto.bbox[2] - orto.bbox[0]), (n - orto.bbox[1]) / (orto.bbox[3] - orto.bbox[1])];
  const quotaEll = (e, n) => terreno.quota(e, n) + geoideN;
  const monumenti = [];
  for (const v of osm.volumi) {
    if (!v.P.some(([e, n]) => e >= x0 && e <= x1 && n >= y0 && n <= y1)) continue;
    let zMin = Infinity;
    for (const [e, n] of v.P) zMin = Math.min(zMin, quotaEll(e, n));
    // il tetto a cupola o a piramide sta dentro `height`: le pareti finiscono prima
    const [cx, cy] = baricentro(v.P);
    const raggio = Math.min(...v.P.map(([e, n]) => Math.hypot(e - cx, n - cy)));
    let hTetto = 0;
    if (v.tetto === 'dome' || v.tetto === 'onion') hTetto = v.hTetto ?? Math.min(raggio, (v.h - v.min) * 0.6);
    else if (v.tetto === 'pyramidal' || v.tetto === 'cone') hTetto = v.hTetto ?? Math.min(raggio * 1.2, (v.h - v.min) * 0.5);
    const hBase = v.min > 0 ? zMin + v.min : zMin - 0.5, hMuri = zMin + v.h - hTetto;
    const pts = v.P.map(([e, n]) => {
      const w = mondoDaUtm(frame, e, n, hBase); const [u, vv] = uv(e, n);
      return [+w[0].toFixed(3), +w[1].toFixed(3), +w[2].toFixed(3), +(w[2] + hMuri - hBase).toFixed(3), +u.toFixed(6), +vv.toFixed(6)];
    });
    const c = mondoDaUtm(frame, cx, cy, hMuri);
    monumenti.push({ id: v.id, nome: v.nome, esterno: pts, buchi: [], tetto: hTetto > 0 ? v.tetto : null,
      apice: [+c[0].toFixed(3), +c[1].toFixed(3), +(c[2] + hTetto).toFixed(3)], hTetto,
      colore: v.colore, coloreTetto: v.coloreTetto });
  }
  const piante = alberi.filter((a) => a.e >= x0 && a.e <= x1 && a.n >= y0 && a.n <= y1).map((a) => {
    const w = mondoDaUtm(frame, a.e, a.n, a.suolo + geoideN);
    return [+w[0].toFixed(2), +w[1].toFixed(2), +w[2].toFixed(2), +a.r.toFixed(2), ...a.col.map((x) => +x.toFixed(3))];
  });
  return { monumenti, alberi: piante };
}

/** alza i corpi del Catasto che cadono dentro una chiesa */
export function alzaChiese(parti, chiese) {
  let n = 0;
  for (const p of parti) {
    const c = baricentro(p.esterno);
    if (chiese.some((P) => dentro(c, P))) { p.minimo = ALTEZZA_CHIESA; n++; }
  }
  return n;
}
