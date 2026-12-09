/**
 * traffico.js — lo stato vero del traffico, dal comune, sulle strade del grafo.
 *
 * Il geoportale pubblica in tempo reale lo stato di 117 tratti dentro il
 * ritaglio (layer "Estado tráfico tiempo real"): fluido, denso, congestionato,
 * chiuso, senza dati. Il servizio e' aperto e con CORS, quindi lo legge
 * direttamente il browser, ogni due minuti, senza passare dal nostro server.
 *
 * Cosa ne fanno le auto:
 *   - su un tratto denso vanno piu' piano e ce ne sono di piu' (nascono li'
 *     con piu' probabilita'); congestionato, ancora di piu';
 *   - in un tratto chiuso non entrano;
 *   - dove il comune non misura (la maggior parte dei vicoli) resta la curva
 *     oraria, come prima.
 *
 * L'aggancio tratto -> archi e' geometrico: un arco carrabile appartiene a un
 * tratto se almeno meta' dei suoi punti sta entro 12 m dal tratto, con la
 * stessa direzione. I tratti del comune seguono l'asse della carreggiata come
 * il grafo, quindi basta poco.
 *
 * I tratti sotterranei (codici 5-9) non si vedono sulla mappa: si ignorano.
 */
import { utm30ToWgs84, wgs84ToEcef, worldFromEcef } from './geo.js';

const URL_LAYER = 'https://geoportal.valencia.es/server/rest/services/OPENDATA/Trafico/MapServer/192/query';
export const NOMI = ['fluido', 'denso', 'congestionato', 'chiuso', 'senza dati'];
const VELOCITA = [1, 0.55, 0.25, 0.3, 1];   // chiuso: solo chi c'era gia' dentro, a passo d'uomo
const NASCITA = [1, 1.8, 2.6, 0, 1];
const OGNI_MS = 120_000;
const DIST_M = 12;

export class Traffico {
  constructor(rete, frame, bbox) {
    this.rete = rete; this.frame = frame; this.bbox = bbox;
    this.tratti = new Map();                       // idtramo -> { nome, stato, pezzi:[e0,n0,e1,n1,...] }
    // per arco E per verso: una via a doppio senso ha un tratto per direzione.
    // indice e*2 + (verso > 0 ? 1 : 0)
    this.arco = new Int32Array(rete.n * 2).fill(-1);    // -> idtramo
    this.statoVerso = new Int8Array(rete.n * 2).fill(-1);
    this.statoArco = new Int8Array(rete.n).fill(-1);    // il peggiore dei due versi, per il disegno e le nascite
    this.quando = 0;
    this.errore = null;
    this.alCambio = () => {};
  }

  avvia() { this.aggiorna(); setInterval(() => this.aggiorna(), OGNI_MS); return this; }

  async aggiorna() {
    try {
      // la geometria serve una volta sola; poi bastano gli stati
      const servono = this.tratti.size === 0;
      const p = new URLSearchParams({
        where: '1=1', outFields: 'idtramo,estado,denominacion', returnGeometry: String(servono),
        outSR: '25830', geometry: this.bbox.join(','), geometryType: 'esriGeometryEnvelope',
        inSR: '25830', spatialRel: 'esriSpatialRelIntersects', f: 'json',
      });
      const j = await fetch(`${URL_LAYER}?${p}`, { cache: 'no-store' }).then((r) => r.json());
      if (j.error) throw new Error(j.error.message);
      let nuovi = false;
      for (const f of j.features) {
        const { idtramo, estado, denominacion } = f.attributes;
        let t = this.tratti.get(idtramo);
        if (!t) {
          if (!f.geometry) { nuovi = true; continue; }
          t = { nome: denominacion, pezzi: this._pianta(f.geometry.paths) };
          this.tratti.set(idtramo, t);
          nuovi = true;
        }
        t.stato = estado ?? 4;
      }
      if (nuovi && !servono) { this.tratti.clear(); return this.aggiorna(); }   // un tratto mai visto: si ricarica tutto
      if (servono) this._aggancia();
      const GRAVITA = [1, 2, 3, 4, 0];                 // senza dati < fluido < denso < congestionato < chiuso
      for (let i = 0; i < this.arco.length; i++) {
        const id = this.arco[i];
        const s = id < 0 ? -1 : this.tratti.get(id)?.stato ?? -1;
        this.statoVerso[i] = s >= 0 && s <= 4 ? s : -1;   // 5-9: sotterranei
      }
      for (let e = 0; e < this.rete.n; e++) {
        const a = this.statoVerso[e * 2], b = this.statoVerso[e * 2 + 1];
        this.statoArco[e] = a < 0 ? b : b < 0 ? a : GRAVITA[a] >= GRAVITA[b] ? a : b;
      }
      this.quando = Date.now(); this.errore = null;
      this.alCambio(this);
    } catch (err) {
      this.errore = String(err.message ?? err);
    }
  }

