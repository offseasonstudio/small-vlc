#!/usr/bin/env node
import path from 'node:path';
import url from 'node:url';
import { mosaic } from './mosaic.mjs';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i === -1 ? d : argv[i + 1]; };

const r = await mosaic(path.join(ROOT, flag('dir', 'out/ciutat-vella')), {
  pass: flag('pass', 'color'),
  scale: Number(flag('scale', 8)),
});
console.log(`${r.width} x ${r.height} px, ${r.placed} tile`);
if (r.missing.length) console.log(`mancanti: ${r.missing.join(' ')}`);
console.log(path.relative(ROOT, r.file));
