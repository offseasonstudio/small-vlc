/**
 * style-check.mjs — quanto il disegno sta sopra la foto.
 *
 * Il criterio che conta in questo progetto non e' "e' bello", ma: i bordi
 * dell'illustrazione cadono dove cadono i bordi della foto? Se no, i tile non
 * si ricuciono, la depth map non descrive piu' il disegno, e i veicoli del
 * livello vivo finiscono nel posto sbagliato.
 *
 * Misura: mappa di bordi (Sobel) di entrambe, poi cerca lo scorrimento globale
 * che le allinea meglio, e a quello scorrimento conta quanti bordi della foto
 * hanno un bordo del disegno entro `tol` pixel.
 */
import sharp from 'sharp';

async function edges(file, N) {
  const { data } = await sharp(file)
    .resize(N, N, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const mag = new Float32Array(N * N);
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const i = y * N + x;
      const gx = -data[i-N-1] - 2*data[i-1] - data[i+N-1] + data[i-N+1] + 2*data[i+1] + data[i+N+1];
      const gy = -data[i-N-1] - 2*data[i-N] - data[i-N+1] + data[i+N-1] + 2*data[i+N] + data[i+N+1];
      mag[i] = Math.hypot(gx, gy);
    }
  }
  // soglia sul percentile: tiene la stessa densita' di bordi in entrambe,
  // altrimenti un disegno molto contrastato "vince" senza essere allineato
  const sorted = Float32Array.from(mag).sort();
  const thr = sorted[Math.floor(sorted.length * 0.90)];
  const bin = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) bin[i] = mag[i] >= thr ? 1 : 0;
  return bin;
}

function dilate(bin, N, r) {
  const out = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!bin[y*N+x]) continue;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const yy = y+dy, xx = x+dx;
      if (yy >= 0 && yy < N && xx >= 0 && xx < N) out[yy*N+xx] = 1;
    }
  }
  return out;
}

export async function styleCheck(srcFile, outFile, { N = 1024, search = 10, tol = 3 } = {}) {
  const a = await edges(srcFile, N);          // foto
  const b = await edges(outFile, N);          // disegno
  const bFat = dilate(b, N, tol);

  let best = { dx: 0, dy: 0, score: -1 };
  for (let dy = -search; dy <= search; dy++) {
    for (let dx = -search; dx <= search; dx++) {
      let hit = 0, tot = 0;
      for (let y = search; y < N - search; y += 2) {
        for (let x = search; x < N - search; x += 2) {
          if (!a[y*N+x]) continue;
          tot++;
          if (bFat[(y+dy)*N + (x+dx)]) hit++;
        }
      }
      const score = hit / tot;
      if (score > best.score) best = { dx, dy, score, tot };
    }
  }
  // quanto migliora rispetto al caso "bordi a caso": densita' dei bordi dilatati
  let fat = 0; for (let i = 0; i < N*N; i++) fat += bFat[i];
  const chance = fat / (N*N);
  return { ...best, chance, lift: best.score / chance, N, tol,
           shiftPx: Math.hypot(best.dx, best.dy) * (2048 / N) };
}
