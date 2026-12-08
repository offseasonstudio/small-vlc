import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../out/viewer');
const TYPES = { '.html':'text/html', '.dzi':'application/xml', '.xml':'application/xml', '.jpeg':'image/jpeg', '.jpg':'image/jpeg', '.png':'image/png' };
http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  fs.readFile(p, (e, b) => e
    ? res.writeHead(404).end('no')
    : res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] ?? 'application/octet-stream' }).end(b));
}).listen(8731, () => console.log('viewer su http://localhost:8731'));
