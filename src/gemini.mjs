/**
 * gemini.mjs — generazione immagini direttamente sulla Gemini API, in Batch.
 *
 * Perche' diretto e non via Flora: stesso modello, meta' prezzo in Batch
 * (0,025 $ invece di 0,077 $ per tile a 2K). Il Batch ci sta bene: i tile si
 * generano una volta sola, non serve la risposta in tempo reale.
 *
 * La documentazione si contraddice su dove sta lo stato del lavoro e su dove
 * stanno i risultati, quindi qui si leggono entrambe le forme.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const BASE = 'https://generativelanguage.googleapis.com';
export const MODEL = 'gemini-nano-banana-3';   // il modello consigliato per i nuovi progetti

export async function readKey(root) {
  const txt = await fs.readFile(path.join(root, '.env.local'), 'utf8');
  const m = txt.match(/^GEMINI_API_KEY\s*=\s*(.+)$/m);
  if (!m) throw new Error('GEMINI_API_KEY non e\' in .env.local');
  return m[1].trim().replace(/^["']|["']$/g, '');
}

const redact = (s, key) => String(s).split(key).join('CHIAVE');

async function call(key, method, url, body, extraHeaders = {}) {
  const res = await fetch(url.startsWith('http') ? url : BASE + url, {
    method,
    headers: { 'x-goog-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${method} ${url.split('?')[0]}\n${redact(txt, key).slice(0, 600)}`);
  return txt ? JSON.parse(txt) : {};
}

/** una richiesta generateContent con un'immagine in ingresso */
export function imageRequest(prompt, base64Jpeg, { imageSize = '2K', aspectRatio = '1:1' } = {}) {
  return {
    contents: [{ parts: [
      { text: prompt },
      { inline_data: { mime_type: 'image/jpeg', data: base64Jpeg } },
    ]}],
    generation_config: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { imageSize, aspectRatio },
    },
  };
}

/** prova singola, non batch: serve a validare la forma della richiesta prima di spendere su 28 */
export async function generateOne(key, req, model = MODEL) {
  const r = await call(key, 'POST', `/v1beta/models/${model}:generateContent`, req);
  return extractImage(r);
}

export function extractImage(genResponse) {
  const parts = genResponse?.candidates?.[0]?.content?.parts ?? [];
  const img = parts.find(p => p.inlineData?.data ?? p.inline_data?.data);
  if (!img) {
    const text = parts.map(p => p.text).filter(Boolean).join(' ').slice(0, 300);
    throw new Error('nessuna immagine nella risposta' + (text ? ': ' + text : ''));
  }
  return Buffer.from(img.inlineData?.data ?? img.inline_data.data, 'base64');
}

/* ---------- Batch ---------- */

/** carica un JSONL con il protocollo ripristinabile e ritorna il nome del file */
export async function uploadJsonl(key, jsonlPath) {
  const bytes = await fs.readFile(jsonlPath);
  const start = await fetch(`${BASE}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.length),
      'X-Goog-Upload-Header-Content-Type': 'application/jsonl',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: path.basename(jsonlPath) } }),
  });
  if (!start.ok) throw new Error(`${start.status} avvio caricamento\n${redact(await start.text(), key).slice(0,400)}`);
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('nessun x-goog-upload-url nella risposta');

  const up = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'Content-Length': String(bytes.length), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body: bytes,
  });
  if (!up.ok) throw new Error(`${up.status} caricamento\n${redact(await up.text(), key).slice(0,400)}`);
  const j = await up.json();
  return j.file?.name ?? j.name;
}

export async function submitBatch(key, fileName, displayName, model = MODEL) {
  const r = await call(key, 'POST', `/v1beta/models/${model}:batchGenerateContent`, {
    batch: { display_name: displayName, input_config: { file_name: fileName } },
  });
  return r.name;
}

export async function pollBatch(key, name) {
  const r = await call(key, 'GET', `/v1beta/${name}`);
  const state = r.state ?? r.metadata?.state ?? 'SCONOSCIUTO';
  const dest  = r.dest ?? r.response ?? {};
  // la documentazione dice dest.fileName; l'API risponde response.responsesFile
  // (e lo ripete in metadata.output). Si normalizza qui, una volta sola.
  const resultsFile = dest.fileName ?? dest.responsesFile ?? r.metadata?.output?.responsesFile ?? null;
  return { state, dest, resultsFile, stats: r.batchStats ?? r.metadata?.batchStats, raw: r };
}

/** scarica il JSONL dei risultati */
export async function downloadResults(key, fileName) {
  const res = await fetch(`${BASE}/download/v1beta/${fileName}:download?alt=media`, {
    headers: { 'x-goog-api-key': key },
  });
  if (!res.ok) throw new Error(`${res.status} scaricamento risultati`);
  return res.text();
}
