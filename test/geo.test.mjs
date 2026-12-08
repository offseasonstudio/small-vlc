import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wgs84ToEcef, ecefToWgs84, makeFrame, worldFromEcef, ecefFromWorld,
  planeFromWorld, mapFromLatLon, fitMap, worldOnSurface,
} from '../src/geo.mjs';

const ANCHOR = { lat: 39.4740, lon: -0.3770, alt: 0 };
const CFG = { anchor: ANCHOR, azimuth: 315, tilt: 45, mpp: 0.1 };

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

test('ECEF: andata e ritorno sotto il millimetro', () => {
  for (const p of [ANCHOR, { lat: 0, lon: 0, alt: 0 }, { lat: -33.9, lon: 151.2, alt: 85 }, { lat: 78.2, lon: 15.6, alt: -12 }]) {
    const back = ecefToWgs84(wgs84ToEcef(p.lat, p.lon, p.alt));
    assert.ok(Math.abs(back.lat - p.lat) < 1e-9, `lat ${back.lat} vs ${p.lat}`);
    assert.ok(Math.abs(back.lon - p.lon) < 1e-9, `lon ${back.lon} vs ${p.lon}`);
    assert.ok(Math.abs(back.alt - p.alt) < 1e-3, `alt ${back.alt} vs ${p.alt}`);
  }
});

test('la base della camera e ortonormale e destrorsa', () => {
  const { right, camUp, fwd } = makeFrame(CFG).camera;
  for (const v of [right, camUp, fwd]) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-12);
  assert.ok(Math.abs(dot(right, camUp)) < 1e-12);
  assert.ok(Math.abs(dot(right, fwd)) < 1e-12);
  assert.ok(Math.abs(dot(camUp, fwd)) < 1e-12);
  assert.ok(camUp[2] > 0, 'camUp deve puntare verso il cielo');
  assert.ok(fwd[2] < 0, 'la camera guarda verso il basso');
});

test("l'ancora e l'origine del frame locale", () => {
  const f = makeFrame(CFG);
  const w = worldFromEcef(f, wgs84ToEcef(ANCHOR.lat, ANCHOR.lon, 0));
  assert.ok(Math.hypot(...w) < 1e-6);
  const p = planeFromWorld(f, w);
  assert.ok(Math.abs(p.u) < 1e-6 && Math.abs(p.v) < 1e-6 && Math.abs(p.d) < 1e-6);
});

test('il frame locale e metrico: 100 m a est sono 100 m', () => {
  const f = makeFrame(CFG);
  const ecef = ecefFromWorld(f, [100, 0, 0]);
  const back = worldFromEcef(f, ecef);
  assert.ok(Math.abs(back[0] - 100) < 1e-6);
  // e corrisponde a uno spostamento reale verso est
  const ll = ecefToWgs84(ecef);
  assert.ok(ll.lon > ANCHOR.lon, 'est deve aumentare la longitudine');
  assert.ok(Math.abs(ll.lat - ANCHOR.lat) < 1e-5, 'est non deve cambiare la latitudine');
});

test('a 45 gradi, salire di 1 m e allontanarsi di 1 m spostano uguale sullo schermo', () => {
  const f = makeFrame(CFG);
  f.uMin = -1000; f.vMax = 1000;
  const { fwd } = f.camera;
  const base = { u: 0, v: 0 };

  // un metro piu in alto
  const upPt = planeFromWorld(f, [0, 0, 1]);
  // un metro piu lontano lungo la direzione orizzontale di vista
  const h = [fwd[0], fwd[1], 0];
  const hn = Math.hypot(h[0], h[1]);
  const awayPt = planeFromWorld(f, [h[0] / hn, h[1] / hn, 0]);

  assert.ok(Math.abs(upPt.v - awayPt.v) < 1e-12,
    `salire (${upPt.v}) e allontanarsi (${awayPt.v}) devono dare lo stesso spostamento verticale`);
  assert.ok(upPt.v > base.v, 'entrambi muovono il punto verso l alto sullo schermo');
  // e a 45 gradi quello spostamento e' sin(45) = 0.7071 m
  assert.ok(Math.abs(upPt.v - Math.SQRT1_2) < 1e-12);
});

test('la scala: 1 metro = 1/mpp pixel', () => {
  const f = makeFrame(CFG);
  f.uMin = 0; f.vMax = 0;
  const a = planeFromWorld(f, [0, 0, 0]);
  const b = planeFromWorld(f, [f.camera.right[0] * 10, f.camera.right[1] * 10, 0]);
  assert.ok(Math.abs((b.u - a.u) - 10) < 1e-9);
  assert.ok(Math.abs(10 / CFG.mpp - 100) < 1e-9, 'a mpp 0.1 dieci metri sono 100 px');
});

test('fitMap tiene dentro tutta l area, edifici alti compresi', () => {
  const f = makeFrame(CFG);
  const aoi = [
    { lat: 39.4680, lon: -0.3860 }, { lat: 39.4810, lon: -0.3860 },
    { lat: 39.4810, lon: -0.3680 }, { lat: 39.4680, lon: -0.3680 },
  ];
  fitMap(f, aoi, { altRange: [-20, 120], padPx: 64, align: 16 });
  assert.ok(f.width > 0 && f.height > 0);
  assert.ok(f.width % 16 === 0 && f.height % 16 === 0, 'dimensioni allineate alla griglia');
  for (const p of aoi) {
    for (const alt of [-20, 0, 60, 120]) {
      const m = mapFromLatLon(f, p.lat, p.lon, alt);
      assert.ok(m.x >= 0 && m.x <= f.width, `x ${m.x} fuori da 0..${f.width}`);
      assert.ok(m.y >= 0 && m.y <= f.height, `y ${m.y} fuori da 0..${f.height}`);
    }
  }
});

test('worldOnSurface ritrova il punto di partenza data la sua quota', () => {
  const f = makeFrame(CFG);
  fitMap(f, [
    { lat: 39.4680, lon: -0.3860 }, { lat: 39.4810, lon: -0.3860 },
    { lat: 39.4810, lon: -0.3680 }, { lat: 39.4680, lon: -0.3680 },
  ], { altRange: [-20, 120] });

  // terreno finto ma non piatto: in pendenza, con una gobba, per costringere
  // l iterazione a lavorare davvero invece di indovinare al primo colpo
  const groundZ = (wx, wy) => 12 + 0.004 * wx + 0.002 * wy + 6 * Math.sin(wx / 400);

  for (const start of [[250, -180], [-600, 420], [0, 0], [900, 900]]) {
    const startWorld = [start[0], start[1], groundZ(start[0], start[1])];
    const p = planeFromWorld(f, startWorld);
    const m = { x: (p.u - f.uMin) / f.mpp, y: (f.vMax - p.v) / f.mpp };

    const got = worldOnSurface(f, m, groundZ);
    assert.ok(got, 'deve trovare una soluzione');
    const err = Math.hypot(
      got.world[0] - startWorld[0], got.world[1] - startWorld[1], got.world[2] - startWorld[2]);
    assert.ok(err < 0.05, `da ${start}: errore ${err.toFixed(4)} m, atteso sotto 5 cm`);
  }
});

test('worldOnSurface si arrende se la quota non e nota', () => {
  const f = makeFrame(CFG);
  fitMap(f, [{ lat: 39.47, lon: -0.38 }, { lat: 39.48, lon: -0.37 }], { altRange: [0, 50] });
  assert.equal(worldOnSurface(f, { x: 10, y: 10 }, () => null), null);
  assert.equal(worldOnSurface(f, { x: 10, y: 10 }, () => NaN), null);
});

