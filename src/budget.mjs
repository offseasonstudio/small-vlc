/**
 * budget.mjs — tiene il conto di quanto si consuma della fascia gratuita.
 *
 * Google fattura i Photorealistic 3D Tiles per ROOT TILESET REQUEST, non per
 * tile scaricato: una richiesta alla radice apre una sessione che vale per
 * circa tre ore. Quindi il costo NON dipende da quanti tile renderizzi in una
 * volta, ma da QUANTE VOLTE avvii il browser.
 *
 * Conseguenza pratica, e unica regola da ricordare:
 *   renderizzare 30 tile in un colpo solo  = 1 evento
 *   renderizzare 1 tile trenta volte       = 30 eventi
 *
 * La fascia gratuita dichiarata e' 1.000 eventi al mese. Qui teniamo un tetto
 * piu' basso, e il conto si azzera da solo a inizio mese.
 */
import fs from 'node:fs';
import path from 'node:path';

const MONTH = () => new Date().toISOString().slice(0, 7); // "2026-12"

export const FREE_TIER_MONTHLY = 1000;

export function readUsage(file) {
  try {
    const u = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (u.month !== MONTH()) return { month: MONTH(), sessions: 0, log: [] }; // nuovo mese, si riparte
    return u;
  } catch {
    return { month: MONTH(), sessions: 0, log: [] };
  }
}

/**
 * Registra una sessione in apertura. Se il tetto e' raggiunto, blocca prima
 * che parta una sola richiesta, invece di accorgersene a bolletta arrivata.
 */
export function claimSession(file, { cap = 300, note = '' } = {}) {
  const u = readUsage(file);
  if (u.sessions >= cap) {
    throw new Error(
      `Tetto mensile raggiunto: ${u.sessions} sessioni su un tetto di ${cap} ` +
      `(fascia gratuita dichiarata: ${FREE_TIER_MONTHLY}/mese).\n` +
      `  Il conto si azzera a inizio mese. Per alzare il tetto: --cap <n>.\n` +
      `  Per lavorare senza consumare nulla: --synthetic.`
    );
  }
  u.sessions += 1;
  u.log.push({ at: new Date().toISOString(), note });
  if (u.log.length > 500) u.log = u.log.slice(-500);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(u, null, 2));
  return { sessions: u.sessions, cap, remaining: cap - u.sessions,
           freeTierRemaining: FREE_TIER_MONTHLY - u.sessions, month: u.month };
}

export function formatUsage(file, cap = 300) {
  const u = readUsage(file);
  return `${u.sessions} sessioni nel mese ${u.month}` +
         `  (tetto locale ${cap}, fascia gratuita ${FREE_TIER_MONTHLY})`;
}
