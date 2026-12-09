/**
 * punti.js — i punti d'interesse storici sulla mappa.
 *
 * I dati arrivano da punti-cli.mjs gia' pronti: posizione in pixel di mappa,
 * profondita', altezza del tetto, categoria, grado di tutela e, dove c'e',
 * due righe da Wikipedia con una foto. Qui si disegnano e si aprono.
 *
 * Il marcatore non sta dove sta il monumento in pianta: sta sul COLMO del suo
 * tetto, perche' in una vista a 45 gradi la pianta e' sotto al tetto stesso.
 * L'altezza l'ha gia' trovata il CLI con un raggio sulla griglia di
 * profondita'; qui si usa e basta.
 *
 * Tre livelli di dettaglio, perche' 140 nomi tutti insieme sono illeggibili:
 *   - da lontano, un punto colorato per categoria;
 *   - a media distanza, i monumenti tutelati prendono anche un gambo;
 *   - da vicino, il nome accanto al marcatore.
 * Sotto il mouse il marcatore cresce; al clic si apre la scheda.
 */

const R = 5.2;                       // raggio del marcatore, in pixel di schermo
const DA_GAMBO = 0.55;               // pixel per metro da cui spunta il gambo
const DA_NOME = 2.2;                 // ... e da cui compare il nome

/** un colore per specie, dentro la tavolozza calda della mappa */
export const COLORI = {
  catedral: '#e8552f', chiesa: '#d9733a', convento: '#c98a4b',
  torre: '#8c6a9c', ponte: '#6f8fa8', piazza: '#7fa06a', giardino: '#5f9158',
  mercato: '#d4a03c', museo: '#4f8fa0', teatro: '#b05a86', stazione: '#7d8694',
  palazzo: '#c2a05a', casa: '#9a8f7e', altro: '#8d8578',
};
const NOMI_CAT = {
  catedral: 'cattedrale', chiesa: 'chiesa', convento: 'convento o monastero',
  torre: 'torre o porta', ponte: 'ponte', piazza: 'piazza', giardino: 'giardino',
  mercato: 'mercato o lonja', museo: 'museo', teatro: 'teatro', stazione: 'stazione',
  palazzo: 'palazzo', casa: 'casa o edificio', altro: 'monumento',
};
const GRADI = {
  bic: ['BIC', 'Bene d’Interesse Culturale: la tutela più alta'],
  brl: ['BRL', 'Bene di Rilevanza Locale'],
};

export class Punti {
  /**
   * @param dati   il contenuto di punti.json
   * @param scheda l'elemento della scheda nel DOM
   */
  constructor(dati, scheda) {
    this.punti = dati.punti;
    this.fonte = dati.fonte;
    this.scheda = scheda;
    this.mostra = true;
    this.sotto = null;               // il punto sotto il mouse
    this.aperto = null;              // il punto di cui e' aperta la scheda
    this._schermo = new Float32Array(this.punti.length * 3);   // x, y, visibilita'
    scheda.addEventListener('click', (ev) => { if (ev.target.closest('[data-chiudi]')) this.chiudi(); });
  }

