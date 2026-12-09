/**
 * sole.js — dov'e' il sole sopra Valencia, e che luce fa.
 *
 * Formula dell'Astronomical Almanac a bassa precisione (errore ~0,01 gradi
 * fino al 2050): per decidere se e' giorno, tramonto o notte basta e avanza.
 */

const RAD = Math.PI / 180;
export const VALENCIA = { lat: 39.4747, lon: -0.3757 };

/** altezza e azimut del sole in gradi; azimut da nord, in senso orario */
export function sole(data, { lat, lon } = VALENCIA) {
  const d = data.getTime() / 86400000 + 2440587.5 - 2451545.0;      // giorni da J2000
  const g = (357.529 + 0.98560028 * d) * RAD;                         // anomalia media
  const q = 280.459 + 0.98564736 * d;                                 // longitudine media
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;                          // obliquita'
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
  const H = (gmst * 15 + lon) * RAD - ra;                             // angolo orario
  const f = lat * RAD;
  const alt = Math.asin(Math.sin(f) * Math.sin(dec) + Math.cos(f) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(f) - Math.sin(f) * Math.cos(H));
  return { alt: alt / RAD, az: ((az / RAD) + 360) % 360 };
}

/*
 * Che luce fa, in funzione dell'altezza del sole. `colore` moltiplica la mappa
 * (bianco = nessun cambiamento); `notte` dice quanto sono accese le luci.
 * Mattina e sera usano gli stessi colori: a quest'altezza del lavoro la
 * differenza tra alba e tramonto non vale una seconda tavolozza.
 */
const TAPPE = [
  //  alt   colore           notte
  [  12, [255, 255, 255], 0.00 ],
  [   4, [255, 238, 216], 0.00 ],     // luce calda del pomeriggio
  [   0, [246, 192, 152], 0.10 ],     // sole all'orizzonte
  [  -4, [160, 146, 184], 0.55 ],     // ora blu: si accendono i lampioni
  [  -8, [ 98, 108, 152], 0.90 ],
  [ -12, [ 72,  84, 130], 1.00 ],     // notte piena
];

export function luce(alt) {
  if (alt >= TAPPE[0][0]) return { colore: TAPPE[0][1], notte: 0, fase: 'giorno' };
  const ultima = TAPPE[TAPPE.length - 1];
  if (alt <= ultima[0]) return { colore: ultima[1], notte: 1, fase: 'notte' };
  for (let i = 1; i < TAPPE.length; i++) {
    const [a1, c1, n1] = TAPPE[i - 1], [a2, c2, n2] = TAPPE[i];
    if (alt > a2) {
      const t = (a1 - alt) / (a1 - a2);
      const colore = c1.map((v, k) => Math.round(v + (c2[k] - v) * t));
      const fase = alt > 4 ? 'giorno' : alt > -1 ? 'tramonto' : alt > -6 ? 'crepuscolo' : 'notte';
      return { colore, notte: n1 + (n2 - n1) * t, fase };
    }
  }
}
