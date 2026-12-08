#!/usr/bin/env node
/**
 * Confronta la zona di sovrapposizione fra due tile illustrati generati
 * separatamente. E' la domanda che decide se il metodo regge su una mappa:
 * i due disegni descrivono lo stesso terreno, ma non si sono mai visti.
 */
import path from 'node:path';
import url from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'out/style-test');
const R = 2048, DRAWN = 2880, OVER = 192;
const w = Math.round(OVER * R / DRAWN);              // 137 px di sovrapposizione

const left  = path.join(DIR, process.argv[2] ?? 'out-1-nanobanana21.png');   // 3_2
const right = path.join(DIR, process.argv[3] ?? 'out-4_2-nanobanana21.png'); // 4_2

const aBuf = await sharp(left ).extract({ left: R - w, top: 0, width: w, height: R }).raw().toBuffer();
const bBuf = await sharp(right).extract({ left: 0,     top: 0, width: w, height: R }).raw().toBuffer();

let sum = 0;
for (let i = 0; i < aBuf.length; i++) sum += Math.abs(aBuf[i] - bBuf[i]);
const mad = sum / aBuf.length;

// stessa misura sulle foto di partenza: e' il limite inferiore, perche'
// anche le due foto differiscono un po' (compressione, LOD della mesh)
const pa = await sharp(path.join(DIR,'src-3_2.jpg')).extract({left:R-w,top:0,width:w,height:R}).raw().toBuffer();
const pb = await sharp(path.join(DIR,'src-4_2.jpg')).extract({left:0,top:0,width:w,height:R}).raw().toBuffer();
let ps = 0; for (let i=0;i<pa.length;i++) ps += Math.abs(pa[i]-pb[i]);

console.log('sovrapposizione', w, 'px');
console.log('  disegni: differenza media', mad.toFixed(1), '/255');
console.log('  foto   : differenza media', (ps/pa.length).toFixed(1), '/255   <- il minimo raggiungibile');

// pannello: strisce affiancate, ingrandite
const H = 1400;
const A = await sharp(left ).extract({left:R-w,top:300,width:w,height:H}).resize(w*3,H*3/2|0,{kernel:'nearest'}).toBuffer();
const B = await sharp(right).extract({left:0,  top:300,width:w,height:H}).resize(w*3,H*3/2|0,{kernel:'nearest'}).toBuffer();
const PA= await sharp(path.join(DIR,'src-3_2.jpg')).extract({left:R-w,top:300,width:w,height:H}).resize(w*3,H*3/2|0,{kernel:'nearest'}).toBuffer();
const gap = 24, cw = w*3, ch = H*3/2|0;
await sharp({create:{width:cw*3+gap*2,height:ch,channels:3,background:{r:240,g:240,b:240}}})
  .composite([{input:PA,left:0,top:0},{input:A,left:cw+gap,top:0},{input:B,left:(cw+gap)*2,top:0}])
  .jpeg({quality:92}).toFile(path.join(DIR,'cucitura.jpg'));
console.log('\nordine: FOTO | 3_2 disegnato | 4_2 disegnato  (stesso terreno)');
console.log(path.relative(ROOT, path.join(DIR,'cucitura.jpg')));
