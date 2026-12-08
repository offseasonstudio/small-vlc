/**
 * mosaic.mjs — mette insieme i tile in un'unica immagine ridotta, per guardare
 * il chunk nel suo insieme.
 *
 * NON e' la ricucitura vera: qui i tile si sovrappongono e basta, l'ultimo
 * copre il precedente. Serve a giudicare l'inquadratura e la copertura, non a
 * produrre la mappa. Il taglio sulla linea di minimo disaccordo e' la Fase 3.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

export async function mosaic(outDir, { pass = 'color', scale = 8, out = null } = {}) {
  const manifest = JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8'));
  const W = Math.round(manifest.frame.W / scale);
  const H = Math.round(manifest.frame.H / scale);
  const tilePx = Math.round(manifest.tile.drawnPx / scale);

  const layers = [];
  const missing = [];
  for (const t of manifest.tiles) {
    const file = path.join(outDir, pass, `${t.id}.png`);
    try { await fs.access(file); } catch { missing.push(t.id); continue; }
    // i passaggi dati sono numeri, non colori: per guardarli serve una resa
    const buf = pass === 'color'
      ? await sharp(file).resize(tilePx, tilePx, { kernel: 'lanczos3' }).toBuffer()
      : await sharp(file).resize(tilePx, tilePx, { kernel: 'nearest' }).toBuffer();
    layers.push({ input: buf, left: Math.round(t.rect.x / scale), top: Math.round(t.rect.y / scale) });
  }

  const file = out ?? path.join(outDir, `mosaic-${pass}-1-${scale}.jpg`);
  await sharp({ create: { width: W, height: H, channels: 3, background: { r: 10, g: 12, b: 14 } } })
    .composite(layers)
    .jpeg({ quality: 88 })
    .toFile(file);

  return { file, width: W, height: H, placed: layers.length, missing };
}
