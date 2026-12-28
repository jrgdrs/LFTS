#!/usr/bin/env node
// Type3 fonts: their CharProcs carry the actual drawing. Count them, their size,
// their operators and any colour they set. node only.
import fs from 'node:fs';
import zlib from 'node:zlib';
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
  if (!raw) return null;
  const f = obj.dict.get(PDFName.of('Filter'));
  const filters = (Array.isArray(f) ? f : f ? [f] : []).map(name);
  if (filters[0] === 'FlateDecode') {
    try {
      return zlib.inflateSync(Buffer.from(raw));
    } catch {
      return null;
    }
  }
  return Buffer.from(raw);
};

const counts = { type3: 0, procs: 0, bytes: 0, biggest: 0, colourOps: 0, colourSamples: [], sizes: [] };
for (const [, obj] of ctx.enumerateIndirectObjects()) {
  const d = dictOf(obj);
  if (!d || name(d.get(PDFName.of('Type'))) !== 'Font' || name(d.get(PDFName.of('Subtype'))) !== 'Type3') continue;
  counts.type3 += 1;
  const res = dictOf(resolve(d.get(PDFName.of('Resources'))));
  if (res) {
    for (const [k, v] of res.entries()) {
      const key = `${k.asString().replace(/^\//, '')}=${name(v) ?? (v && typeof v === 'object' && 'tag' in v ? 'ref' : '?')}`;
      counts.resources.set(key, (counts.resources.get(key) ?? 0) + 1);
    }
  }
  const charProcs = dictOf(resolve(d.get(PDFName.of('CharProcs'))));
  if (!charProcs) continue;
  for (const [, proc] of charProcs.entries()) {
    const target = resolve(proc);
    const dict = dictOf(target);
    if (!dict || typeof target !== 'object' || !target.dict) continue;
    const data = inflate(target);
    if (!data) continue;
    counts.procs += 1;
    counts.bytes += data.length;
    counts.biggest = Math.max(counts.biggest, data.length);
    counts.sizes.push(data.length / 1024);
    const text = data.toString('latin1');
    for (const [re, label] of [
      [/(?:^|\s)(\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+rg)\b/g, 'rg (RGB fill)'],
      [/(?:^|\s)(\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+k)\b/g, 'k (CMYK fill)'],
      [/(?:^|\s)(\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+RG)\b/g, 'RG (RGB stroke)'],
      [/(?:^|\s)(\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+\d*\.?\d+\s+K)\b/g, 'K (CMYK stroke)'],
      [/(?:^|\s)(\d*\.?\d+\s+g)\b/g, 'g (gray fill)'],
    ]) {
      const m = text.match(re);
      if (m) {
        counts.colourOps += m.length;
        if (counts.colourSamples.length < 6 && /rg|k|RG|K/.test(label)) counts.colourSamples.push(`${label}: ${m.slice(0, 2).map((s) => s.trim()).join(' , ')}`);
      }
    }
  }
}

console.log(`file ${file}`);
const buckets = ['<1 KB', '1–5 KB', '5–20 KB', '20–50 KB', '50–100 KB', '>100 KB'];
const hist = new Map(buckets.map((b) => [b, 0]));
const limit = (kb) => (kb < 1 ? buckets[0] : kb < 5 ? buckets[1] : kb < 20 ? buckets[2] : kb < 50 ? buckets[3] : kb < 100 ? buckets[4] : buckets[5]);
for (const kb of counts.sizes) hist.set(limit(kb), hist.get(limit(kb)) + 1);
console.log(`Type3 fonts ${counts.type3}, glyph procedures ${counts.procs}, bytes ${(counts.bytes / 1048576).toFixed(1)} MB inflated, biggest proc ${(counts.biggest / 1024).toFixed(0)} KB`);
console.log(`procedures: ${hist.get('>100 KB')} over 100 KB, ${hist.get('50–100 KB')} over 50 KB, ${hist.get('20–50 KB')} over 20 KB, mean ${(counts.bytes / Math.max(counts.procs, 1) / 1024).toFixed(2)} KB`);
console.log(`histogram  ${buckets.map((b) => `${b}:${hist.get(b)}`).join('  ')}`);
console.log(`colour operators inside procs: ${counts.colourOps}${counts.colourSamples.length ? '  e.g. ' + counts.colourSamples.join(' | ') : ''}`);
