/**
 * geo.mjs — il cuore del progetto.
 *
 * Converte lat/lon/quota in pixel di mappa, attraverso tre spazi:
 *
 *   WGS84 (lat, lon, alt)
 *     -> ECEF            coordinate cartesiane centrate sulla Terra (quelle dei 3D Tiles di Google)
 *     -> WORLD           frame locale ENU in metri, con origine sull'ancora della citta': x=est, y=nord, z=su
 *     -> MAP             pixel della mappa finale, piu' una profondita' in metri
 *
 * La vista e' ORTOGRAFICA e inclinata: niente prospettiva, le strade parallele
 * restano parallele. Conseguenza fondamentale, e sorgente di tutti i bug
 * interessanti: con inclinazione a 45 gradi, salire di un metro e allontanarsi
 * di un metro spostano un punto della STESSA quantita' sullo schermo. Un veicolo
 * alla quota sbagliata non sembra galleggiare: sembra stare in un altro posto.
 * Per questo ogni punto di strada ha bisogno della sua quota vera.
 *
 * Nessuna dipendenza, funzioni pure: tutto qui dentro e' testabile.
 */

// --- WGS84 ---
const WGS84_A = 6378137.0;                  // semiasse maggiore, metri
const WGS84_F = 1 / 298.257223563;          // schiacciamento
const WGS84_E2 = WGS84_F * (2 - WGS84_F);   // eccentricita' al quadrato

const DEG = Math.PI / 180;

/** lat/lon in gradi, quota in metri sull'ellissoide -> ECEF [x,y,z] in metri. */
export function wgs84ToEcef(latDeg, lonDeg, alt = 0) {
  const lat = latDeg * DEG, lon = lonDeg * DEG;
  const sLat = Math.sin(lat), cLat = Math.cos(lat);
  const sLon = Math.sin(lon), cLon = Math.cos(lon);
  // raggio di curvatura in primo verticale
  const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sLat * sLat);
  return [
    (N + alt) * cLat * cLon,
    (N + alt) * cLat * sLon,
    (N * (1 - WGS84_E2) + alt) * sLat,
  ];
}

/** ECEF -> lat/lon/alt. Iterazione di Bowring: converge in 3-4 passi a precisione sub-mm. */
export function ecefToWgs84([x, y, z]) {
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - WGS84_E2));
  let N = WGS84_A, alt = 0;
  for (let i = 0; i < 6; i++) {
    const sLat = Math.sin(lat);
    N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sLat * sLat);
    alt = p / Math.cos(lat) - N;
    lat = Math.atan2(z, p * (1 - WGS84_E2 * N / (N + alt)));
  }
  return { lat: lat / DEG, lon: lon / DEG, alt };
}

// --- piccola algebra vettoriale ---
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * Costruisce il frame della citta' a partire dalla configurazione.
 *
 * config:
 *   anchor   { lat, lon, alt }  origine del frame locale, al centro della citta'
 *   azimuth  gradi, direzione in cui GUARDA la camera, da nord in senso orario.
 *            0 = guarda a nord, 90 = a est, 315 = a nord-ovest.
 *            IRREVERSIBILE: cambiarla dopo significa ridisegnare ogni tile.
 *   tilt     gradi dall'orizzonte. 45 e' il valore "isometrico" classico.
 *   mpp      metri per pixel della mappa disegnata (0.1 = 10 px per metro).
 */
export function makeFrame(config) {
  const { anchor, azimuth, tilt, mpp } = config;
  const A = azimuth * DEG;
  const T = tilt * DEG;

  const lat = anchor.lat * DEG, lon = anchor.lon * DEG;
  const sLat = Math.sin(lat), cLat = Math.cos(lat);
  const sLon = Math.sin(lon), cLon = Math.cos(lon);

  // base ENU sull'ancora, espressa in ECEF
  const east  = [-sLon, cLon, 0];
  const north = [-sLat * cLon, -sLat * sLon, cLat];
  const up    = [cLat * cLon, cLat * sLon, sLat];
  const anchorEcef = wgs84ToEcef(anchor.lat, anchor.lon, anchor.alt ?? 0);

  // base della camera, espressa in WORLD (x=est, y=nord, z=su).
  //   fwd   dove guarda la camera: avanti e in basso
  //   right orizzontale, verso destra sullo schermo
  //   camUp su sullo schermo
  const sA = Math.sin(A), cA = Math.cos(A);
  const sT = Math.sin(T), cT = Math.cos(T);
  const fwd   = [ sA * cT,  cA * cT, -sT];
  const right = [ cA,      -sA,       0 ];
  const camUp = cross(right, fwd); // = [sA*sT, cA*sT, cT], z positivo

  return {
    config,
    anchorEcef,
    basis: { east, north, up },
    camera: { fwd, right, camUp },
    mpp,
    // origine della mappa nel piano della camera, in metri. La riempie fitMap().
    uMin: 0,
    vMax: 0,
    width: 0,
    height: 0,
  };
}

/** ECEF -> WORLD (metri nel frame locale della citta'). */
export function worldFromEcef(frame, ecef) {
  const d = sub(ecef, frame.anchorEcef);
  const { east, north, up } = frame.basis;
  return [dot(d, east), dot(d, north), dot(d, up)];
}

/** WORLD -> ECEF. */
export function ecefFromWorld(frame, [x, y, z]) {
  const { east, north, up } = frame.basis;
  const a = frame.anchorEcef;
  return [
    a[0] + east[0] * x + north[0] * y + up[0] * z,
    a[1] + east[1] * x + north[1] * y + up[1] * z,
    a[2] + east[2] * x + north[2] * y + up[2] * z,
  ];
}

