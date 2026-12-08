/**
 * stitch-chunk.mjs — ricuce tutti i tile di un chunk in una mappa sola.
 *
 * Tre idee che tengono in piedi il tutto:
 *
 * 1. Il colore si allinea PRIMA, su un bersaglio comune calcolato su tutti i
 *    tile. Un taglio non puo' nascondere uno stacco di palette.
 *
 * 2. Ogni tile viene dipinto in ordine di riga e colonna. Un tile sfuma solo
 *    sui lati verso i vicini gia' dipinti (sinistra e sopra) e resta opaco
 *    verso quelli che arriveranno dopo. Cosi' la composizione "sopra" di
 *    libvips produce esattamente la miscela lineare A*a + B*(1-a): se
 *    sfumassero entrambi, il tile sottostante entrerebbe al quadrato e il
 *    fondo trasparirebbe.
 *
 * 3. Non si alloca mai la mappa intera in memoria. Ogni tile diventa un PNG
 *    con canale alfa, e la composizione finale la fa libvips, che lavora a
 *    bande. La mappa e' 18816x13440: in RGB sarebbero 758 MB.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { labStats, applyLabTransfer, commonTarget, seamPath } from './stitch.mjs';

export async function stitchChunk(outDir, {
  pass = 'illustrated', mapPx = 2880, feather = 14, work = null, onStep = () => {},
} = {}) {
  const manifest = JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8'));
  const OVER = manifest.tile.overlapPx;
  const S = mapPx;
  const k = S / manifest.tile.drawnPx;            // pixel di mappa -> pixel del nostro canvas
  const over = Math.round(OVER * k);

  const grid = new Map();                          // "c,r" -> tile
  for (const t of manifest.tiles) {
    const [c, r] = t.id.split('_').map(Number);
    grid.set(`${c},${r}`, { ...t, c, r });
  }
  const tiles = [...grid.values()].sort((a, b) => a.r - b.r || a.c - b.c);
  const srcFile = (t) => path.join(outDir, pass, `${t.id}.png`);
  const tmp = work ?? path.join(outDir, '.stitch');
  await fs.mkdir(tmp, { recursive: true });

  /* ---- 1. colore ---- */
  onStep('colore: leggo le statistiche');
  const stats = [];
  for (const t of tiles) {
    const buf = await sharp(srcFile(t)).resize(S, S, { fit: 'fill' }).removeAlpha().raw().toBuffer();
    stats.push(labStats(buf, 23));
    await fs.writeFile(path.join(tmp, `${t.id}.raw`), buf);
  }
  const target = commonTarget(stats);
  onStep(`colore: bersaglio L ${target.mean[0].toFixed(1)} a ${target.mean[1].toFixed(1)} b ${target.mean[2].toFixed(1)}`);

  const spread = Math.max(...stats.map(s => s.mean[0])) - Math.min(...stats.map(s => s.mean[0]));
  onStep(`colore: i tile andavano da L ${Math.min(...stats.map(s=>s.mean[0])).toFixed(1)} a L ${Math.max(...stats.map(s=>s.mean[0])).toFixed(1)} (${spread.toFixed(1)} di scarto)`);

  for (let i = 0; i < tiles.length; i++) {
    const f = path.join(tmp, `${tiles[i].id}.raw`);
    const buf = await fs.readFile(f);
    applyLabTransfer(buf, stats[i], target);
    await fs.writeFile(f, buf);
  }

  /* ---- 2. tagli ---- */
  const raw = async (t) => fs.readFile(path.join(tmp, `${t.id}.raw`));
  const colStrip = (buf, x0) => {                   // striscia verticale, over x S
    const o = Buffer.alloc(over * S * 3);
    for (let y = 0; y < S; y++) buf.copy(o, y*over*3, (y*S + x0)*3, (y*S + x0 + over)*3);
    return o;
  };
  const rowStrip = (buf, y0) => {                   // striscia orizzontale, trasposta in over x S
    const o = Buffer.alloc(over * S * 3);
    for (let y = 0; y < over; y++) for (let x = 0; x < S; x++) {
      const s = ((y0 + y)*S + x)*3, d = (x*over + y)*3;
      o[d] = buf[s]; o[d+1] = buf[s+1]; o[d+2] = buf[s+2];
    }
    return o;
  };

  const seamL = new Map(), seamT = new Map();
  let nSeams = 0, disSum = 0;
  for (const t of tiles) {
    const L = grid.get(`${t.c-1},${t.r}`), T = grid.get(`${t.c},${t.r-1}`);
    if (L) {
      const a = colStrip(await raw(L), S - over), b = colStrip(await raw(t), 0);
      const p = seamPath(a, b, over, S);
      seamL.set(t.id, p);
      let d = 0; for (let y = 0; y < S; y++) { const i=(y*over+p[y])*3; d += (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]))/3; }
      disSum += d / S; nSeams++;
    }
    if (T) {
      const a = rowStrip(await raw(T), S - over), b = rowStrip(await raw(t), 0);
      const p = seamPath(a, b, over, S);
      seamT.set(t.id, p);
      let d = 0; for (let x = 0; x < S; x++) { const i=(x*over+p[x])*3; d += (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]))/3; }
      disSum += d / S; nSeams++;
    }
    onStep(`tagli: ${nSeams}`, true);
  }
  const disMean = nSeams ? disSum / nSeams : 0;
  onStep(`tagli: ${nSeams} giunzioni, disaccordo medio lungo i tagli ${disMean.toFixed(1)}/255`);

  /* ---- 3. maschere ---- */
  const F = feather;
  const cut = [];
  for (const t of tiles) {
    const buf = await raw(t);
    const rgba = Buffer.alloc(S * S * 4);
    const pL = seamL.get(t.id), pT = seamT.get(t.id);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        let a = 1;
        if (pL && x < over)  a = Math.min(a, Math.max(0, Math.min(1, (x - (pL[y] - F/2)) / F)));
        if (pT && y < over)  a = Math.min(a, Math.max(0, Math.min(1, (y - (pT[x] - F/2)) / F)));
        const s = (y*S + x)*3, d = (y*S + x)*4;
        rgba[d] = buf[s]; rgba[d+1] = buf[s+1]; rgba[d+2] = buf[s+2];
        rgba[d+3] = Math.round(a * 255);
      }
    }
    const f = path.join(tmp, `${t.id}.png`);
    await sharp(rgba, { raw: { width: S, height: S, channels: 4 } }).png({ compressionLevel: 3 }).toFile(f);
    cut.push({ input: f, left: Math.round(t.rect.x * k), top: Math.round(t.rect.y * k) });
    onStep(`maschere: ${cut.length}/${tiles.length}`, true);
  }
  for (const t of tiles) await fs.rm(path.join(tmp, `${t.id}.raw`), { force: true });

  return { composite: cut, tilePx: S, W: Math.round(manifest.frame.W * k), H: Math.round(manifest.frame.H * k), disMean, nSeams, tmp };
}
