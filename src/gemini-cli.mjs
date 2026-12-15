#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import sharp from 'sharp';
import { readKey, MODEL, imageRequest, generateOne, extractImage,
         uploadJsonl, submitBatch, pollBatch, downloadResults } from './gemini.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
// --chunk <id> sceglie il chunk; senza, il primo di config/city.json
const argv = process.argv.slice(2);
const iChunk = argv.indexOf('--chunk');
const CHUNK = iChunk >= 0 ? argv.splice(iChunk, 2)[1]
  : JSON.parse(await fs.readFile(path.join(ROOT, 'config/city.json'), 'utf8')).chunks[0].id;
const OUT  = path.join(ROOT, 'out', CHUNK);
const ILL  = path.join(OUT, 'illustrated');
const cmd  = argv[0];
const args = argv.slice(1);

const style = JSON.parse(await fs.readFile(path.join(ROOT, 'config/style.json'), 'utf8'));
const GMODEL = style.model?.startsWith('gemini') ? style.model : MODEL;
const key = await readKey(ROOT).catch((e) => {
  console.log('\n  ' + e.message);
  console.log('  Serve una chiave della Gemini API in .env.local, riga:  GEMINI_API_KEY=...');
  console.log('  Creala su https://aistudio.google.com/apikey (progetto con fatturazione attiva).\n');
  process.exit(1);
});

/** il tile a colori, come JPEG base64 pronto per la richiesta */
async function tileB64(id) {
  const buf = await sharp(path.join(OUT, 'color', `${id}.png`))
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer();
  return buf.toString('base64');
}

async function allTileIds() {
  const m = JSON.parse(await fs.readFile(path.join(OUT, 'manifest.json'), 'utf8'));
  return m.tiles.map(t => t.id);
}

async function todo() {
  const ids = await allTileIds();
  const done = new Set((await fs.readdir(ILL).catch(() => [])).map(f => f.replace(/\.png$/, '')));
  return ids.filter(i => !done.has(i));
}

if (cmd === 'probe') {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
    { headers: { 'x-goog-api-key': key } });
  const txt = await res.text();
  if (!res.ok) { console.log('la chiave non passa:', res.status); console.log(txt.split(key).join('CHIAVE').slice(0, 400)); process.exit(1); }
  const names = JSON.parse(txt).models.map(m => m.name.replace('models/', ''));
  console.log('chiave valida,', names.length, 'modelli.');
  console.log('immagine:', names.filter(n => /image|banana/.test(n)).join('  ') || 'nessuno');

} else if (cmd === 'one') {
  const id = args[0] ?? '3_2';
  await fs.mkdir(ILL, { recursive: true });
  const req = imageRequest(style.prompt, await tileB64(id), { imageSize: '2K', aspectRatio: '1:1' });
  const png = await generateOne(key, req, args[1] ?? GMODEL);
  const f = path.join(ILL, `${id}.png`);
  await fs.writeFile(f, png);
  const meta = await sharp(f).metadata();
  console.log(id, '->', path.relative(ROOT, f), meta.width + 'x' + meta.height);

} else if (cmd === 'batch') {
  const ids = args.length ? args : await todo();
  if (!ids.length) { console.log('niente da fare'); process.exit(0); }
  const lines = [];
  for (const id of ids) {
    lines.push(JSON.stringify({ key: id, request: imageRequest(style.prompt, await tileB64(id), { imageSize: '2K', aspectRatio: '1:1' }) }));
    process.stdout.write(`\r  preparati ${lines.length}/${ids.length}`);
  }
  const jsonl = path.join(ROOT, 'out/batch-input.jsonl');
  await fs.writeFile(jsonl, lines.join('\n') + '\n');
  const mb = ((await fs.stat(jsonl)).size / 1048576).toFixed(0);
  console.log(`\n  ${ids.length} richieste, ${mb} MB`);
  const fileName = await uploadJsonl(key, jsonl);
  console.log('  caricato:', fileName);
  const name = await submitBatch(key, fileName, `small-valencia-${Date.now()}`, GMODEL);
  await fs.writeFile(path.join(ROOT, 'out/batch-name.txt'), name);
  console.log('  lavoro:', name, '\n  modello:', GMODEL, '\n  costo atteso ~', (ids.length * 0.0252).toFixed(2), '$');

} else if (cmd === 'status') {
  const name = args[0] ?? (await fs.readFile(path.join(ROOT, 'out/batch-name.txt'), 'utf8')).trim();
  const { state, dest, stats, resultsFile } = await pollBatch(key, name);
  console.log(name, '->', state);
  if (stats) console.log('  ', JSON.stringify(stats));
  if (resultsFile) console.log('   risultati nel file', resultsFile);
  if (dest?.inlinedResponses) console.log('   risultati in linea:', dest.inlinedResponses.length);

} else if (cmd === 'fetch') {
  const name = args[0] ?? (await fs.readFile(path.join(ROOT, 'out/batch-name.txt'), 'utf8')).trim();
  const { state, dest, resultsFile } = await pollBatch(key, name);
  // la documentazione dice JOB_STATE_*, l'API risponde BATCH_STATE_*: accetto entrambi
  if (!/_SUCCEEDED$/.test(state)) { console.log('non ancora pronto:', state); process.exit(1); }
  await fs.mkdir(ILL, { recursive: true });
  let items = [];
  if (dest.inlinedResponses) {
    items = dest.inlinedResponses.map((r, i) => ({ key: r.metadata?.key ?? String(i), ...r }));
  } else {
    const txt = await downloadResults(key, resultsFile);
    items = txt.trim().split('\n').map(l => JSON.parse(l));
  }
  let ok = 0, bad = 0;
  for (const it of items) {
    const id = it.key ?? it.metadata?.key;
    if (it.error || !id) { console.log('  errore su', id ?? '?', JSON.stringify(it.error).slice(0,160)); bad++; continue; }
    try {
      await fs.writeFile(path.join(ILL, `${id}.png`), extractImage(it.response));
      ok++;
    } catch (e) { console.log('  ', id, e.message); bad++; }
  }
  console.log(`salvati ${ok}, falliti ${bad}  ->  out/${CHUNK}/illustrated/`);

} else {
  console.log('uso: node src/gemini-cli.mjs probe | one [tile] | batch [tile...] | status | fetch');
}
