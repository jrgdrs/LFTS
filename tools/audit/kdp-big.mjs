#!/usr/bin/env node
// Which streams are the big ones, and what are they? node only.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire('/Users/jdrees/orca/projects/Google Font Specimen/package.json');
const { PDFDocument, PDFName, PDFDict } = require('pdf-lib');

const file = process.argv[2];
const topN = Number(process.argv[3] ?? 10);
const doc = await PDFDocument.load(fs.readFileSync(file), { updateMetadata: false, throwOnInvalidObject: false });
const ctx = doc.context;
const name = (o) => (o && typeof o.asString === 'function' ? o.asString().replace(/^\//, '') : undefined);
const dictOf = (o) => (o instanceof PDFDict ? o : o && typeof o === 'object' && o.dict instanceof PDFDict ? o.dict : null);
const resolve = (o) => (o && typeof o === 'object' && 'tag' in o ? ctx.lookup(o) : o);

// which streams are page content and which are form xobjects
const contentRefs = new Set();
const formRefs = new Set();
for (const page of doc.getPages()) {
  const c = page.node.get(PDFName.of('Contents'));
  const list = Array.isArray(c) ? c : c ? [c] : [];
  for (const r of list) if (r && r.objectNumber !== undefined) contentRefs.add(`${r.objectNumber}`);
  const res = dictOf(resolve(page.node.get(PDFName.of('Resources'))));
  const xo = dictOf(resolve(res?.get(PDFName.of('XObject'))));
  if (xo) {
    for (const [, v] of xo.entries()) {
      if (v && v.objectNumber !== undefined) formRefs.add(`${v.objectNumber}`);
    }
  }
}

const rows = [];
for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
  if (!obj || typeof obj !== 'object' || !obj.dict) continue;
  const raw = obj.contents ?? obj.getContents?.();
  if (!raw) continue;
  const d = obj.dict;
  const filters = (() => {
    const f = d.get(PDFName.of('Filter'));
    return (Array.isArray(f) ? f : f ? [f] : []).map(name).join('+') || 'none';
  })();
  let inflated = null;
  try {
    inflated = filters.startsWith('FlateDecode') ? zlib.inflateSync(Buffer.from(raw)).length : raw.length;
  } catch {
    inflated = -1;
  }
  rows.push({
    id: ref.objectNumber,
    raw: raw.length,
    inflated,
    filters,
    type: name(d.get(PDFName.of('Type'))) ?? '-',
    subtype: name(d.get(PDFName.of('Subtype'))) ?? '-',
    role: contentRefs.has(`${ref.objectNumber}`) ? 'page-content' : formRefs.has(`${ref.objectNumber}`) ? 'form' : name(d.get(PDFName.of('Type'))) === 'Font' ? 'font-file' : 'other',
    keys: [...d.keys()].map((k) => k.asString().replace(/^\//, '')).slice(0, 8).join(' '),
  });
}
rows.sort((a, b) => b.raw - a.raw);
console.log(`file ${file}`);
console.log(`streams ${rows.length}, total raw ${(rows.reduce((a, r) => a + r.raw, 0) / 1048576).toFixed(1)} MB, total inflated ${(rows.reduce((a, r) => a + Math.max(r.inflated, 0), 0) / 1048576).toFixed(1)} MB`);
for (const r of rows.slice(0, topN)) {
  console.log(`  #${String(r.id).padStart(7)} raw ${String((r.raw / 1024).toFixed(0)).padStart(6)} KB  inflated ${String(r.inflated < 0 ? 'ERR' : (r.inflated / 1024).toFixed(0)).padStart(6)} KB  ${r.role.padEnd(12)} ${r.filters.padEnd(12)} ${r.type}/${r.subtype}  ${r.keys}`);
}
const byRole = {};
for (const r of rows) byRole[r.role] = (byRole[r.role] ?? 0) + r.raw;
console.log('bytes by role: ' + Object.entries(byRole).map(([k, v]) => `${k} ${(v / 1048576).toFixed(1)} MB`).join(', '));
