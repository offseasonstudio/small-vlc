/**
 * punti-cli.mjs — i punti d'interesse storici, pronti per il browser.
 *
 * Tre fonti, tutte libere:
 *   - geoportale, Turismo/202 "Monuments turístics": 158 punti nel ritaglio,
 *     con i nomi in valenciano gia' puliti e il numero del percorso turistico.
 *     E' la base: punti, non poligoni, e i nomi sono quelli giusti.
 *   - geoportale, Urbanismo/277 e /278: i Beni d'Interesse Culturale e di
 *     Rilevanza Locale, poligoni. Non servono per disegnare ma per sapere
 *     QUALI monumenti sono tutelati, e con che grado.
 *   - Wikipedia (ca, poi es): due righe di descrizione e una foto, dove c'e'.
 *     CC BY-SA, con il link all'articolo nella scheda.
 *
 * LA PARTE DIFFICILE e' l'ALTEZZA. Il punto del comune sta in pianta, a terra,
 * al centro dell'edificio. In una vista obliqua a 45 gradi quel punto e' quasi
 * sempre NASCOSTO dal tetto dell'edificio stesso, quindi un marcatore messo
 * li' finirebbe dentro al palazzo. Serve il punto piu' alto della sua
 * verticale, cioe' il colmo del tetto.
 *
 * Si trova con un raggio: si scende lungo la verticale del punto, dal cielo
 * verso terra. A ogni quota il punto si proietta su un pixel diverso dello
 * schermo; se la profondita' che il disegno ha in quel pixel coincide con la
 * profondita' del punto, allora il punto E' la superficie che si vede. Il
 * primo incontro scendendo dall'alto e' il tetto. Se non si incontra mai,
 * il monumento e' interamente coperto da un edificio piu' vicino.
 *
 * Uso: node src/punti-cli.mjs [--chunk ciutat-vella] [--senza-wikipedia]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { utm30ToWgs84, wgs84ToEcef, worldFromEcef, mapFromLatLon } from './viewer/geo.js';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const chunk = arg('chunk', 'ciutat-vella');
const conWiki = !process.argv.includes('--senza-wikipedia');
const t0 = Date.now();
const passo = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`);

const leggi = async (n) => JSON.parse(await fs.readFile(path.join('out', chunk, 'rete', `${n}.json`), 'utf8')).features;
const frame = JSON.parse(await fs.readFile('out/viewer/geo.json', 'utf8'));

// --- griglia del suolo e griglia di profondita' del disegno ---
const gm = JSON.parse(await fs.readFile('out/viewer/ground.json', 'utf8'));
const gbuf = await fs.readFile('out/viewer/ground.bin');
const G = new Uint16Array(gbuf.buffer, gbuf.byteOffset, gbuf.byteLength / 2);
const suolo = (e, n) => {
  const x = Math.round((e - gm.eLo) / gm.stepM), y = Math.round((gm.nHi - n) / gm.stepM);
  if (x < 0 || y < 0 || x >= gm.cols || y >= gm.rows) return null;
  const v = G[y * gm.cols + x];
  return v ? v / gm.unitsPerMeter + gm.baseM : null;
};
const dm = JSON.parse(await fs.readFile('out/viewer/depth.json', 'utf8'));
const dbuf = await fs.readFile('out/viewer/depth.bin');
const D = new Uint16Array(dbuf.buffer, dbuf.byteOffset, dbuf.byteLength / 2);
const profondita = (x, y) => {
  const gx = Math.round(x / dm.stepPx), gy = Math.round(y / dm.stepPx);
  if (gx < 0 || gy < 0 || gx >= dm.cols || gy >= dm.rows) return null;
  const v = D[gy * dm.cols + gx];
  return v ? v / dm.unitsPerMeter + dm.baseM : null;
};

/**
 * Il colmo del tetto sopra un punto in pianta, col raggio descritto sopra.
 * @returns { x, y, d, h } in pixel di mappa e metri sul terreno, o null se
 *          il punto e' fuori dal disegno o del tutto coperto.
 */