  /** il punto sotto a (x, y) sullo schermo, o null */
  colpito(x, y) {
    const S = this._schermo;
    let best = null, bestD = (R + 7) ** 2;
    for (let i = 0; i < this.punti.length; i++) {
      if (S[i * 3 + 2] <= 0) continue;
      const dx = S[i * 3] - x, dy = S[i * 3 + 1] - y;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = this.punti[i]; }
    }
    return best;
  }

  apri(p) {
    this.aperto = p;
    const s = this.scheda;
    const g = GRADI[p.grado];
    const w = p.wiki, f = p.fatti;
    // i fatti di Wikidata, in righe brevi: quando, stile, chi l'ha fatto
    const fatti = f ? [
      f.quando && ['quando', f.quando.replace(/^del /, '').replace(/^degli /, '')],
      f.stili?.length && ['stile', f.stili.join(', ')],
      f.architetti?.length && [f.architetti.length > 1 ? 'architetti' : 'architetto', f.architetti.join(', ')],
    ].filter(Boolean) : [];
    const fonte = !w ? '' : w.composta
      ? `<a href="${w.url}" target="_blank" rel="noopener" title="frase composta dai dati di Wikidata">Wikidata &#8599;</a>`
      : `<a href="${w.url}" target="_blank" rel="noopener">Wikipedia (${w.lingua}) &#8599;</a>`;
    s.innerHTML = `
      <button data-chiudi aria-label="chiudi">&times;</button>
      ${w?.foto ? `<img src="${w.foto}" alt="">` : ''}
      <h2>${esc(p.nome)}</h2>
      <div class="specie">
        <i style="background:${COLORI[p.cat]}"></i>${NOMI_CAT[p.cat]}
        ${g ? `<b title="${g[1]}">${g[0]}</b>` : ''}
        ${f?.unesco ? '<b title="Patrimonio dell\u2019umanit\u00e0">UNESCO</b>' : ''}
      </div>
      ${fatti.length ? `<dl>${fatti.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
      ${w?.testo && !(w.composta && fatti.length) ? `<p>${esc(w.testo)}</p>` : ''}
      ${!w?.testo && !fatti.length ? '<p class="muto">Il comune lo elenca fra i monumenti del percorso turistico, ma non ne resta una descrizione libera.</p>' : ''}
      <div class="piede">
        ${fonte}
        <span>${p.h >= 2 ? `tetto a ${Math.round(p.h)} m` : 'a livello della strada'}</span>
      </div>`;
    s.classList.add('visibile');
  }

  chiudi() { this.aperto = null; this.scheda.classList.remove('visibile'); }

  disegna(ctx, suSchermo, w, h, scala, visibilita) {
    const S = this._schermo;
    S.fill(0);
    if (!this.mostra) return;
    const pxM = 10 * scala;
    const o = suSchermo(0, 0);
    const gambo = pxM > DA_GAMBO, nomi = pxM > DA_NOME;
    // A mappa intera 140 marcatori a grandezza piena coprivano la citta' che
    // dovrebbero indicare: da lontano restano puntini, e i non tutelati
    // sbiadiscono, cosi' quello che emerge sono i monumenti veri.
    const minuto = pxM < 0.9;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.textBaseline = 'middle';
    ctx.font = '600 12px ui-sans-serif,system-ui,sans-serif';
    // prima i gambi e i cerchi, poi i nomi: cosi' un nome non finisce sotto
    // al marcatore del monumento accanto
    const daScrivere = [];
    const presi = this._presi ??= [];        // riquadri dei nomi gia' scritti
    presi.length = 0;
    for (let i = 0; i < this.punti.length; i++) {
      const p = this.punti[i];
      const x = o.x + p.x * scala, y = o.y + p.y * scala;
      if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
      // il marcatore sta sul tetto: se un edificio piu' vicino lo copre, resta
      // un fantasma, come tutto il resto che sta dietro
      const vis = visibilita(p.x, p.y, p.d);
      if (vis <= 0) continue;
      S[i * 3] = x; S[i * 3 + 1] = y; S[i * 3 + 2] = vis;

      const col = COLORI[p.cat];
      const grosso = p === this.sotto || p === this.aperto;
      const r = grosso ? R * 1.5 : minuto ? (p.grado ? 2.7 : 2) : p.grado === 'bic' ? R : R * 0.78;
      const pieno = grosso ? 1 : minuto ? (p.grado ? 0.78 : 0.42) : 1;
      ctx.globalAlpha = Math.max(vis, 0.22) * pieno;

      if (gambo && p.grado) {
        const alto = grosso ? 15 : 9;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - alto);
        ctx.strokeStyle = '#17140f99'; ctx.lineWidth = 2.6; ctx.stroke();
        ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.translate(0, 0);
      }
      const cy = gambo && p.grado ? y - (grosso ? 15 : 9) : y;
      if (!minuto || grosso) {
        ctx.beginPath(); ctx.arc(x, cy, r + 1.8, 0, Math.PI * 2);
        ctx.fillStyle = '#17140faa'; ctx.fill();
      }
      ctx.beginPath(); ctx.arc(x, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = col; ctx.fill();
      if (p.grado === 'bic' && (!minuto || grosso)) {    // un anello chiaro: la tutela piu' alta
        ctx.beginPath(); ctx.arc(x, cy, r - 2, 0, Math.PI * 2);
        ctx.strokeStyle = '#efe7dbcc'; ctx.lineWidth = 1.3; ctx.stroke();
      }
      S[i * 3 + 1] = cy;
      if (!nomi && !grosso) continue;

      // Il nome sta a destra del marcatore, ma vicino al bordo destro
      // finirebbe fuori: li' passa a sinistra. I nomi lunghi si accorciano,
      // perche' un monumento qui si chiama "Reial Església del Santíssim
      // Crist del Salvador o Església del Salvador".
      const testo = p.nome.length > 34 ? `${p.nome.slice(0, 33).trimEnd()}\u2026` : p.nome;
      const larg = ctx.measureText(testo).width;
      const aDestra = x + r + 9 + larg < w - 10 || x - r - 9 - larg < 10;
      const tx = aDestra ? x + r + 9 : x - r - 9;
      const x0 = aDestra ? tx : tx - larg;
      // un nome che cadrebbe sopra uno gia' scritto si salta: meglio pochi
      // nomi leggibili che una pila illeggibile
      if (!grosso && presi.some(([a, b, c, d]) => x0 < c && a < x0 + larg && cy - 8 < d && b < cy + 8)) continue;
      presi.push([x0, cy - 8, x0 + larg, cy + 8]);
      daScrivere.push(testo, tx, cy, grosso ? 1 : vis, aDestra ? 'left' : 'right');
    }
    for (let i = 0; i < daScrivere.length; i += 5) {
      ctx.globalAlpha = Math.max(daScrivere[i + 3], 0.5);
      ctx.textAlign = daScrivere[i + 4];
      ctx.lineWidth = 3.2; ctx.strokeStyle = '#17140fcc';
      ctx.strokeText(daScrivere[i], daScrivere[i + 1], daScrivere[i + 2]);
      ctx.fillStyle = '#efe7db';
      ctx.fillText(daScrivere[i], daScrivere[i + 1], daScrivere[i + 2]);
    }
    ctx.restore();
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
