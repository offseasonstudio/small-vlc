/**
 * render.mjs — il driver. Apre un Chromium headless con WebGL, carica la scena,
 * e per ogni tile della griglia produce i tre passaggi.
 *
 * Una lezione presa da Small SF e incorporata qui: il browser rimpicciolisce
 * silenziosamente le immagini oltre una certa dimensione. Per questo non
 * esiste nessun render "di tutta la citta'": ogni passaggio e' un tile piccolo,
 * scritto su disco subito, e la ricucitura avviene fuori dal browser.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { startServer } from './server.mjs';
import { serializeFrame } from './geo.mjs';
import { buildGrid, buildNadirGrid } from './grid.mjs';
import { claimSession, formatUsage } from './budget.mjs';

// Parametri di codifica dei passaggi dati. Finiscono nel manifest: senza questi
// numeri i PNG di depth e height sono byte senza significato.
export const ENCODING = {
  depth: { offsetMeters: 16384, unitsPerMeter: 100, note: 'cm, centrato su 16384 m: copre +/- 16 km lungo fwd' },
  height: { offsetMeters: 1024, unitsPerMeter: 100, note: 'cm, centrato su 1024 m: copre quote da -1024 a +166000 m' },
};

const decode = (r, g, b, enc) => ((r << 16) | (g << 8) | b) / enc.unitsPerMeter - enc.offsetMeters;

async function launch({ headed = false } = {}) {
  return chromium.launch({
    headless: !headed,
    args: [
      '--use-angle=metal',
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--enable-gpu-rasterization',
      '--disable-dev-shm-usage',
      '--max-old-space-size=8192',
    ],
  });
}

async function openPage(browser, port, renderPx) {
  const page = await browser.newPage({
    viewport: { width: Math.min(renderPx, 2048), height: Math.min(renderPx, 2048) },
    deviceScaleFactor: 1,
  });
  page.on('console', (m) => {
    const t = m.text();
    if (/error|fail|warn/i.test(t)) console.error(`  [browser] ${t}`);
  });
  page.on('pageerror', (e) => console.error(`  [browser] ${e.message}`));
  await page.goto(`http://127.0.0.1:${port}/src/page/render.html`, { waitUntil: 'load' });
  await page.waitForFunction('window.__SMALL_READY__ === true', { timeout: 30000 });
  return page;
}

/** Verifica che WebGL funzioni headless e che la codifica dei dati sia esatta. */
export async function doctor({ root, headed = false } = {}) {
  const srv = await startServer(root);
  const browser = await launch({ headed });
  try {
    const page = await openPage(browser, srv.port, 512);
    await page.evaluate(() => window.SMALL.init({ renderPx: 512, synthetic: true }));
    const res = await page.evaluate(() => window.SMALL.selfTest());
    return res;
  } finally {
    await browser.close();
    await srv.close();
  }
}

/**
 * Renderizza un chunk.
 *
 * opts.passes  quali passaggi fare: ['color','depth','height']
 * opts.only    lista di id di tile, per provare su pochi
 * opts.synthetic  usa la citta' finta invece dei 3D Tiles di Google
 */