const TOLLERANZA_M = 1.6;          // meta' passo della griglia (1,2 m), piu' un margine
function colmo(lat, lon, z0) {
  let sopra = null;
  for (let h = 70; h >= -0.5; h -= 0.4) {
    const q = mapFromLatLon(frame, lat, lon, z0 + h);
    if (q.x < 0 || q.y < 0 || q.x >= frame.W || q.y >= frame.H) { sopra = null; continue; }
    const d = profondita(q.x, q.y);
    if (d === null) { sopra = null; continue; }           // niente disegnato: fuori mappa
    if (d - q.depth < TOLLERANZA_M) return { x: q.x, y: q.y, d: q.depth, h: Math.max(0, h) };
    sopra = q;
  }
  return sopra ? null : null;                              // sempre coperto
}

// --- i monumenti ---
const monumenti = await leggi('monumenti');
const bic = await leggi('bic'), brl = await leggi('brl');

/** il punto sta dentro uno dei poligoni? restituisce il nome del piu' piccolo */
function tutela(e, n, features) {
  let best = null, bestArea = Infinity;
  for (const f of features) {
    for (const anello of f.geometry?.rings ?? []) {
      let dentro = false;
      for (let i = 0, j = anello.length - 1; i < anello.length; j = i++) {
        const [xi, yi] = anello[i], [xj, yj] = anello[j];
        if ((yi > n) !== (yj > n) && e < (xj - xi) * (n - yi) / (yj - yi) + xi) dentro = !dentro;
      }
      if (!dentro) continue;
      let a = 0;
      for (let i = 0, j = anello.length - 1; i < anello.length; j = i++) a += anello[j][0] * anello[i][1] - anello[i][0] * anello[j][1];
      a = Math.abs(a) / 2;
      if (a < bestArea) { bestArea = a; best = f.attributes.nombre; }
    }
  }
  return best;
}

/** la categoria, dal nome: decide l'icona e il colore del marcatore */
// Si confronta senza accenti: Wikidata ha etichette come "Esglèsia", con
// l'accento sbagliato, che con gli accenti non sarebbero mai una chiesa.
const CATEGORIE = [
  [/^(CATEDRAL|BASILICA|REIAL BASILICA)/, 'catedral'],
  [/ESGLESIA|IGLESIA|ERMITA|CAPELLA|PARROQUIA/, 'chiesa'],
  [/CONVENT|MONESTIR|MONASTERIO|SEMINARI|COL·LEGI DEL PATRIARCA/, 'convento'],
  [/^TORRE|^PORTAL|MURALLA|^PORTA /, 'torre'],
  [/^PONT|^PUENTE/, 'ponte'],
  [/^MUSEU|^MUSEO|^GALERIA/, 'museo'],
  [/^MERCAT|^MERCADO|^LLOTJA|^LONJA/, 'mercato'],
  [/^TEATRE|^TEATRO|^CINEMA|^PALAU DE LA MUSICA|ATENEU/, 'teatro'],
  [/^JARDI|^PARC|^HORT/, 'giardino'],
  [/^PLACA|^PLAZA/, 'piazza'],
  [/^PALAU|^PALACIO/, 'palazzo'],
  [/^ESTACIO/, 'stazione'],
  [/^CASA|^EDIFICI|^FINCA/, 'casa'],
];
const senzaAccenti = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
const categoria = (nome) => CATEGORIE.find(([re]) => re.test(senzaAccenti(nome)))?.[1] ?? 'altro';

