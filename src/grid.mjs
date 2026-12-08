/**
 * grid.mjs — dall area geografica alla griglia di tile, e da ogni tile ai
 * parametri della camera ortografica che lo inquadra.
 *
 * La griglia vive nei PIXEL DI MAPPA, non in lat/lon: e' ruotata rispetto al
 * nord (di azimuth) e quindi un rettangolo di tile non e' un rettangolo di
 * latitudini. Per questo l area di interesse viene proiettata in pixel di mappa
 * e i tile che non la toccano vengono scartati.
 */

import { makeFrame, fitMap, worldFromEcef, wgs84ToEcef, planeFromWorld, mapFromPlane, planeFromMap } from './geo.mjs';

/** Inviluppo convesso, monotone chain di Andrew. */
function convexHull(pts) {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (src) => {
    const out = [];
    for (const q of src) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    return out;
  };
  const lower = half(p), upper = half([...p].reverse());
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

const pointInPoly = (x, y, poly) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

const segsCross = (a, b, c, d) => {
  const s = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return s(a, b, c) !== s(a, b, d) && s(c, d, a) !== s(c, d, b);
};

function rectHitsPoly(x0, y0, x1, y1, poly) {
  for (const p of poly) if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) return true;
  const corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  for (const c of corners) if (pointInPoly(c.x, c.y, poly)) return true;
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    for (let j = 0, k = poly.length - 1; j < poly.length; k = j++) {
      if (segsCross(a, b, poly[k], poly[j])) return true;
    }
  }
  return false;
}

/**
 * Proietta l area di interesse in pixel di mappa, considerando tutta la gamma
 * di quote. Serve l inviluppo convesso perche' lo stesso punto a terra e in
 * cima a un edificio cade in due pixel diversi, e l area utile e' l unione.
 */
export function aoiToMapPolygon(frame, aoi, altRange) {
  const pts = [];
  for (const p of aoi) {
    for (const alt of altRange) {
      const w = worldFromEcef(frame, wgs84ToEcef(p.lat, p.lon, alt));
      pts.push(mapFromPlane(frame, planeFromWorld(frame, w)));
    }
  }
  return convexHull(pts);
}

/** Costruisce il frame della citta' dimensionato su un chunk. */
export function buildFrame(cityConfig, chunkId) {
  const chunk = cityConfig.chunks.find((c) => c.id === chunkId);
  if (!chunk) throw new Error(`chunk sconosciuto: ${chunkId}. Disponibili: ${cityConfig.chunks.map(c => c.id).join(', ')}`);

  const { drawnPx, overlapPx } = cityConfig.tile;
  const stride = drawnPx - overlapPx;

  const frame = makeFrame({
    anchor: cityConfig.anchor,
    azimuth: cityConfig.azimuth,
    tilt: cityConfig.tilt,
    mpp: cityConfig.mpp,
  });
  // allineare a `stride` fa combaciare la griglia con il bordo della mappa
  fitMap(frame, chunk.aoi, { altRange: cityConfig.altRange, padPx: overlapPx, align: stride });
  return { frame, chunk, stride };
}

/**
 * La griglia. Ogni tile porta:
 *   col, row, id
 *   rect   { x, y, w, h } in pixel di mappa disegnata (include la sovrapposizione)
 *   camera parametri per la camera ortografica obliqua (colore + profondita')
 *   nadir  parametri per la camera ortografica dall alto (height map)
 */