export async function renderChunk(cityConfig, chunkId, opts = {}) {
  const {
    root, apiKey, synthetic = false, passes = ['color', 'depth', 'height'],
    only = null, outDir = 'out', headed = false, errorTarget = 2, limit = Infinity,
    cap = 300, scenaUrl = null, onlyNadir = null,
  } = opts;
  // con la scena dai dati aperti non serve Google, e non si consuma nulla
  const google = !synthetic && !scenaUrl;

  if (google && !apiKey) {
    throw new Error(
      'Manca la chiave di Google.\n' +
      '  Serve una API key con il "Map Tiles API" abilitato.\n' +
      '  Passala in GOOGLE_MAPS_API_KEY, oppure usa --synthetic per provare la\n' +
      '  pipeline su una citta finta, senza chiave e senza spendere nulla.'
    );
  }

  const { frame, grid, chunk } = buildGrid(cityConfig, chunkId);
  const nadir = buildNadirGrid(cityConfig, chunkId);

  // Una sola sessione Google per esecuzione: il browser si apre una volta e
  // tutti i tile passano da li'. Il conto si registra PRIMA di aprire, cosi'
  // il tetto blocca sul nascere invece che a cose fatte.
  const usageFile = path.join(root, outDir, 'usage.json');
  let usage = null;
  if (google) {
    usage = claimSession(usageFile, { cap, note: `${chunkId} ${passes.join('+')}${only ? ` only=${only.join(',')}` : ''}` });
    console.log(`  consumo: sessione ${usage.sessions}/${cap} del mese, ne restano ${usage.freeTierRemaining} nella fascia gratuita`);
  }
  const base = path.join(root, outDir, chunkId);
  for (const d of ['color', 'depth', 'height']) await fs.mkdir(path.join(base, d), { recursive: true });

  const srv = await startServer(root);
  const browser = await launch({ headed });
  const report = { chunk: chunkId, tiles: [], heightTiles: [], started: new Date().toISOString() };

  try {
    const page = await openPage(browser, srv.port, cityConfig.tile.renderPx);
    const mode = await page.evaluate(
      (o) => window.SMALL.init(o),
      { renderPx: cityConfig.tile.renderPx, synthetic, apiKey, errorTarget, frame: serializeFrame(frame), scenaUrl },
    );
    console.log(`  sorgente: ${mode.mode}`);

    const check = await page.evaluate(() => window.SMALL.selfTest());
    if (!check.encodeProbe.ok) {
      throw new Error(`la codifica dei dati non torna: ${JSON.stringify(check.encodeProbe)}`);
    }
    console.log(`  GPU: ${check.renderer}  codifica: esatta`);

    // --- passaggi obliqui: colore e profondita' ---
    let todo = grid.tiles;
    if (only) todo = todo.filter((t) => only.includes(t.id));
    todo = todo.slice(0, limit);

    for (const [i, tile] of todo.entries()) {
      const t0 = Date.now();
      await page.evaluate((c) => window.SMALL.setCamera(c), tile.camera);
      const settled = await page.evaluate(() => window.SMALL.settle({}));

      const wrote = {};
      if (passes.includes('color')) {
        wrote.color = await writePass(page, 'color', null, 0, 0, path.join(base, 'color', `${tile.id}.png`));
      }
      if (passes.includes('depth')) {
        wrote.depth = await writePass(
          page, 'depth', frame.camera.fwd,
          ENCODING.depth.offsetMeters, ENCODING.depth.unitsPerMeter,
          path.join(base, 'depth', `${tile.id}.png`),
        );
      }
      const row = {
        id: tile.id, col: tile.col, row: tile.row, rect: tile.rect,
        loaded: settled.stable, loadMs: settled.ms, visible: settled.visible, ms: Date.now() - t0, ...wrote,
      };
      if (settled.errors?.length) row.errors = settled.errors;
      report.tiles.push(row);
      console.log(
        `  [${i + 1}/${todo.length}] tile ${tile.id}` +
        `  ${settled.stable ? 'caricato' : 'TIMEOUT'} in ${settled.ms}ms` +
        `  ${settled.visible ?? 0} tile visibili` +
        `  ${wrote.color ? `colore ${(wrote.color.bytes / 1024 / 1024).toFixed(1)}MB` : ''}` +
        `  ${wrote.color?.blank ? '[VUOTO]' : ''}`,
      );
    }

    // --- passaggio dall alto: height map ---
    if (passes.includes('height')) {
      const hTodo = (onlyNadir ? nadir.tiles.filter((t) => onlyNadir.includes(t.id)) : nadir.tiles)
        .slice(0, limit === Infinity ? Infinity : Math.max(4, limit));
      for (const [i, t] of hTodo.entries()) {
        await page.evaluate((c) => window.SMALL.setCamera(c), t.camera);
        const settled = await page.evaluate(() => window.SMALL.settle({}));
        const w = await writePass(
          page, 'height', [0, 0, 1],
          ENCODING.height.offsetMeters, ENCODING.height.unitsPerMeter,
          path.join(base, 'height', `${t.id}.png`),
        );
        report.heightTiles.push({ id: t.id, east: t.east, north: t.north, loaded: settled.stable, ...w });
        console.log(`  [height ${i + 1}/${hTodo.length}] ${t.id} ${settled.stable ? 'ok' : 'TIMEOUT'}`);
      }
    }

    report.browserLog = await page.evaluate(() => window.SMALL.logs());
  } finally {
    await browser.close();
    await srv.close();
  }

  // --- manifest: tutto quello che serve a chi legge questi file dopo ---
  const manifest = {
    chunk: chunkId, label: chunk.label,
    generated: new Date().toISOString(),
    source: synthetic ? 'synthetic' : scenaUrl ? 'opendata (Catastro, IGN MDT, PNOA)' : 'google-photorealistic-3d-tiles',
    frame: serializeFrame(frame),
    tile: cityConfig.tile,
    grid: { cols: grid.cols, rows: grid.rows, stride: grid.stride, count: grid.tiles.length },
    tiles: grid.tiles.map((t) => ({ id: t.id, col: t.col, row: t.row, rect: t.rect })),
    nadir: {
      origin: nadir.origin, metersPerTile: nadir.metersPerTile,
      mpp: nadir.mpp, cols: nadir.cols, rows: nadir.rows,
      tiles: nadir.tiles.map((t) => ({ id: t.id, east: t.east, north: t.north })),
    },
    encoding: ENCODING,
  };
  await fs.writeFile(path.join(base, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await fs.writeFile(path.join(base, 'report.json'), JSON.stringify(report, null, 2));
  report.usage = usage;
  if (google) console.log(`  ${formatUsage(usageFile, cap)}`);
  return { manifest, report, outDir: base };
}

/** Renderizza un passaggio, scrive il PNG, e torna qualche statistica utile. */
async function writePass(page, pass, axis, offset, scale, file) {
  const b64 = await page.evaluate(
    ([p, a, o, s]) => window.SMALL.renderPass(p, a ?? [0, 0, 1], o, s),
    [pass, axis, offset, scale],
  );
  const buf = Buffer.from(b64, 'base64');
  await fs.writeFile(file, buf);
  const stats = await sharp(buf).stats();
  const mean = stats.channels.reduce((a, c) => a + c.mean, 0) / stats.channels.length;
  const stdev = stats.channels.reduce((a, c) => a + c.stdev, 0) / stats.channels.length;
  return { file: path.basename(file), bytes: buf.length, mean: +mean.toFixed(2),
           stdev: +stdev.toFixed(2), blank: stdev < 0.5 };
}

export { decode };
