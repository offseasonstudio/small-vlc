/**
 * dzcrop.mjs — ritaglia una finestra dalla piramide Deep Zoom.
 *
 * Serve a verificare: l'intera a piena risoluzione (18816 x 13440) non la
 * tengo su disco, ma la piramide si', e per guardare se il Micalet sta dove
 * la matematica dice basta una finestra di 600 px.
 *
 * Geometria dei tile DZI, overlap 1: il tile (c,r) contiene i pixel
 * [c*256, (c+1)*256) piu' un bordo di 1 px sui lati che hanno un vicino.
 * Quindi l'origine del tile nell'immagine e' c*256 - (c > 0 ? 1 : 0).
 *
 * Due vincoli di sharp, imparati a spese nostre:
 *   - composite non accetta offset negativi, quindi la tela parte dal bordo
 *     dei tile interi, non dalla finestra richiesta;
 *   - extract viene applicato PRIMA di composite nella stessa catena, quindi
 *     comporre e poi ritagliare sono due stadi separati.
 */

import path from 'node:path';
import sharp from 'sharp';

export async function cropFromDz(filesDir, level, { left, top, width, height }, { tileSize = 256, overlap = 1 } = {}) {
  const c0 = Math.floor(left / tileSize);
  const r0 = Math.floor(top / tileSize);
  const c1 = Math.floor((left + width - 1) / tileSize);
  const r1 = Math.floor((top + height - 1) / tileSize);

  // origine della tela: il bordo sinistro/alto del primo tile
  const cx0 = c0 * tileSize - (c0 > 0 ? overlap : 0);
  const cy0 = r0 * tileSize - (r0 > 0 ? overlap : 0);

  const pezzi = [];
  let telaW = 0, telaH = 0;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const file = path.join(filesDir, String(level), `${c}_${r}.jpeg`);
      let img;
      try { img = await sharp(file); } catch { continue; }
      let buf, meta;
      try { buf = await img.toBuffer(); meta = await sharp(buf).metadata(); } catch { continue; }
      const ox = c * tileSize - (c > 0 ? overlap : 0) - cx0;
      const oy = r * tileSize - (r > 0 ? overlap : 0) - cy0;
      pezzi.push({ input: buf, left: ox, top: oy });
      telaW = Math.max(telaW, ox + meta.width);
      telaH = Math.max(telaH, oy + meta.height);
    }
  }
  if (!pezzi.length) throw new Error(`nessun tile per il livello ${level} in ${filesDir}`);

  const tela = await sharp({ create: { width: telaW, height: telaH, channels: 3, background: { r: 20, g: 18, b: 16 } } })
    .composite(pezzi)
    .png()
    .toBuffer();

  // la finestra chiesta puo' sporgere dai tile esistenti: taglia a quello che c'e'
  const rx = left - cx0, ry = top - cy0;
  const rw = Math.min(width, telaW - rx), rh = Math.min(height, telaH - ry);
  if (rw <= 0 || rh <= 0) throw new Error('finestra fuori dalla piramide');

  return sharp(tela).extract({ left: rx, top: ry, width: rw, height: rh });
}