/** il nome del comune e' tutto maiuscolo: lo si rende leggibile */
const MINUSCOLE = new Set(['de', 'del', 'dels', 'de la', 'la', 'el', 'els', 'les', 'i', 'o', 'a', 'al', 'd', 'en', 'y', 'las', 'los']);
function bello(s) {
  return s.replace(/ /g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
    .split(' ').map((p, i) => (i > 0 && MINUSCOLE.has(p) ? p : p.replace(/^(\p{L})/u, (c) => c.toUpperCase())))
    .join(' ').replace(/(^|[\s·])(sant|santa|san)\b/gi, (m) => m.toUpperCase() === m ? m : m);
}

const punti = [];
let fuori = 0, coperti = 0;
for (const f of monumenti) {
  const g = f.geometry; if (!g || g.x === undefined) continue;
  const { lat, lon } = utm30ToWgs84(g.x, g.y);
  const w = worldFromEcef(frame, wgs84ToEcef(lat, lon, 0));
  const z0 = suolo(w[0], w[1]);
  if (z0 === null) { fuori++; continue; }
  const c = colmo(lat, lon, z0);
  if (!c) { coperti++; continue; }
  const nome = bello(f.attributes.nombre);
  punti.push({
    id: f.attributes.gid, nome, cat: categoria(f.attributes.nombre.replace(/ /g, ' ')),
    ruta: f.attributes.ruta ?? null,
    x: +c.x.toFixed(1), y: +c.y.toFixed(1), d: +c.d.toFixed(2), h: +c.h.toFixed(1),
    e: +w[0].toFixed(1), n: +w[1].toFixed(1), lat: +lat.toFixed(6), lon: +lon.toFixed(6),
    grado: tutela(g.x, g.y, bic) ? 'bic' : tutela(g.x, g.y, brl) ? 'brl' : null,
  });
}
passo(`monumenti: ${punti.length} nel disegno, ${fuori} fuori dal ritaglio, ${coperti} del tutto coperti`);
const perCat = {};
for (const p of punti) perCat[p.cat] = (perCat[p.cat] ?? 0) + 1;
passo(`categorie: ${JSON.stringify(perCat)}`);
passo(`tutelati: ${punti.filter((p) => p.grado === 'bic').length} BIC, ${punti.filter((p) => p.grado === 'brl').length} BRL`);

// ---------------------------------------------------------------------------
// Wikipedia: due righe e una foto. Si cercano prima gli articoli georiferiti
// nella zona, poi si accoppiano per nome: la distanza da sola non basta,
// perche' in Ciutat Vella i monumenti distano fra loro poche decine di metri.
// ---------------------------------------------------------------------------
const UA = 'small-vlc/0.1 (mappa illustrata, uso personale)';
const normale = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const VUOTE = new Set(['de', 'del', 'dels', 'la', 'el', 'els', 'les', 'i', 'o', 'a', 'al', 'd', 'en', 'y', 'las', 'los', 'dela']);
/*
 * I nomi del comune sono in valenciano, i titoli di ca.wikipedia pure: li'
 * si accoppiano da soli. Su es.wikipedia no, e la differenza non e' una
 * sfumatura ("ESGLÉSIA DE SANT MARTÍ" contro "Iglesia de San Martín"), quindi
 * le parole si riportano tutte a una forma sola prima di confrontarle.
 */
const STESSA = {
  esglesia: 'iglesia', palau: 'palacio', pont: 'puente', mercat: 'mercado', llotja: 'lonja',
  placa: 'plaza', jardi: 'jardin', convent: 'convento', monestir: 'monasterio', museu: 'museo',
  carrer: 'calle', reial: 'real', nova: 'nueva', nou: 'nuevo', vell: 'viejo', vella: 'vieja',
  sant: 'san', sants: 'santos', seu: 'catedral',
  marti: 'martin', joan: 'juan', miquel: 'miguel', nicolau: 'nicolas', andreu: 'andres',
  bartomeu: 'bartolome', esteve: 'esteban', caterina: 'catalina', creu: 'cruz',
  domenec: 'domingo', agusti: 'agustin', llorenc: 'lorenzo', vicent: 'vicente',
  jaume: 'jaime', pere: 'pedro', josep: 'jose', felip: 'felipe',
  comte: 'conde', comtes: 'conde', condes: 'conde', marquesos: 'marques', marqueses: 'marques',
  marquesa: 'marques', bertomeu: 'bartolome', torres: 'torre', hort: 'huerto',
  estacio: 'estacion', teatre: 'teatro', ateneu: 'ateneo', banys: 'banos', ciutat: 'ciudad',
};
const parole = (s) => new Set(normale(s).split(' ')
  .filter((p) => p.length > 2 && !VUOTE.has(p)).map((p) => STESSA[p] ?? p));

/*
 * Accoppiare per sola vicinanza e parole in comune sbaglia, e sbaglia male:
 * il Palau del Marqués de Caro finiva sull'articolo del Marqués de Campo, e
 * la casa al numero 12 del carrer del Portal de la Valldigna sull'articolo
 * del portale. Sono errori peggiori del non avere la scheda, perche' la
 * scheda dice il falso con l'aria di saperlo.
 *
 * Quindi si guarda alle parole che DISTINGUONO, cioe' tutte tranne il
 * vocabolario comune dei monumenti (palau, casa, carrer, sant...): sono
 * quelle che fanno di un palazzo quel palazzo. L'articolo passa se
 *   - e' della stessa specie del monumento (un palazzo con un palazzo, una
 *     chiesa con una chiesa: la stessa categoria che colora il marcatore);
 *   - almeno una delle sue parole distintive torna nel monumento;
 *   - al massimo una non torna.
 * Caro contro Campo: nessuna parola distintiva in comune, respinto.
 */
const COMUNI = new Set(['iglesia', 'palacio', 'torre', 'puente', 'convento', 'monasterio', 'museo',
  'mercado', 'lonja', 'plaza', 'jardin', 'casa', 'edificio', 'calle', 'real', 'san', 'santa',
  'santos', 'catedral', 'portal', 'porta', 'ermita', 'capella', 'antic', 'antiguo', 'parroquial', 'ciudad',
  'valencia', 'valenciana', 'valenciano', 'estacion', 'teatro', 'huerto', 'marques', 'conde', 'nueva', 'nuevo', 'viejo', 'vieja']);
const distintive = (s) => new Set([...parole(s)].filter((w) => !COMUNI.has(w)));
/*
 * L'esame delle parole distintive, in una funzione sola per Wikipedia e
 * Wikidata. Se l'articolo non ne ha nessuna ("Plaça del Mercat": piazza e
 * mercato sono vocabolario comune) non c'e' niente che distingua, e allora
 * si chiede che le parole siano esattamente le stesse.
 */
const senzaCitta = (set) => new Set([...set].filter((w) => w !== 'valencia'));
const senzaParentesi = (t) => t.replace(/\s*\(.*?\)/g, '');
/**
 * @returns un punteggio (piu' alto = migliore) o null se l'articolo e' da
 *          respingere. Due vie d'accesso:
 *
 *  A. le parole distintive dell'ARTICOLO tornano nel monumento (vedi sopra).
 *
 *  B. tutte le parole del MONUMENTO tornano nell'articolo, e l'oggetto sta
 *     entro 30 m. Serve per i monumenti piu' importanti, che il comune chiama
 *     col nome breve: "Catedral", "Llotja", "Basílica". Per la via A non
 *     hanno niente di distintivo; ma "Llotja" sta tutta dentro "Llotja de la
 *     Seda", a 7 m. Se il nome breve e' fatto solo di vocabolario comune
 *     serve anche la stessa specie, altrimenti "Catedral" finirebbe
 *     sull'Arxiu de la Catedral, a 24 m.
 */
function esame(nomeMonumento, nomeArticolo, dist, stessaSpecie) {
  const ad = distintive(nomeArticolo), pd = distintive(nomeMonumento);
  // A
  if (stessaSpecie) {
    if (!ad.size) {
      const a = senzaCitta(parole(nomeArticolo)), b = senzaCitta(parole(nomeMonumento));
      if (a.size && a.size === b.size && [...a].every((w) => b.has(w))) return 1000 - dist;
    } else {
      let tornano = 0, mancano = 0;
      for (const w of ad) { if ([...pd].some((v) => quasi(v, w))) tornano++; else mancano++; }
      // una sola parola che torna deve tornare da sola: con una che torna e
      // una che manca passava l'Església del Miracle sull'articolo di Sant
      // Joan de l'Hospital, perche' avevano in comune solo "hospital"
      if (tornano >= 1 && mancano <= (tornano >= 2 ? 1 : 0)) return tornano * 1000 - mancano * 400 - dist;
    }
  }
  // B
  if (dist <= 30) {
    const m = senzaCitta(parole(senzaParentesi(nomeMonumento))), a = parole(nomeArticolo);
    const tutte = m.size && [...m].every((w) => [...a].some((v) => quasi(v, w)));
    const distintivo = [...distintive(senzaParentesi(nomeMonumento))].length > 0;
    if (tutte && (distintivo || stessaSpecie)) return 500 - dist;
  }
  return null;
}
/** due parole quasi uguali: Bertomeu e Bartomeu sono lo stesso santo */
function quasi(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0, j = 0, errori = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++errori > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return errori + (a.length - i) + (b.length - j) <= 1;
}

// Wikipedia a volte risponde "troppo occupata" o frena chi chiede spesso:
// in tutti e due i casi si aspetta e si riprova, con attese crescenti
const attendi = (ms) => new Promise((r) => setTimeout(r, ms));
async function chiedi(lingua, p) {
  for (let tentativo = 1; tentativo <= 6; tentativo++) {
    const r = await fetch(`https://${lingua}.wikipedia.org/w/api.php?${p}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
    if (r.ok) return r.json();
    if (r.status !== 429 && r.status < 500) throw new Error(`HTTP ${r.status}`);
    passo(`  ${lingua}: HTTP ${r.status}, aspetto (${tentativo}/6)`);
    await attendi(4000 * tentativo);
  }
  throw new Error('troppi tentativi');
}
async function geocerca(lingua, lat, lon, raggio) {
  for (let tentativo = 1; tentativo <= 5; tentativo++) {
    const p = new URLSearchParams({ action: 'query', list: 'geosearch', gscoord: `${lat}|${lon}`, gsradius: String(raggio), gslimit: '500', format: 'json' });
    const j = await chiedi(lingua, p);
    const g = j.query?.geosearch;
    if (g?.length) return g;
    if (!j.error) return [];
    passo(`  ${lingua}: ${j.error.code}, riprovo (${tentativo}/5)`);
    await attendi(3000 * tentativo);
  }
  return [];
}
function dueFrasi(t) {
  t = t.replace(/\s+/g, ' ').trim();
  let n = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '.' || /\d/.test(t[i + 1] ?? '')) continue;
    if (++n === 2 || i > 300) return t.slice(0, i + 1);
  }
  return t.length > 420 ? `${t.slice(0, 419).replace(/\s\S*$/, '')}\u2026` : t;
}

async function schede(lingua, titoli) {
  const out = new Map();
  for (let i = 0; i < titoli.length; i += 20) {
    const p = new URLSearchParams({ action: 'query', prop: 'extracts|pageimages|info', inprop: 'url', exintro: '1', explaintext: '1', exsentences: '2',
      piprop: 'thumbnail', pithumbsize: '480', titles: titoli.slice(i, i + 20).join('|'), format: 'json', redirects: '1' });
    let j; try { j = await chiedi(lingua, p); } catch { continue; }
    for (const pg of Object.values(j.query?.pages ?? {})) {
      if (pg.missing !== undefined) continue;
      // exsentences non sempre vale: si taglia comunque a due frasi piene,
      // perche' la scheda deve dire chi e' il monumento, non raccontarlo tutto
      out.set(pg.title, { testo: dueFrasi(pg.extract ?? ''), foto: pg.thumbnail?.source ?? null, url: pg.fullurl });
    }
  }
  return out;
}

if (conWiki && punti.length) {
  const lat0 = punti.reduce((s, p) => s + p.lat, 0) / punti.length;
  const lon0 = punti.reduce((s, p) => s + p.lon, 0) / punti.length;
  for (const lingua of ['ca', 'es']) {
    const resto = punti.filter((p) => !p.wiki);
    if (!resto.length) break;
    await attendi(2000);                                  // un respiro fra una lingua e l'altra
    let arts = [];
    try { arts = await geocerca(lingua, lat0, lon0, 2500); } catch (e) { passo(`wikipedia ${lingua}: ${e.message}`); continue; }
    const abbinati = new Map();                           // titolo -> [punti]
    for (const p of resto) {
      let best = null, bestPunti = -Infinity;
      for (const a of arts) {
        const dist = Math.hypot((a.lat - p.lat) * 111_320, (a.lon - p.lon) * 111_320 * Math.cos(p.lat * Math.PI / 180));
        if (dist > 220) continue;
        const punteggio = esame(p.nome, a.title.replace(/\s*\(.*\)$/, ''), dist, categoria(a.title) === p.cat);
        if (punteggio === null) continue;
        if (punteggio > bestPunti) { bestPunti = punteggio; best = a.title; }
      }
      if (best) { if (!abbinati.has(best)) abbinati.set(best, []); abbinati.get(best).push(p); }
    }
    const info = await schede(lingua, [...abbinati.keys()]);
    let n = 0;
    for (const [titolo, elenco] of abbinati) {
      const i = info.get(titolo); if (!i || !i.testo) continue;
      // un articolo per un monumento solo: se due punti puntano allo stesso
      // articolo, vince il piu' vicino per nome e l'altro resta senza
      const scelto = elenco.sort((a, b) => distintive(b.nome).size - distintive(a.nome).size)[0];
      scelto.wiki = { lingua, titolo, ...i }; n++;
    }
    passo(`wikipedia ${lingua}: ${n} monumenti con descrizione`);
  }
}

// ---------------------------------------------------------------------------
// Wikidata: i fatti. Wikipedia racconta, ma solo per i monumenti che hanno un
// articolo; Wikidata ha la scheda anagrafica anche di molti che non ce l'hanno:
// anno, architetto, stile, tutela, una foto. Serve per due cose:
//   - aggiungere i fatti anche alle schede che hanno gia' il testo;
//   - dare una scheda ai monumenti che non ne avevano, componendo una frase
//     da quei fatti. Si dice nella scheda che la frase e' composta, non scritta.
// La risposta si conserva in out/<chunk>/rete/wikidata.json: rifare i punti
// non deve costare un'interrogazione. --wikidata la rinnova.
// ---------------------------------------------------------------------------
const cacheWd = path.join('out', chunk, 'rete', 'wikidata.json');
async function wikidata() {
  if (!process.argv.includes('--wikidata')) {
    try { return JSON.parse(await fs.readFile(cacheWd, 'utf8')); } catch { /* si chiede */ }
  }
  const lat0 = punti.reduce((s2, p) => s2 + p.lat, 0) / punti.length;
  const lon0 = punti.reduce((s2, p) => s2 + p.lon, 0) / punti.length;
  const q = `
SELECT ?item ?ca ?es ?coord ?inception ?prec ?archLabel ?styleLabel ?herLabel ?image ?caWiki ?esWiki WHERE {
  SERVICE wikibase:around { ?item wdt:P625 ?coord . bd:serviceParam wikibase:center "Point(${lon0} ${lat0})"^^geo:wktLiteral . bd:serviceParam wikibase:radius "2" . }
  OPTIONAL { ?item rdfs:label ?ca FILTER(lang(?ca)="ca") }
  OPTIONAL { ?item rdfs:label ?es FILTER(lang(?es)="es") }
  OPTIONAL { ?item p:P571/psv:P571 [ wikibase:timeValue ?inception ; wikibase:timePrecision ?prec ] }
  OPTIONAL { ?item wdt:P84 ?arch }
  OPTIONAL { ?item wdt:P149 ?style }
  OPTIONAL { ?item wdt:P1435 ?her }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL { ?caWiki schema:about ?item; schema:isPartOf <https://ca.wikipedia.org/> }
  OPTIONAL { ?esWiki schema:about ?item; schema:isPartOf <https://es.wikipedia.org/> }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "it,ca,es,en". }
}`;
  let j = null;
  for (let tentativo = 1; tentativo <= 4 && !j; tentativo++) {
    const r = await fetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q),
      { headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json' }, signal: AbortSignal.timeout(90_000) });
    if (r.ok) j = await r.json();
    else { passo(`  wikidata: HTTP ${r.status}, aspetto (${tentativo}/4)`); await attendi(5000 * tentativo); }
  }
  if (!j) return [];
  // una riga per combinazione di valori: si ripiegano per elemento
  const el = new Map();
  for (const b of j.results.bindings) {
    const id = b.item.value.split('/').pop();
    let it = el.get(id);
    if (!it) {
      const [lon, lat] = b.coord.value.match(/-?[\d.]+/g).map(Number);
      el.set(id, (it = { id, ca: b.ca?.value ?? null, es: b.es?.value ?? null, lat, lon,
        anno: null, prec: 0, architetti: [], stili: [], tutele: [], foto: b.image?.value ?? null,
        caWiki: b.caWiki?.value ?? null, esWiki: b.esWiki?.value ?? null }));
    }
    if (b.inception) {
      const y = parseInt(b.inception.value, 10), pr = Number(b.prec?.value ?? 9);
      if (Number.isFinite(y) && (it.anno === null || y < it.anno)) { it.anno = y; it.prec = pr; }
    }
    for (const [k, f] of [['architetti', 'archLabel'], ['stili', 'styleLabel'], ['tutele', 'herLabel']]) {
      const v = b[f]?.value;
      // un'etichetta che e' un codice Q vuol dire nessuna etichetta: si scarta
      if (v && !/^Q\d+$/.test(v) && !/^https?:/.test(v) && !it[k].includes(v)) it[k].push(v);
    }
  }
  const elenco = [...el.values()];
  await fs.writeFile(cacheWd, JSON.stringify(elenco));
  return elenco;
}

const titoloDa = (url) => url ? decodeURIComponent(url.split('/wiki/')[1] ?? '').replace(/_/g, ' ') : null;

/** l'anno come lo direbbe una persona: con la precisione che Wikidata dichiara */
function quando(anno, prec) {
  if (anno === null) return null;
  if (prec <= 7) {                                    // secolo
    const sec = Math.floor((anno - 1) / 100) + 1;
    const R = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX', 'XXI'];
    return `del ${R[sec] ?? sec} secolo`;
  }
  if (prec === 8) return `degli anni ${anno - (anno % 10)}`;
  return `del ${anno}`;
}

const NOME_IT = {
  catedral: 'Cattedrale', chiesa: 'Chiesa', convento: 'Convento', torre: 'Torre', ponte: 'Ponte',
  piazza: 'Piazza', giardino: 'Giardino', mercato: 'Mercato', museo: 'Museo', teatro: 'Teatro',
  stazione: 'Stazione', palazzo: 'Palazzo', casa: 'Edificio', altro: 'Monumento',
};

if (conWiki && punti.length) {
  const wd = await wikidata();
  passo(`wikidata: ${wd.length} elementi georiferiti nella zona`);

  // 1) chi ha gia' un articolo si aggancia per titolo: e' lo stesso oggetto,
  //    non serve indovinare
  const perTitolo = new Map();
  for (const it of wd) {
    if (it.caWiki) perTitolo.set(`ca|${titoloDa(it.caWiki)}`, it);
    if (it.esWiki) perTitolo.set(`es|${titoloDa(it.esWiki)}`, it);
  }
  const usati = new Set();
  let perArticolo = 0, perNome = 0;
  for (const p of punti) {
    if (!p.wiki) continue;
    const it = perTitolo.get(`${p.wiki.lingua}|${p.wiki.titolo}`);
    if (it && !usati.has(it.id)) { p.wd = it; usati.add(it.id); perArticolo++; }
  }

  // 2) gli altri per nome, con le stesse regole di Wikipedia: stessa specie,
  //    parole distintive che tornano, e in piu' entro 150 m (le coordinate di
  //    Wikidata sono buone)
  for (const p of punti) {
    if (p.wd) continue;
    let best = null, bestPunti = -Infinity;
    for (const it of wd) {
      if (usati.has(it.id)) continue;
      const dist = Math.hypot((it.lat - p.lat) * 111_320, (it.lon - p.lon) * 111_320 * Math.cos(p.lat * Math.PI / 180));
      if (dist > 150) continue;
      for (const nome of [it.ca, it.es]) {
        if (!nome) continue;
        const punteggio = esame(p.nome, nome.replace(/\s*\(.*\)$/, ''), dist, categoria(nome) === p.cat);
        if (punteggio === null) continue;
        if (punteggio > bestPunti) { bestPunti = punteggio; best = it; }
      }
    }
    if (best) { p.wd = best; usati.add(best.id); perNome++; }
  }
  passo(`wikidata: ${perArticolo} agganciati per articolo, ${perNome} per nome`);

  // 3) un elemento di Wikidata puo' avere un articolo che la ricerca per
  //    vicinanza non aveva trovato: si va a prendere
  for (const lingua of ['ca', 'es']) {
    const mancanti = punti.filter((p) => !p.wiki && p.wd?.[`${lingua}Wiki`]);
    if (!mancanti.length) continue;
    const info = await schede(lingua, mancanti.map((p) => titoloDa(p.wd[`${lingua}Wiki`])));
    let n = 0;
    for (const p of mancanti) {
      const t = titoloDa(p.wd[`${lingua}Wiki`]);
      const i = info.get(t);
      if (i?.testo) { p.wiki = { lingua, titolo: t, ...i }; n++; }
    }
    passo(`wikidata -> wikipedia ${lingua}: ${n} articoli in piu'`);
  }

  // 4) i fatti, per tutti quelli agganciati; e una frase per chi non ha testo
  let composte = 0;
  for (const p of punti) {
    const it = p.wd; delete p.wd;
    if (!it) continue;
    const unesco = it.tutele.some((t) => /umanit|humanit|world heritage|patrimoni mundial/i.test(t));
    p.fatti = {
      wikidata: it.id,
      quando: quando(it.anno, it.prec),
      architetti: it.architetti.slice(0, 3),
      stili: it.stili.slice(0, 2),
      unesco,
    };
    if (!p.fatti.quando && !p.fatti.architetti.length && !p.fatti.stili.length && !unesco) delete p.fatti.quando;
    if (p.wiki) { if (!p.wiki.foto && it.foto) p.wiki.foto = it.foto; continue; }
    const pezzi = [];
    const nome = NOME_IT[p.cat];
    let frase = nome;
    if (p.fatti.stili.length) frase += ` in stile ${p.fatti.stili.join(' e ')}`;
    if (p.fatti.quando) frase += ` ${p.fatti.quando}`;
    if (p.fatti.architetti.length) frase += `, opera di ${p.fatti.architetti.join(', ').replace(/, ([^,]*)$/, ' e $1')}`;
    if (frase !== nome) pezzi.push(`${frase}.`);
    if (unesco) pezzi.push('Patrimonio dell’umanità UNESCO.');
    if (!pezzi.length && !it.foto) continue;            // niente da dire: niente scheda
    p.wiki = { lingua: 'wikidata', titolo: it.ca ?? it.es, testo: pezzi.join(' '), composta: true,
      foto: it.foto, url: `https://www.wikidata.org/wiki/${it.id}` };
    composte++;
  }
  passo(`wikidata: ${punti.filter((p) => p.fatti).length} schede con i fatti, ${composte} composte da zero`);
}

// Le foto si scaricano qui, una volta, invece di farle chiedere al browser a
// upload.wikimedia.org ogni volta che qualcuno apre una scheda: l'app resta
// tutta in locale e Wikimedia non si ritrova un sito che le tira le immagini.
// L'attribuzione resta: ogni scheda porta il link all'articolo e la licenza.
await fs.mkdir('out/viewer/foto', { recursive: true });
let scaricate = 0, saltate = 0;
for (const p of punti) {
  if (!p.wiki?.foto) continue;
  const nome = `${p.id}.jpg`, dove = path.join('out/viewer/foto', nome);
  try {
    await fs.access(dove);
  } catch {
    try {
      // le foto di Wikidata sono l'originale su Commons, anche di 20 MB: si
      // chiede una miniatura alla stessa larghezza di quelle di Wikipedia
      const url = /commons\.wikimedia\.org\/wiki\/Special:FilePath/.test(p.wiki.foto) ? `${p.wiki.foto}?width=480` : p.wiki.foto;
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await fs.writeFile(dove, Buffer.from(await r.arrayBuffer()));
      scaricate++;
    } catch { saltate++; delete p.wiki.foto; continue; }
  }
  p.wiki.foto = `foto/${nome}`;
}
passo(`foto: ${scaricate} scaricate, ${saltate} non riuscite`);

await fs.mkdir('out/viewer', { recursive: true });
const pacco = { chunk, generato: new Date().toISOString(), fonte: 'Ajuntament de València (CC BY 4.0) · Wikipedia (CC BY-SA)', punti };
await fs.writeFile('out/viewer/punti.json', JSON.stringify(pacco));
const kb = (await fs.stat('out/viewer/punti.json')).size / 1024;
passo(`punti.json: ${kb.toFixed(0)} KB, ${punti.length} punti, ${punti.filter((p) => p.wiki).length} con descrizione`);
