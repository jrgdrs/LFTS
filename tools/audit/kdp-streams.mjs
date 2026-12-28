#!/usr/bin/env node
// Deeper audit, node only: inflate every stream, check /Length agreements,
// check font embedding the right way (Type0 through DescendantFonts), and look
// at the catalog for outlines, destinations and structure keys.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire('/Users/jdrees/orca/projects/Google Font Specimen/package.json');
const { PDFDocument, PDFName, PDFDict } = require('pdf-lib');

const file = process.argv[2];
const buf = fs.readFileSync(file);
let doc;
let loadError = null;
try {
  doc = await PDFDocument.load(buf, { updateMetadata: false, throwOnInvalidObject: true });
} catch (error) {
  loadError = error.message;
  doc = await PDFDocument.load(buf, { updateMetadata: false, throwOnInvalidObject: false });
}
const ctx = doc.context;

const name = (o) => (o && typeof o.asString === 'function' ? o.asString().replace(/^\//, '') : undefined);
const dictOf = (o) => (o instanceof PDFDict ? o : o && typeof o === 'object' && o.dict instanceof PDFDict ? o.dict : null);
const resolve = (o) => (o && typeof o === 'object' && 'tag' in o ? ctx.lookup(o) : o);

// --- fonts -------------------------------------------------------------------
const fontInfo = { dicts: 0, embedded: 0, missing: [], subsets: 0, full: [] };
const descriptorOf = (d) => {
  const sub = name(d.get(PDFName.of('Subtype')));
  if (sub === 'Type0') {
    const df = d.get(PDFName.of('DescendantFonts'));
    const first = resolve(df?.[0] ?? df?.get?.(0));
    return dictOf(first) ?? null;
  }
  return d;
};
const embeddedIn = (desc) => Boolean(desc?.get(PDFName.of('FontFile')) || desc?.get(PDFName.of('FontFile2')) || desc?.get(PDFName.of('FontFile3')));
for (const [, obj] of ctx.enumerateIndirectObjects()) {
  const d = dictOf(obj);
  if (!d || name(d.get(PDFName.of('Type'))) !== 'Font') continue;
  fontInfo.dicts += 1;
  const base = name(d.get(PDFName.of('BaseFont'))) ?? '(unnamed)';
  const holder = descriptorOf(d);
  const desc = dictOf(resolve(holder?.get(PDFName.of('FontDescriptor')))) ?? holder;
  if (embeddedIn(desc)) {
    fontInfo.embedded += 1;
    if (/^[A-Z]{6}\+/.test(base)) fontInfo.subsets += 1;
    else fontInfo.full.push(base);
  } else fontInfo.missing.push(`${base} [${name(d.get(PDFName.of('Subtype')))}]`);
}

// --- streams -----------------------------------------------------------------
const streams = { total: 0, flate: 0, other: 0, badInflate: [], badLength: [], empty: 0, biggest: 0, bytes: 0 };
for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
  if (!obj || typeof obj !== 'object' || !obj.dict) continue;
  streams.total += 1;
  const raw = obj.contents ?? obj.getContents?.();
  const dict = obj.dict;
  if (!raw) {
    streams.empty += 1;
    continue;
  }
  streams.bytes += raw.length;
  streams.biggest = Math.max(streams.biggest, raw.length);
  const declared = dict.get(PDFName.of('Length'));
  const declaredNum = declared && typeof declared.asNumber === 'function' ? declared.asNumber() : undefined;
  if (declaredNum !== undefined && declaredNum !== raw.length) streams.badLength.push(`${ref.tag}:${ref.objectNumber} /Length ${declaredNum} ≠ ${raw.length}`);
  const f = dict.get(PDFName.of('Filter'));
  const filters = (Array.isArray(f) ? f : f ? [f] : []).map(name);
  if (filters.length === 0) {
    streams.other += 1;
    continue;
  }
  if (filters[0] !== 'FlateDecode') {
    streams.other += 1;
    continue;
  }
  streams.flate += 1;
  try {
    const out = zlib.inflateSync(Buffer.from(raw));
    if (out.length === 0) streams.badInflate.push(`${ref.objectNumber}: inflates to 0 bytes`);
  } catch (error) {
    streams.badInflate.push(`${ref.objectNumber}: ${error.code ?? error.message} (${raw.length} B)`);
  }
}

// --- catalog -----------------------------------------------------------------
const root = dictOf(resolve(ctx.trailerInfo?.Root));
const catalog = root ? [...root.entries()].map(([k]) => k.asString().replace(/^\//, '')) : [];

console.log(`file      ${file}`);
console.log(`load      ${loadError ? 'INVALID OBJECTS: ' + loadError : 'ok (throwOnInvalidObject: true)'}`);
console.log(`fonts     ${fontInfo.dicts} dicts, embedded ${fontInfo.embedded}, subsets ${fontInfo.subsets}, full ${fontInfo.full.length}${fontInfo.full.length ? ' (' + fontInfo.full.slice(0, 5).join(', ') + ')' : ''}`);
console.log(`          missing embedding: ${fontInfo.missing.length ? fontInfo.missing.slice(0, 8).join(' | ') : 'none'}`);
console.log(`streams   ${streams.total} (flate ${streams.flate}, other ${streams.other}, no data ${streams.empty}), ${(streams.bytes / 1048576).toFixed(1)} MB raw, biggest ${(streams.biggest / 1024).toFixed(0)} KB`);
console.log(`          inflate failures ${streams.badInflate.length}${streams.badInflate.length ? ': ' + streams.badInflate.slice(0, 6).join(' | ') : ''}`);
console.log(`          /Length mismatches ${streams.badLength.length}${streams.badLength.length ? ': ' + streams.badLength.slice(0, 6).join(' | ') : ''}`);
console.log(`catalog   ${catalog.join(', ')}`);
