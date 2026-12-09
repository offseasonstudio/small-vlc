/**
 * serve.mjs — il server del viewer.
 *
 * Due radici, di proposito:
 *   out/viewer   i dati e la piramide, prodotti e non versionati
 *   src/viewer   il codice del viewer, versionato e modificabile a caldo
 * Cosi' si tocca un .js e si ricarica, senza passare da un passo di copia.
 *
 * Piu' un proxy sul feed EMT. Il geoportale ha CORS aperto, quindi il browser
 * potrebbe chiamarlo da solo; passare di qui serve ad altro: una cache breve
 * (il feed si rinfresca ogni ~30 s, inutile martellarlo a ogni visitatore) e
 * un punto solo dove gestire il feed che non risponde.
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';

const QUI = path.dirname(url.fileURLToPath(import.meta.url));
const DATI = path.resolve(QUI, '../out/viewer');
const CODICE = path.resolve(QUI, 'viewer');
const PORTA = Number(process.env.PORTA ?? 8731);

const TIPI = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.bin': 'application/octet-stream',
  '.dzi': 'application/xml', '.xml': 'application/xml',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png',
};

const EMT = 'https://geoportal.valencia.es/server/rest/services/EMT/Seguimiento_EMT/MapServer/384/query'
  + '?where=1%3D1&outFields=gid,linea,trayecto,fecha&returnGeometry=true&outSR=25830&f=json';

let cache = { quando: 0, corpo: null };
const CACHE_MS = 12_000;   // sotto il refresh del feed, ma non a vuoto

async function bus() {
  if (cache.corpo && Date.now() - cache.quando < CACHE_MS) return cache.corpo;
  const r = await fetch(EMT, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`EMT ha risposto ${r.status}`);
  const j = await r.json();
  const adesso = Date.now();

  /*
   * L'orologio del feed non e' affidabile. Misurato in giornata: alle 11:20
   * UTC i timestamp `fecha` stavano 58 minuti nel futuro -- ora locale scritta
   * come se fosse UTC -- e alle 12:24 erano corretti al secondo. Una
   * correzione fissa di un'ora andrebbe bene meta' del tempo e sbaglierebbe
   * di un'ora l'altra meta'.
   *
   * Quindi non si corregge: si misura. Lo scarto fra il nostro orologio e il
   * loro si stima dal timestamp piu' fresco (il bus che ha appena trasmesso
   * dovrebbe essere di adesso) e si sottrae. Se lo scarto e' assurdo, l'eta'
   * dei dati si dichiara ignota invece di inventarla.
   */
  const fecha = (j.features ?? []).map((f) => f.attributes.fecha).filter(Number.isFinite);
  const scartoOrologi = fecha.length ? Math.max(...fecha) - adesso : 0;
  const orologioStrano = Math.abs(scartoOrologi) > 5 * 60 * 1000;

  const eta = fecha.map((v) => (adesso - (v - scartoOrologi)) / 1000).sort((a, b) => a - b);
  const etaMediana = eta.length ? Math.round(eta[Math.floor(eta.length / 2)]) : null;

  const corpo = JSON.stringify({
    quando: adesso,
    etaMediana,            // secondi fra l'ora del bus e adesso, corretta dello scarto
    orologioStrano,        // se vero, il feed ha un orologio fuori di piu' di 5 minuti
    scartoOrologi,
    bus: (j.features ?? []).map((f) => ({
      gid: f.attributes.gid,
      linea: f.attributes.linea,
      verso: f.attributes.trayecto,
      quando: f.attributes.fecha - scartoOrologi,
      x: f.geometry.x, y: f.geometry.y,       // EPSG:25830
    })),
  });
  cache = { quando: Date.now(), corpo };
  return corpo;
}

http.createServer(async (req, res) => {
  const via = decodeURIComponent(req.url.split('?')[0]);

  if (via === '/api/bus') {
    try {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(await bus());
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ errore: String(e.message ?? e), bus: [] }));
    }
    return;
  }

  const rel = via === '/' ? 'index.html' : via.replace(/^\/+/, '');
  for (const radice of [CODICE, DATI]) {
    const p = path.resolve(radice, rel);
    if (!p.startsWith(radice)) continue;                 // niente risalite
    let b;
    try { b = await fsp.readFile(p); } catch { continue; }
    res.writeHead(200, { 'Content-Type': TIPI[path.extname(p)] ?? 'application/octet-stream' }).end(b);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' }).end('non cè');
}).listen(PORTA, () => console.log(`viewer su http://localhost:${PORTA}`));