/**
 * WORLD -> piano della camera, in METRI.
 *   u  lungo right (destra sullo schermo)
 *   v  lungo camUp (su sullo schermo)
 *   d  lungo fwd   (lontano dalla camera) -> e' la profondita' per l'occlusione
 */
export function planeFromWorld(frame, world) {
  const { fwd, right, camUp } = frame.camera;
  return { u: dot(world, right), v: dot(world, camUp), d: dot(world, fwd) };
}

/** piano della camera in metri -> pixel di mappa. */
export function mapFromPlane(frame, { u, v, d }) {
  return {
    x: (u - frame.uMin) / frame.mpp,
    y: (frame.vMax - v) / frame.mpp, // la y dei pixel cresce verso il basso
    depth: d,
  };
}

/** pixel di mappa -> piano della camera in metri. */
export function planeFromMap(frame, { x, y }) {
  return { u: frame.uMin + x * frame.mpp, v: frame.vMax - y * frame.mpp };
}

/** scorciatoia: lat/lon/quota -> pixel di mappa + profondita'. */
export function mapFromLatLon(frame, latDeg, lonDeg, alt = 0) {
  const world = worldFromEcef(frame, wgs84ToEcef(latDeg, lonDeg, alt));
  return mapFromPlane(frame, planeFromWorld(frame, world));
}

/**
 * Inverso: pixel di mappa -> posizione a terra.
 *
 * Non e' invertibile da sola. Un pixel corrisponde a una RETTA nello spazio
 * (la vista e' ortografica, quindi tutti i raggi sono paralleli a fwd), e quel
 * pixel puo' essere un tetto vicino o una strada lontana. Serve sapere la quota.
 *
 * heightAtPlan(worldX, worldY) riceve una posizione IN PIANTA nel frame locale
 * (est, nord) e restituisce la quota del terreno li': in produzione e' la
 * height map renderizzata dall alto. Itera perche' cambiando quota cambia il
 * punto in pianta, e quindi la quota da leggere.
 */
export function worldOnSurface(frame, mapPt, heightAtPlan, { iterations = 12, tolerance = 0.005 } = {}) {
  const { fwd, right, camUp } = frame.camera;
  const { u, v } = planeFromMap(frame, mapPt);

  // Un punto del raggio: parte da (u, v, d=0) e si muove lungo fwd.
  // world(t) = u*right + v*camUp + t*fwd
  const at = (t) => [
    u * right[0] + v * camUp[0] + t * fwd[0],
    u * right[1] + v * camUp[1] + t * fwd[1],
    u * right[2] + v * camUp[2] + t * fwd[2],
  ];
  // la z del raggio e' lineare in t: z(t) = z0 + t*fwd.z, con fwd.z = -sin(tilt) < 0
  const z0 = u * right[2] + v * camUp[2];
  const dz = fwd[2];

  let t = 0;
  for (let i = 0; i < iterations; i++) {
    const p = at(t);
    const target = heightAtPlan(p[0], p[1]);
    if (target === null || target === undefined || !Number.isFinite(target)) return null;
    const tNext = (target - z0) / dz;       // t per cui z(t) == quota del terreno
    const moved = Math.abs(tNext - t);
    t = tNext;
    if (moved < tolerance) break;
  }
  const world = at(t);
  return { world, ...ecefToWgs84(ecefFromWorld(frame, world)) };
}

/**
 * Calcola l'estensione della mappa che contiene l'area di interesse, e riempie
 * uMin / vMax / width / height nel frame.
 *
 * aoi: lista di { lat, lon } che delimita l'area.
 * altRange: [min, max] quote da considerare. Conta: con la vista inclinata,
 *   un edificio alto 60 m sposta la sua cima di 60*sin(tilt)/mpp pixel verso
 *   l'alto, e se non lo prevedi la mappa gli taglia la testa.
 * padPx: margine in pixel.
 */
export function fitMap(frame, aoi, { altRange = [-20, 120], padPx = 64, align = 1 } = {}) {
  let uLo = Infinity, uHi = -Infinity, vLo = Infinity, vHi = -Infinity;
  for (const p of aoi) {
    for (const alt of altRange) {
      const w = worldFromEcef(frame, wgs84ToEcef(p.lat, p.lon, alt));
      const { u, v } = planeFromWorld(frame, w);
      if (u < uLo) uLo = u; if (u > uHi) uHi = u;
      if (v < vLo) vLo = v; if (v > vHi) vHi = v;
    }
  }
  const pad = padPx * frame.mpp;
  frame.uMin = uLo - pad;
  frame.vMax = vHi + pad;
  const wPx = (uHi + pad - frame.uMin) / frame.mpp;
  const hPx = (frame.vMax - (vLo - pad)) / frame.mpp;
  // arrotonda per eccesso a un multiplo di `align`, cosi' la griglia dei tile e' esatta
  frame.width = Math.ceil(wPx / align) * align;
  frame.height = Math.ceil(hPx / align) * align;
  return frame;
}

/** Serializza il frame per il browser e per il viewer (diventera' geo.json). */
export function serializeFrame(frame) {
  return {
    anchor: frame.config.anchor,
    azimuth: frame.config.azimuth,
    tilt: frame.config.tilt,
    mpp: frame.mpp,
    anchorEcef: frame.anchorEcef,
    basis: frame.basis,
    camera: frame.camera,
    uMin: frame.uMin,
    vMax: frame.vMax,
    W: frame.width,
    H: frame.height,
  };
}