  _pianta(paths) {
    const out = [];
    for (const path of paths) {
      const pl = path.map(([x, y]) => { const { lat, lon } = utm30ToWgs84(x, y); const w = worldFromEcef(this.frame, wgs84ToEcef(lat, lon, 0)); return [w[0], w[1]]; });
      for (let i = 1; i < pl.length; i++) out.push(pl[i - 1][0], pl[i - 1][1], pl[i][0], pl[i][1]);
    }
    return out;
  }

  /** a ogni arco carrabile il tratto del comune che gli corre sopra, se c'e' */
  _aggancia() {
    const r = this.rete, C = r.C, p = {};
    const tratti = [...this.tratti.entries()].filter(([, t]) => t.pezzi.length);
    this.arco.fill(-1);
    let agganciati = 0;
    for (let e = 0; e < r.n; e++) {
      if (!(r.cls(e) & C.AUTO)) continue;
      const len = r.len(e), k = Math.max(2, Math.ceil(len / 8));
      const voti = new Map(); let coperti = 0;
      for (let i = 0; i < k; i++) {
        r.punto(e, (i + 0.5) / k * len, p);
        // il piu' vicino PER VERSO: su una via a doppio senso le due carreggiate
        // sono due tratti paralleli a pochi metri, e vanno presi entrambi
        const meglio = [-1, -1], dMin = [DIST_M, DIST_M];
        for (const [id, t] of tratti) {
          const P = t.pezzi;
          for (let j = 0; j < P.length; j += 4) {
            const ax = P[j], ay = P[j + 1], bx = P[j + 2], by = P[j + 3];
            const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
            const u = Math.max(0, Math.min(1, ((p.e - ax) * dx + (p.n - ay) * dy) / L2));
            const d = Math.hypot(p.e - ax - u * dx, p.n - ay - u * dy);
            const cos = (p.te * dx + p.tn * dy) / Math.sqrt(L2);
            if (Math.abs(cos) < 0.8) continue;      // stessa direzione, nei due versi
            const v = cos > 0 ? 1 : 0;              // il tratto e' disegnato nel verso di marcia
            if (d >= dMin[v]) continue;
            dMin[v] = d; meglio[v] = id;
          }
        }
        for (const v of [0, 1]) if (meglio[v] >= 0) voti.set(meglio[v] * 2 + v, (voti.get(meglio[v] * 2 + v) ?? 0) + 1);
        if (meglio[0] >= 0 || meglio[1] >= 0) coperti++;
      }
      if (coperti < k / 2) continue;                // meno di meta' dell'arco sotto un tratto
      // per ciascun verso, il tratto piu' votato, se copre almeno un quarto dell'arco
      for (const verso of [0, 1]) {
        let id = -1, max = 0;
        for (const [kk, v] of voti) if ((kk & 1) === verso && v > max) { max = v; id = kk >> 1; }
        if (id >= 0 && max >= k / 4) this.arco[e * 2 + verso] = id;
      }
      agganciati++;
    }
    this.agganciati = agganciati;
  }

  /** stato per chi percorre e nel verso dato; se quel verso non e' misurato, vale l'altro */
  _stato(e, verso) { const s = this.statoVerso[e * 2 + (verso > 0 ? 1 : 0)]; return s >= 0 ? s : this.statoArco[e]; }
  velocita(e, verso) { const s = this._stato(e, verso); return s < 0 ? 1 : VELOCITA[s]; }
  nascita(e) { const s = this.statoArco[e]; return s < 0 ? 1 : NASCITA[s]; }
  chiuso(e, verso) { return this._stato(e, verso) === 3; }

  /** quanti tratti per stato, per il pannello */
  conteggio() {
    const c = [0, 0, 0, 0, 0];
    for (const t of this.tratti.values()) if (t.stato >= 0 && t.stato <= 4) c[t.stato]++;
    return c;
  }

  /** con il grafo acceso (G): gli archi agganciati, colorati per stato */
  disegna(ctx, o, s, visibilita) {
    const r = this.rete, p = {}, COL = ['#3fbf6f', '#f0a020', '#e8452f', '#111111', '#8a8a8a'];
    ctx.save(); ctx.lineCap = 'round'; ctx.lineWidth = Math.max(3, 4 * s * 10 * 0.6);
    for (let e = 0; e < r.n; e++) {
      const st = this.statoArco[e]; if (st < 0) continue;
      ctx.strokeStyle = COL[st]; ctx.globalAlpha = 0.75;
      ctx.beginPath();
      const len = r.len(e), k = Math.max(2, Math.ceil(len / 3));
      for (let i = 0; i <= k; i++) {
        r.punto(e, i / k * len, p);
        const x = o.x + p.x * s, y = o.y + p.y * s;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}
