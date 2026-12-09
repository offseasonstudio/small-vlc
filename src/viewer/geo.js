/**
 * geo.js — la proiezione, nel browser.
 *
 * Gemello di src/geo.mjs, ma non ricalcola nulla: legge il frame SERIALIZZATO
 * che ha generato la mappa (geo.json, prodotto da serializeFrame). E' la
 * ragione per cui un bus finisce al pixel giusto per costruzione e non per
 * taratura: la catena lat/lon -> ECEF -> ENU -> piano camera -> pixel e' la
 * stessa, con gli stessi numeri, che ha deciso dove disegnare i tetti.
 *
 * Qui dentro non si ricava la base dal'ancora: si usa quella salvata. Se un
 * giorno il frame cambia, cambia il JSON e tutto segue. Mai due sorgenti di
 * verita' per la stessa matrice.
 */

const DEG = Math.PI / 180;

// --- WGS84 ---
const A_WGS84 = 6378137.0;
const F_WGS84 = 1 / 298.257223563;
const E2_WGS84 = F_WGS84 * (2 - F_WGS84);

export function wgs84ToEcef(latDeg, lonDeg, alt = 0) {
  const lat = latDeg * DEG, lon = lonDeg * DEG;
  const sLat = Math.sin(lat), cLat = Math.cos(lat);
  const N = A_WGS84 / Math.sqrt(1 - E2_WGS84 * sLat * sLat);
  return [
    (N + alt) * cLat * Math.cos(lon),
    (N + alt) * cLat * Math.sin(lon),
    (N * (1 - E2_WGS84) + alt) * sLat,
  ];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** ECEF -> ENU locale in metri (x=est, y=nord, z=su), origine sull'ancora. */
export function worldFromEcef(frame, ecef) {
  const a = frame.anchorEcef;
  const d = [ecef[0] - a[0], ecef[1] - a[1], ecef[2] - a[2]];
  const { east, north, up } = frame.basis;
  return [dot(d, east), dot(d, north), dot(d, up)];
}

/** ENU -> piano della camera in metri. d e' la profondita' per l'occlusione. */
export function planeFromWorld(frame, world) {
  const { fwd, right, camUp } = frame.camera;
  return { u: dot(world, right), v: dot(world, camUp), d: dot(world, fwd) };
}

/** piano in metri -> pixel di mappa. */
export function mapFromPlane(frame, { u, v, d }) {
  return {
    x: (u - frame.uMin) / frame.mpp,
    y: (frame.vMax - v) / frame.mpp,
    depth: d,
  };
}

/**
 * lat/lon/quota -> pixel di mappa.
 *
 * ATTENZIONE alla quota: e' ELLISSOIDICA, non sul livello del mare. A Valencia
 * il geoide sta circa 49 m sopra l'ellissoide, quindi una strada a 15 m di
 * quota topografica vive a ~64 m qui dentro. E con la vista inclinata a 45
 * gradi, sbagliare la quota di 64 m sposta il punto di 64*sin(45)/0.1 = 452 px
 * sulla mappa: mezzo isolato. Non e' un dettaglio di rifinitura, e' la
 * differenza fra un bus in strada e un bus su un tetto.
 */
export function mapFromLatLon(frame, latDeg, lonDeg, alt = 0) {
  const world = worldFromEcef(frame, wgs84ToEcef(latDeg, lonDeg, alt));
  return mapFromPlane(frame, planeFromWorld(frame, world));
}

/** quanti pixel di mappa si sposta un punto se sbaglio la quota di 1 metro. */
export function pixelsPerMeterOfHeight(frame) {
  return Math.abs(frame.camera.camUp[2]) / frame.mpp;
}

// ---------------------------------------------------------------------------
// UTM zona 30N (EPSG:25830) -> WGS84
//
// I bus di EMT non arrivano in lat/lon: arrivano in ETRS89 / UTM 30N, come
// x=723497 y=4370069. Serve l'inversa della Mercatore trasversa.
//
// ETRS89 e WGS84 non sono lo stesso datum: ETRS89 e' agganciato alla placca
// euroasiatica, che dal 1989 si e' spostata di ~2,5 cm l'anno, quindi oggi
// divergono di circa 80 cm. A 0,1 m/px fanno ~8 px: meno del rumore GPS di un
// autobus (metri), quindi non lo correggo, ma scritto qui perche' se un giorno
// questa mappa dovesse allinearsi al centimetro, questo e' il posto.
// ---------------------------------------------------------------------------

const A_GRS80 = 6378137.0;
const F_GRS80 = 1 / 298.257222101;
const E2_GRS80 = F_GRS80 * (2 - F_GRS80);
const K0 = 0.9996;
const FALSE_EASTING = 500000;
const LON0_ZONE30 = -3 * DEG;

export function utm30ToWgs84(easting, northing) {
  const e2 = E2_GRS80;
  const ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));

  const M = northing / K0;
  const mu = M / (A_GRS80 * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));

  const phi1 = mu
    + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
    + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
    + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);

  const sP = Math.sin(phi1), cP = Math.cos(phi1), tP = Math.tan(phi1);
  const C1 = ep2 * cP * cP;
  const T1 = tP * tP;
  const den = 1 - e2 * sP * sP;
  const N1 = A_GRS80 / Math.sqrt(den);
  const R1 = A_GRS80 * (1 - e2) / (den * Math.sqrt(den));
  const D = (easting - FALSE_EASTING) / (N1 * K0);

  const D2 = D * D, D4 = D2 * D2;
  const lat = phi1 - (N1 * tP / R1) * (
    D2 / 2
    - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D4 * D2 / 720
  );
  const lon = LON0_ZONE30 + (
    D
    - (1 + 2 * T1 + C1) * D2 * D / 6
    + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D4 * D / 120
  ) / cP;

  return { lat: lat / DEG, lon: lon / DEG };
}

/** Diretta, serve solo ai test: WGS84 -> UTM 30N. */
export function wgs84ToUtm30(latDeg, lonDeg) {
  const e2 = E2_GRS80;
  const ep2 = e2 / (1 - e2);
  const lat = latDeg * DEG, lon = lonDeg * DEG;
  const sL = Math.sin(lat), cL = Math.cos(lat), tL = Math.tan(lat);

  const N = A_GRS80 / Math.sqrt(1 - e2 * sL * sL);
  const T = tL * tL;
  const C = ep2 * cL * cL;
  const Araw = cL * (lon - LON0_ZONE30);

  const M = A_GRS80 * (
    (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256) * lat
    - (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * lat)
    + (15 * e2 * e2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * lat)
    - (35 * e2 ** 3 / 3072) * Math.sin(6 * lat)
  );

  const A2 = Araw * Araw;
  const easting = FALSE_EASTING + K0 * N * (
    Araw
    + (1 - T + C) * A2 * Araw / 6
    + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A2 * A2 * Araw / 120
  );
  const northing = K0 * (M + N * tL * (
    A2 / 2
    + (5 - T + 9 * C + 4 * C * C) * A2 * A2 / 24
    + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A2 * A2 * A2 / 720
  ));
  return { easting, northing };
}
