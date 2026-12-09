/**
 * graph.js — il grafo stradale nel browser: caricamento e strato di verifica.
 *
 * Lo strato di verifica (tasto G, o ?grafo=1 nell'indirizzo) disegna ogni
 * arco sopra l'illustrazione col colore del suo regime. Serve a rispondere a
 * una sola domanda, guardando: gli archi stanno sulle strade disegnate?
 *
 * ATTENZIONE a come si legge, perche' ci sono cascato: a 45 gradi un palazzo
 * nasconde la strada dietro di se', e una linea a quota del suolo per una
 * strada nascosta appare SOPRA il palazzo, come se tagliasse l'isolato. E' lo
 * stesso fenomeno del bus sul tetto. Per questo gli archi si disegnano con
 * l'occlusione: pieni dove la strada si vede, tenui dove e' coperta. Sono le
 * parti piene a dover stare in strada.
 *
 * La proiezione e' stata verificata a parte, senza occlusione: il depth
 * obliquo ricostruito col frame combacia col render nadirale a traslazione
 * (0, 0, 0) in tutti i settori della mappa, 66% dei punti entro 1 m.
 */

export async function caricaGrafo(url = 'graph.json') {
  const g = await fetch(url).then((r) => r.json());
  const C = g.classi;
  const n = g.archi.a.length;
  // adiacenza per nodo: [arco, verso] dove verso=+1 se si percorre a->b
  g.uscenti = new Map();
  const aggiungi = (v, e, verso) => { if (!g.uscenti.has(v)) g.uscenti.set(v, []); g.uscenti.get(v).push([e, verso]); };
  for (let e = 0; e < n; e++) { aggiungi(g.archi.a[e], e, +1); aggiungi(g.archi.b[e], e, -1); }
  g.n = n;
  g.C = C;
  return g;
}

/** colore del regime di un arco, per lo strato di verifica */
function colore(g, e) {
  const c = g.archi.cls[e], C = g.C;
  if (c & C.AUTO_RETE) return (c & C.LIMITATO) ? '#e0a020' : '#e8552f';   // carrabile, nel circuito
  if (c & C.AUTO) return '#9b4dca';                                        // carrabile ma fuori circuito
  if (c & C.BUS) return '#2f7de8';                                         // solo bus
  return '#2e9e5b';                                                        // pedoni e bici
}

export function disegnaGrafo(ctx, g, suSchermo, w, h, scala, visibilita = () => 1) {
  const { a, dir, p0, pn } = g.archi;
  const X = g.vertici.x, Y = g.vertici.y, Dp = g.vertici.d;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const spessore = Math.max(1.5, Math.min(5, 40 * scala));
  for (let e = 0; e < g.n; e++) {
    let visibile = false;
    for (let k = 0; k < pn[e]; k++) {
      const v = g.punti[p0[e] + k];
      const q = suSchermo(X[v], Y[v]);
      if (q.x > -50 && q.y > -50 && q.x < w + 50 && q.y < h + 50) { visibile = true; break; }
    }
    if (!visibile) continue;
    // a pezzetti di ~3 m di mappa, ognuno con la sua visibilita'
    const col = colore(g, e);
    for (let k = 1; k < pn[e]; k++) {
      const va = g.punti[p0[e] + k - 1], vb = g.punti[p0[e] + k];
      const lungo = Math.hypot(X[vb] - X[va], Y[vb] - Y[va]);
      const n = Math.max(1, Math.round(lungo / 30));
      for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n, tm = (t0 + t1) / 2;
        const x = X[va] + (X[vb] - X[va]) * tm, y = Y[va] + (Y[vb] - Y[va]) * tm, d = Dp[va] + (Dp[vb] - Dp[va]) * tm;
        const vis = visibilita(x, y, d);
        const qa = suSchermo(X[va] + (X[vb] - X[va]) * t0, Y[va] + (Y[vb] - Y[va]) * t0);
        const qb = suSchermo(X[va] + (X[vb] - X[va]) * t1, Y[va] + (Y[vb] - Y[va]) * t1);
        ctx.beginPath(); ctx.moveTo(qa.x, qa.y); ctx.lineTo(qb.x, qb.y);
        if (vis > 0.9) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = '#ffffffaa'; ctx.lineWidth = spessore + 2; ctx.stroke();
          ctx.strokeStyle = col; ctx.lineWidth = spessore; ctx.stroke();
        } else {
          ctx.globalAlpha = 0.35; ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, spessore * 0.5); ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    // freccia a meta' arco per i sensi unici
    if (dir[e] !== 0 && pn[e] >= 2) {
      const m = Math.floor((pn[e] - 1) / 2);
      const va = g.punti[p0[e] + m], vb = g.punti[p0[e] + m + 1];
      const qa = suSchermo(X[va], Y[va]), qb = suSchermo(X[vb], Y[vb]);
      if (Math.hypot(qb.x - qa.x, qb.y - qa.y) < 14) continue;
      let ang = Math.atan2(qb.y - qa.y, qb.x - qa.x);
      if (dir[e] < 0) ang += Math.PI;
      const cx = (qa.x + qb.x) / 2, cy = (qa.y + qb.y) / 2, L = spessore * 2.4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * L, cy + Math.sin(ang) * L);
      ctx.lineTo(cx + Math.cos(ang + 2.5) * L, cy + Math.sin(ang + 2.5) * L);
      ctx.lineTo(cx + Math.cos(ang - 2.5) * L, cy + Math.sin(ang - 2.5) * L);
      ctx.closePath();
      ctx.fillStyle = '#1c1612'; ctx.fill();
    }
  }
  // semafori
  for (const l of g.luci) {
    const q = suSchermo(X[l.v], Y[l.v]);
    if (q.x < -10 || q.y < -10 || q.x > w + 10 || q.y > h + 10) continue;
    ctx.beginPath(); ctx.arc(q.x, q.y, spessore * 1.3, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd400'; ctx.fill(); ctx.strokeStyle = '#1c1612'; ctx.lineWidth = 1.2; ctx.stroke();
  }
  ctx.restore();
}
