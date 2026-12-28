#!/usr/bin/env node
// Colour spaces actually used, colour operators in the content, and how many
// font programs are byte-identical duplicates. node only.
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire('/Users/jdrees/orca/projects/Google Font Specimen/package.json');
const { PDFDocument, PDFName, PDFDict } = require('pdf-lib');

const file = process.argv[2];
const doc = await PDFDocument.load(fs.readFileSync(file), { updateMetadata: false, throwOnInvalidObject: false });
const ctx = doc.context;
const name = (o) => (o && typeof o.asString === 'function' ? o.asString().replace(/^\//, '') : undefined);
const dictOf = (o) => (o instanceof PDFDict ? o : o && typeof o === 'object' && o.dict instanceof PDFDict ? o.dict : null);
const resolve = (o) => (o && typeof o === 'object' && 'tag' in o ? ctx.lookup(o) : o);
const inflate = (obj) => {
  const raw = obj.contents ?? obj.getContents?.();
  const f = obj.dict.get(PDFName.of('Filter'));
  const filters = (Array.isArray(f) ? f : f ? [f] : []).map(name);
  if (!raw) return null;
  if (filters[0] === 'FlateDecode') {
    try {
      return zlib.inflateSync(Buffer.from(raw));
    } catch {
      return null;
    }
  }
  return Buffer.from(raw);
};

// 1. colour spaces in page resources
const spaces = new Map();
for (const page of doc.getPages()) {
  const res = dictOf(resolve(page.node.get(PDFName.of('Resources'))));
  const cs = dictOf(resolve(res?.get(PDFName.of('ColorSpace'))));
  if (!cs) continue;
  for (const [k, v] of cs.entries()) {
    const d = dictOf(resolve(v));
    const kind = Array.isArray(v) ? name(v[0]) : (name(d?.get(PDFName.of('Subtype'))) ?? 'named');
    const n = d?.get(PDFName.of('N'))?.asNumber?.();
    const label = `${k.asString().replace(/^\//, '')}=${kind}${n ? `(N${n})` : ''}`;
    spaces.set(label, (spaces.get(label) ?? 0) + 1);
  }
}

// 2. colour operators in the content streams (page content + forms)
const ops = new Map();
const sample = [];
for (const [, obj] of ctx.enumerateIndirectObjects()) {
  if (!obj || typeof obj !== 'object' || !obj.dict) continue;
  const t = name(obj.dict.get(PDFName.of('Type')));
  const st = name(obj.dict.get(PDFName.of('Subtype')));
  if (t === 'Font' || obj.dict.get(PDFName.of('Length1')) !== undefined || st === 'Image') continue;
  const data = inflate(obj);
  if (!data) continue;
  const text = data.toString('latin1');
  for (const [re, key] of [
    [/(?:^|[\s])(\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+k)\b/g, 'k (CMYK fill)'],
    [/(?:^|[\s])(\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+K)\b/g, 'K (CMYK stroke)'],
    [/(?:^|[\s])(\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+rg)\b/g, 'rg (RGB fill)'],
    [/(?:^|[\s])(\d*\.?\d+\s+RG)\b/g, 'RG (RGB stroke)'],
    [/(?:^|[\s])(\d*\.?\d+\s+g)\b/g, 'g (gray fill)'],
    [/(?:^|[\s])(\d*\.?\d+\s+G)\b/g, 'G (gray stroke)'],
    [/\/(?:CS|cs)\b/g, '/CS|/cs (colour space switch)'],
    [/\/(?:SCN|scn)\b/g, '/SCN|/scn (set colour)'],
  ]) {
    const m = text.match(re);
    if (m) {
      ops.set(key, (ops.get(key) ?? 0) + m.length);
      if (sample.length < 12 && key.startsWith('k')) sample.push(m[0].trim());
    }
  }
}
if (sample.length) ops.set('  sample k: ' + sample.slice(0, 6).join(' | '), 0);

// 3. duplicate font programs
const hashes = new Map();
let fontBytes = 0;
for (const [, obj] of ctx.enumerateIndirectObjects()) {
  if (!obj || typeof obj !== 'object' || !obj.dict) continue;
  if (obj.dict.get(PDFName.of('Length1')) === undefined) continue;
  const data = inflate(obj);
  if (!data) continue;
  fontBytes += data.length;
  const h = crypto.createHash('sha256').update(data).digest('hex');
  hashes.set(h, (hashes.get(h) ?? 0) + 1);
}
const dupes = [...hashes.entries()].filter(([, n]) => n > 1);
const dupeBytes = dupes.reduce((a, [h, n]) => a + h.length, 0);

console.log(`file ${file}`);
console.log(`colours   ${[...spaces.entries()].slice(0, 10).map(([k, v]) => `${k}×${v}`).join(' ') || 'none in page resources'}`);
console.log(`operators ${[...ops.entries()].map(([k, v]) => `${k}${v ? '×' + v : ''}`).join(', ')}`);
console.log(`fonts     programs ${hashes.size + [...hashes.values()].reduce((a, n) => a + (n - 1), 0)} distinct ${hashes.size}, duplicated ${dupes.length} (${dupes.reduce((a, [, n]) => a + n - 1, 0)} extra copies), inflated ${(fontBytes / 1048576).toFixed(1)} MB`);