export function buildGrid(cityConfig, chunkId) {
  const { frame, chunk, stride } = buildFrame(cityConfig, chunkId);
  const { drawnPx, renderPx } = cityConfig.tile;
  const poly = aoiToMapPolygon(frame, chunk.aoi, cityConfig.altRange);

  const cols = Math.max(1, Math.ceil((frame.width - (drawnPx - stride)) / stride));
  const rows = Math.max(1, Math.ceil((frame.height - (drawnPx - stride)) / stride));

  const groundMeters = drawnPx * frame.mpp;      // lato del tile a terra, in metri
  const backoff = 20000;                          // quanto arretrare la camera, metri
  const depthSpan = 40000;                        // profondita' del volume di vista

  const tiles = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = col * stride, y = row * stride;
      const x1 = x + drawnPx, y1 = y + drawnPx;
      if (!rectHitsPoly(x, y, x1, y1, poly)) continue;

      // il rettangolo del tile nel piano della camera, in metri
      const a = planeFromMap(frame, { x, y });        // alto-sinistra
      const b = planeFromMap(frame, { x: x1, y: y1 }); // basso-destra
      const uc = (a.u + b.u) / 2, vc = (a.v + b.v) / 2;
      const halfU = Math.abs(b.u - a.u) / 2, halfV = Math.abs(a.v - b.v) / 2;

      const { fwd, right, camUp } = frame.camera;
      // il centro del tile sul piano d = 0, poi arretrato lungo -fwd
      const center = [
        uc * right[0] + vc * camUp[0],
        uc * right[1] + vc * camUp[1],
        uc * right[2] + vc * camUp[2],
      ];
      const eye = [
        center[0] - fwd[0] * backoff,
        center[1] - fwd[1] * backoff,
        center[2] - fwd[2] * backoff,
      ];

      tiles.push({
        id: `${col}_${row}`,
        col, row,
        rect: { x, y, w: drawnPx, h: drawnPx },
        groundMeters,
        camera: {
          eye, target: center, up: camUp,
          halfU, halfV,
          near: backoff - depthSpan / 2,
          far: backoff + depthSpan / 2,
          renderPx,
        },
        // Height map: camera dall ALTO, non obliqua. Dal nadir la superficie
        // vista sopra una strada E' la strada, quindi le quote stradali sono
        // corrette; sopra un edificio si legge il tetto, ma le quote si
        // campionano solo lungo gli assi stradali.
        nadir: {
          // stesso rettangolo, ma in pianta: serve l estensione in est/nord
          renderPx,
        },
      });
    }
  }

  return { frame, chunk, grid: { cols, rows, stride, tiles }, poly };
}

/**
 * Per la height map serve la pianta del chunk, non il rettangolo obliquo.
 * Restituisce il bounding box in metri est/nord che contiene tutta l area,
 * e lo taglia in tile quadrati con la stessa risoluzione del render.
 */
export function buildNadirGrid(cityConfig, chunkId, opts = {}) {
  const metersPerTile = opts.metersPerTile
    ?? cityConfig.nadirMetersPerTile
    ?? cityConfig.tile.drawnPx * cityConfig.mpp;
  const { frame, chunk } = buildFrame(cityConfig, chunkId);
  let eLo = Infinity, eHi = -Infinity, nLo = Infinity, nHi = -Infinity;
  for (const p of chunk.aoi) {
    const w = worldFromEcef(frame, wgs84ToEcef(p.lat, p.lon, 0));
    eLo = Math.min(eLo, w[0]); eHi = Math.max(eHi, w[0]);
    nLo = Math.min(nLo, w[1]); nHi = Math.max(nHi, w[1]);
  }
  // margine: la vista obliqua pesca terreno oltre il bordo dell area
  const pad = 400;
  eLo -= pad; eHi += pad; nLo -= pad; nHi += pad;

  const cols = Math.ceil((eHi - eLo) / metersPerTile);
  const rows = Math.ceil((nHi - nLo) / metersPerTile);
  const px = cityConfig.tile.renderPx;

  const tiles = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const e0 = eLo + col * metersPerTile, n1 = nHi - row * metersPerTile;
      tiles.push({
        id: `h${col}_${row}`,
        col, row,
        east: [e0, e0 + metersPerTile],
        north: [n1 - metersPerTile, n1],
        camera: {
          eye: [e0 + metersPerTile / 2, n1 - metersPerTile / 2, 20000],
          target: [e0 + metersPerTile / 2, n1 - metersPerTile / 2, 0],
          up: [0, 1, 0],
          halfU: metersPerTile / 2,
          halfV: metersPerTile / 2,
          near: 1,
          far: 40000,
          renderPx: px,
        },
      });
    }
  }
  return { frame, origin: { eLo, nHi }, metersPerTile, cols, rows, tiles,
           mpp: metersPerTile / px };
}
