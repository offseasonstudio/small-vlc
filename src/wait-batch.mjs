#!/usr/bin/env node
// attende la fine del lavoro batch, controllando ogni minuto
import fs from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import { readKey, pollBatch } from './gemini.mjs';
const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const key = await readKey(ROOT);
const name = (await fs.readFile(path.join(ROOT, 'out/batch-name.txt'), 'utf8')).trim();
const t0 = Date.now();
for (;;) {
  const { state, stats } = await pollBatch(key, name);
  const min = ((Date.now() - t0) / 60000).toFixed(0);
  console.log(`${min} min  ${state}  ${stats ? JSON.stringify(stats) : ''}`);
  if (/_SUCCEEDED$|_FAILED$|_CANCELLED$|_EXPIRED$/.test(state)) break;
  await new Promise(r => setTimeout(r, 60000));
}
